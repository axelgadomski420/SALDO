import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * SALDO e-commerce — deterministic domain core.
 *
 * Adapters normalize Allegro checkout-forms, Shopify orders and
 * WooCommerce REST v3 orders into one shape. Money is integer minor
 * units; platform decimal strings ("123.45") are parsed exactly, never
 * through floats. Fixtures in tests follow the official documentation
 * shapes (docs/ECOMMERCE.md); no live account is needed to parse.
 *
 * OSS/WSTO: B2C distance sales to another EU country stay Polish-taxed
 * (JPK WSTO_EE) only while the EU-wide threshold of 10 000 EUR
 * (42 000 zł, art. 22a VAT Act) is not exceeded in the current and
 * previous year and the seller has not opted into OSS. Above it, the
 * destination-country rate applies and the sale is recorded for the
 * quarterly VIU-DO declaration, outside JPK_V7. A missing destination
 * rate blocks invoicing — SALDO never guesses a foreign VAT rate.
 */

export type ShopPlatform = "allegro" | "shopify" | "woocommerce";
export const SHOP_PLATFORMS: readonly ShopPlatform[] = [
  "allegro",
  "shopify",
  "woocommerce",
];

export type ShopOrderStatus =
  | "new"
  | "paid"
  | "fulfilled"
  | "cancelled"
  | "refunded"
  | "partially_refunded";

export interface NormalizedOrderLine {
  readonly externalId: string | null;
  readonly sku: string | null;
  readonly name: string;
  readonly quantityMilli: number;
  readonly unitGrossMinor: number;
  readonly grossMinor: number;
  readonly taxRateBps: number | null;
}

export interface NormalizedRefund {
  readonly externalId: string;
  readonly amountMinor: number;
  readonly reason: string | null;
  readonly occurredAt: string | null;
}

export interface NormalizedOrder {
  readonly platform: ShopPlatform;
  readonly externalId: string;
  readonly externalNumber: string | null;
  readonly status: ShopOrderStatus;
  readonly paymentStatus: string | null;
  readonly fulfillmentStatus: string | null;
  readonly buyerName: string | null;
  readonly buyerEmail: string | null;
  readonly buyerTaxId: string | null;
  readonly buyerCountry: string | null;
  readonly shippingCountry: string | null;
  readonly shippingAddress: string | null;
  readonly currency: string;
  readonly orderedAt: string | null;
  readonly paidAt: string | null;
  readonly itemsGrossMinor: number;
  readonly shippingGrossMinor: number;
  readonly discountGrossMinor: number;
  readonly totalGrossMinor: number;
  readonly commissionMinor: number;
  readonly payoutMinor: number | null;
  readonly refundedMinor: number;
  readonly lines: readonly NormalizedOrderLine[];
  readonly refunds: readonly NormalizedRefund[];
}

/** Exact decimal-string/number → minor units, round half up. */
export function moneyToMinor(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return moneyToMinor(value.toFixed(2));
  }
  if (typeof value !== "string") return 0;
  const text = value.trim().replace(/\s/g, "").replace(",", ".");
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return 0;
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = BigInt(match[2]) * 100n;
  const fraction = (match[3] ?? "").padEnd(3, "0");
  let minor = whole + BigInt(fraction.slice(0, 2) || "0");
  if (Number(fraction[2] ?? "0") >= 5) minor += 1n;
  return Number(sign * minor);
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function arr(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v) => v && typeof v === "object") as Record<string, unknown>[]
    : [];
}
function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function country(value: unknown): string | null {
  const text = str(value)?.toUpperCase() ?? null;
  return text && /^[A-Z]{2}$/.test(text) ? text : null;
}
function quantityMilli(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : 1000;
}

/* ------------------------------ Allegro ------------------------------ */
/**
 * Allegro REST API checkout-form (GET /order/checkout-forms/{id}):
 * buyer, delivery.address, lineItems[].offer/price/quantity,
 * summary.totalToPay, payment, fulfillment.status, invoice address with
 * company taxId for B2B. Commission is not part of the checkout form;
 * it arrives in billing entries, so it stays 0 until reconciled.
 */
export function parseAllegroOrder(raw: unknown): NormalizedOrder {
  const form = obj(raw);
  const buyer = obj(form.buyer);
  const delivery = obj(form.delivery);
  const address = obj(delivery.address);
  const invoice = obj(form.invoice);
  const invoiceAddress = obj(invoice.address);
  const company = obj(invoiceAddress.company);
  const summary = obj(form.summary);
  const totalToPay = obj(summary.totalToPay);
  const deliveryCost = obj(delivery.cost);
  const payment = obj(form.payment);
  const fulfillment = obj(form.fulfillment);
  const lines = arr(form.lineItems).map((line) => {
    const offer = obj(line.offer);
    const price = obj(line.price);
    const quantity = quantityMilli(line.quantity);
    const unitGrossMinor = moneyToMinor(price.amount);
    return {
      externalId: str(line.id) ?? str(offer.id),
      sku: str(obj(offer.external).id),
      name: str(offer.name) ?? "Pozycja Allegro",
      quantityMilli: quantity,
      unitGrossMinor,
      grossMinor: Math.round((unitGrossMinor * quantity) / 1000),
      taxRateBps: null,
    };
  });
  const itemsGrossMinor = lines.reduce((s, l) => s + l.grossMinor, 0);
  const shippingGrossMinor = moneyToMinor(deliveryCost.amount);
  const totalGrossMinor =
    moneyToMinor(totalToPay.amount) || itemsGrossMinor + shippingGrossMinor;
  const statusRaw = str(form.status) ?? "";
  const fulfillmentStatus = str(fulfillment.status);
  const paidAt = str(payment.finishedAt) ?? str(payment.paidAt);
  const status: ShopOrderStatus =
    statusRaw === "CANCELLED"
      ? "cancelled"
      : fulfillmentStatus === "SENT" || fulfillmentStatus === "PICKED_UP"
        ? "fulfilled"
        : paidAt || statusRaw === "READY_FOR_PROCESSING"
          ? "paid"
          : "new";
  const firstName = str(address.firstName) ?? str(buyer.firstName);
  const lastName = str(address.lastName) ?? str(buyer.lastName);
  return {
    platform: "allegro",
    externalId: str(form.id) ?? "",
    externalNumber: str(form.id),
    status,
    paymentStatus: str(payment.type) ?? (paidAt ? "paid" : null),
    fulfillmentStatus,
    buyerName:
      str(company.name) ??
      ([firstName, lastName].filter(Boolean).join(" ") || str(buyer.login)),
    buyerEmail: str(buyer.email),
    buyerTaxId: str(company.taxId),
    buyerCountry: country(invoiceAddress.countryCode) ?? country(address.countryCode),
    shippingCountry: country(address.countryCode),
    shippingAddress:
      [str(address.street), str(address.zipCode), str(address.city)]
        .filter(Boolean)
        .join(", ") || null,
    currency: (str(totalToPay.currency) ?? "PLN").toUpperCase(),
    orderedAt:
      str(arr(form.lineItems)[0]?.boughtAt) ?? str(form.updatedAt),
    paidAt,
    itemsGrossMinor,
    shippingGrossMinor,
    discountGrossMinor: Math.max(
      0,
      itemsGrossMinor + shippingGrossMinor - totalGrossMinor,
    ),
    totalGrossMinor,
    commissionMinor: moneyToMinor(obj(form.commission).amount),
    payoutMinor: null,
    refundedMinor: 0,
    lines,
    refunds: [],
  };
}

/* ------------------------------ Shopify ------------------------------ */
/**
 * Shopify order (REST Admin API / orders/* webhook payload):
 * line_items with price/quantity/sku/tax_lines, shipping_lines,
 * total_price, total_discounts, refunds, billing/shipping address,
 * financial_status, fulfillment_status. GraphQL orders are normalized
 * by the polling adapter into this shape before parsing.
 */
export function parseShopifyOrder(raw: unknown): NormalizedOrder {
  const order = obj(raw);
  const shipping = obj(order.shipping_address);
  const billing = obj(order.billing_address);
  const customer = obj(order.customer);
  const lines = arr(order.line_items).map((line) => {
    const quantity = quantityMilli(line.quantity);
    const unitGrossMinor = moneyToMinor(line.price);
    const taxLine = arr(line.tax_lines)[0];
    const rate = taxLine && typeof taxLine.rate === "number" ? taxLine.rate : null;
    return {
      externalId: line.id != null ? String(line.id) : null,
      sku: str(line.sku),
      name: str(line.name) ?? str(line.title) ?? "Pozycja Shopify",
      quantityMilli: quantity,
      unitGrossMinor,
      grossMinor:
        moneyToMinor(line.total) ||
        Math.round((unitGrossMinor * quantity) / 1000),
      taxRateBps: rate === null ? null : Math.round(rate * 10000),
    };
  });
  const refunds: NormalizedRefund[] = arr(order.refunds).map((refund) => {
    const transactions = arr(refund.transactions);
    const amount = transactions.reduce(
      (s, t) => s + moneyToMinor(t.amount),
      0,
    );
    return {
      externalId: refund.id != null ? String(refund.id) : "",
      amountMinor: amount,
      reason: str(refund.note),
      occurredAt: str(refund.created_at),
    };
  }).filter((r) => r.externalId && r.amountMinor > 0);
  const refundedMinor = refunds.reduce((s, r) => s + r.amountMinor, 0);
  const totalGrossMinor = moneyToMinor(order.total_price);
  const financial = str(order.financial_status);
  const fulfillment = str(order.fulfillment_status);
  const status: ShopOrderStatus = order.cancelled_at
    ? "cancelled"
    : refundedMinor > 0 && refundedMinor >= totalGrossMinor && totalGrossMinor > 0
      ? "refunded"
      : refundedMinor > 0
        ? "partially_refunded"
        : fulfillment === "fulfilled"
          ? "fulfilled"
          : financial === "paid" || financial === "partially_paid"
            ? "paid"
            : "new";
  const noteAttributes = arr(order.note_attributes);
  const taxId =
    noteAttributes
      .map((a) => [str(a.name)?.toLowerCase(), str(a.value)] as const)
      .find(([name]) => name === "nip" || name === "tax_id" || name === "vat_id")?.[1] ??
    str(billing.company_tax_id) ??
    null;
  return {
    platform: "shopify",
    externalId: order.id != null ? String(order.id) : "",
    externalNumber: str(order.name) ?? (order.order_number != null ? String(order.order_number) : null),
    status,
    paymentStatus: financial,
    fulfillmentStatus: fulfillment,
    buyerName:
      str(billing.company) ??
      str(billing.name) ??
      ([str(customer.first_name), str(customer.last_name)].filter(Boolean).join(" ") || null),
    buyerEmail: str(order.email) ?? str(customer.email),
    buyerTaxId: taxId,
    buyerCountry: country(billing.country_code) ?? country(shipping.country_code),
    shippingCountry: country(shipping.country_code),
    shippingAddress:
      [str(shipping.address1), str(shipping.zip), str(shipping.city)]
        .filter(Boolean)
        .join(", ") || null,
    currency: (str(order.currency) ?? "PLN").toUpperCase(),
    orderedAt: str(order.created_at),
    paidAt: financial === "paid" ? str(order.processed_at) ?? str(order.created_at) : null,
    itemsGrossMinor: lines.reduce((s, l) => s + l.grossMinor, 0),
    shippingGrossMinor: arr(order.shipping_lines).reduce(
      (s, l) => s + moneyToMinor(l.price),
      0,
    ),
    discountGrossMinor: moneyToMinor(order.total_discounts),
    totalGrossMinor,
    commissionMinor: 0,
    payoutMinor: null,
    refundedMinor,
    lines,
    refunds,
  };
}

/* ---------------------------- WooCommerce ---------------------------- */
/**
 * WooCommerce REST API v3 order (GET /wp-json/wc/v3/orders/{id} and
 * order.* webhook payload — identical representation): line_items with
 * total/total_tax/sku, shipping_lines, fee_lines, refunds, billing and
 * shipping addresses, meta_data (Polish shops commonly store NIP there).
 */
export function parseWooOrder(raw: unknown): NormalizedOrder {
  const order = obj(raw);
  const billing = obj(order.billing);
  const shipping = obj(order.shipping);
  const lines = arr(order.line_items).map((line) => {
    const quantity = quantityMilli(line.quantity);
    const grossMinor = moneyToMinor(line.total) + moneyToMinor(line.total_tax);
    const subtotalGross =
      moneyToMinor(line.subtotal) + moneyToMinor(line.subtotal_tax);
    return {
      externalId: line.id != null ? String(line.id) : null,
      sku: str(line.sku),
      name: str(line.name) ?? "Pozycja WooCommerce",
      quantityMilli: quantity,
      unitGrossMinor:
        quantity > 0 ? Math.round((grossMinor * 1000) / quantity) : grossMinor,
      grossMinor: grossMinor || subtotalGross,
      taxRateBps: null,
    };
  });
  const refunds: NormalizedRefund[] = arr(order.refunds).map((refund) => ({
    externalId: refund.id != null ? String(refund.id) : "",
    amountMinor: Math.abs(moneyToMinor(refund.total)),
    reason: str(refund.reason),
    occurredAt: null,
  })).filter((r) => r.externalId && r.amountMinor > 0);
  const refundedMinor = refunds.reduce((s, r) => s + r.amountMinor, 0);
  const totalGrossMinor = moneyToMinor(order.total);
  const statusRaw = str(order.status) ?? "";
  const status: ShopOrderStatus =
    statusRaw === "cancelled" || statusRaw === "failed"
      ? "cancelled"
      : statusRaw === "refunded"
        ? "refunded"
        : refundedMinor > 0
          ? "partially_refunded"
          : statusRaw === "completed"
            ? "fulfilled"
            : ["processing", "on-hold"].includes(statusRaw) || order.date_paid
              ? "paid"
              : "new";
  const meta = arr(order.meta_data);
  const taxId =
    meta
      .map((m) => [str(m.key)?.toLowerCase(), str(m.value)] as const)
      .find(([key]) =>
        ["nip", "_billing_nip", "billing_nip", "tax_id", "_nip"].includes(key ?? ""),
      )?.[1] ?? null;
  const commissionMinor = arr(order.fee_lines)
    .filter((fee) => /prowiz|commission|fee/i.test(str(fee.name) ?? ""))
    .reduce((s, fee) => s + Math.abs(moneyToMinor(fee.total)), 0);
  return {
    platform: "woocommerce",
    externalId: order.id != null ? String(order.id) : "",
    externalNumber: str(order.number) ?? (order.id != null ? String(order.id) : null),
    status,
    paymentStatus: order.date_paid ? "paid" : statusRaw,
    fulfillmentStatus: statusRaw,
    buyerName:
      str(billing.company) ??
      ([str(billing.first_name), str(billing.last_name)].filter(Boolean).join(" ") || null),
    buyerEmail: str(billing.email),
    buyerTaxId: taxId,
    buyerCountry: country(billing.country) ?? country(shipping.country),
    shippingCountry: country(shipping.country),
    shippingAddress:
      [str(shipping.address_1), str(shipping.postcode), str(shipping.city)]
        .filter(Boolean)
        .join(", ") || null,
    currency: (str(order.currency) ?? "PLN").toUpperCase(),
    orderedAt: str(order.date_created),
    paidAt: str(order.date_paid),
    itemsGrossMinor: lines.reduce((s, l) => s + l.grossMinor, 0),
    shippingGrossMinor:
      moneyToMinor(order.shipping_total) + moneyToMinor(order.shipping_tax),
    discountGrossMinor: moneyToMinor(order.discount_total),
    totalGrossMinor,
    commissionMinor,
    payoutMinor: null,
    refundedMinor,
    lines,
    refunds,
  };
}

export function parseShopOrder(
  platform: ShopPlatform,
  raw: unknown,
): NormalizedOrder {
  switch (platform) {
    case "allegro":
      return parseAllegroOrder(raw);
    case "shopify":
      return parseShopifyOrder(raw);
    case "woocommerce":
      return parseWooOrder(raw);
  }
}

/* --------------------------- webhook signatures --------------------------- */

function hmacBase64(secret: string, rawBody: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Shopify: X-Shopify-Hmac-SHA256 is base64 HMAC-SHA256 of the raw body
 * with the app client secret (or the store signing secret for admin
 * webhooks). WooCommerce: X-WC-Webhook-Signature, same construction
 * with the webhook secret. Allegro has no order webhooks — order
 * changes are polled via GET /order/events (journal).
 */
export function verifyShopWebhookSignature(input: {
  platform: ShopPlatform;
  secret: string;
  rawBody: string;
  signature: string | null;
}): boolean {
  if (!input.secret || !input.signature) return false;
  if (input.platform === "allegro") return false;
  return safeEqual(hmacBase64(input.secret, input.rawBody), input.signature.trim());
}

/* ------------------------------- OSS/WSTO ------------------------------- */

export const EU_COUNTRIES: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE",
  "EL", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT",
  "RO", "SK", "SI", "ES", "SE",
]);

export type VatTreatment = "domestic" | "wsto_pl" | "oss" | "wdt" | "export";

export interface OssDecision {
  readonly treatment: VatTreatment;
  /** Destination country for WSTO/OSS, null otherwise. */
  readonly country: string | null;
  readonly reason: string;
}

/**
 * Decide the VAT treatment of a shop order. B2B with an EU tax id is
 * WDT (0% intra-Community supply, evidence outside this module);
 * B2C to another EU country is WSTO — Polish-taxed below the threshold,
 * OSS destination-taxed above it or when registered/opted in. The
 * crossing transaction itself is already destination-taxed.
 */
export function decideVatTreatment(input: {
  shippingCountry: string | null;
  buyerTaxId: string | null;
  /** Net value of this sale in PLN grosze (threshold counter basis). */
  netPlnMinor: number;
  /** WSTO net already sold this year, PLN grosze. */
  yearToDateWstoNetPlnMinor: number;
  priorYearWstoNetPlnMinor: number;
  thresholdPlnMinor: number;
  ossRegistered: boolean;
}): OssDecision {
  const dest = input.shippingCountry?.toUpperCase() ?? null;
  if (!dest || dest === "PL") {
    return { treatment: "domestic", country: null, reason: "Dostawa krajowa (PL)." };
  }
  if (!EU_COUNTRIES.has(dest)) {
    return {
      treatment: "export",
      country: dest,
      reason: "Dostawa poza UE — eksport towarów (stawka 0% przy dowodach wywozu).",
    };
  }
  if (input.buyerTaxId && input.buyerTaxId.replace(/[\s-]/g, "").length >= 8) {
    return {
      treatment: "wdt",
      country: dest,
      reason: "Nabywca z numerem VAT UE — wewnątrzwspólnotowa dostawa towarów (WDT).",
    };
  }
  const exceededBefore =
    input.priorYearWstoNetPlnMinor > input.thresholdPlnMinor ||
    input.yearToDateWstoNetPlnMinor > input.thresholdPlnMinor;
  const crossesNow =
    input.yearToDateWstoNetPlnMinor + input.netPlnMinor > input.thresholdPlnMinor;
  if (input.ossRegistered || exceededBefore || crossesNow) {
    return {
      treatment: "oss",
      country: dest,
      reason: input.ossRegistered
        ? "Sprzedaż B2C do UE w procedurze OSS — VAT kraju konsumenta, deklaracja VIU-DO."
        : "Przekroczony próg WSTO 42 000 zł (10 000 EUR) — VAT kraju konsumenta w OSS, deklaracja VIU-DO.",
    };
  }
  return {
    treatment: "wsto_pl",
    country: dest,
    reason:
      "WSTO poniżej progu 42 000 zł — opodatkowanie w Polsce, oznaczenie JPK WSTO_EE.",
  };
}

/** Rate kind for a product's Polish VAT rate in the destination country. */
export function ossRateKind(polishVatRate: string | null): "standard" | "reduced" | null {
  if (polishVatRate === "23") return "standard";
  if (polishVatRate === "8" || polishVatRate === "5") return "reduced";
  return null;
}

/** Split a gross amount into net/VAT at a basis-point rate, exact. */
export function splitGrossByBps(
  grossMinor: number,
  rateBps: number,
): { netMinor: number; vatMinor: number } {
  if (rateBps <= 0) return { netMinor: grossMinor, vatMinor: 0 };
  const vatMinor = Number(
    (BigInt(grossMinor) * BigInt(rateBps) * 2n + BigInt(10000 + rateBps)) /
      (2n * BigInt(10000 + rateBps)),
  );
  return { netMinor: grossMinor - vatMinor, vatMinor };
}

/** VIU-DO quarter label, e.g. 2026-Q2. */
export function quarterOf(dateIso: string): string {
  const year = dateIso.slice(0, 4);
  const month = Number(dateIso.slice(5, 7));
  return `${year}-Q${Math.ceil(month / 3)}`;
}

/** VIU-DO due date: end of the month after the quarter. */
export function viuDoDueDate(quarter: string): string {
  const year = Number(quarter.slice(0, 4));
  const q = Number(quarter.slice(6, 7));
  const month = q * 3 + 1;
  const dueYear = month > 12 ? year + 1 : year;
  const dueMonth = month > 12 ? 1 : month;
  const lastDay = new Date(Date.UTC(dueYear, dueMonth, 0)).getUTCDate();
  return `${dueYear}-${String(dueMonth).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
}

/* --------------------------- stock sync payloads --------------------------- */

/**
 * Build the platform request that sets an absolute stock quantity.
 * Shopify needs inventory item + location ids from the product mapping
 * (GraphQL inventorySetQuantities, @idempotent since 2026-04);
 * WooCommerce updates product stock_quantity; Allegro updates the
 * offer stock.available. Without the external ids the payload is an
 * explicit block, never a guessed call.
 */
export function stockSyncRequest(input: {
  platform: ShopPlatform;
  externalProductId: string | null;
  externalVariantId: string | null;
  quantityMilli: number;
  idempotencyKey: string;
}):
  | { ok: true; method: string; path: string; body: Record<string, unknown> }
  | { ok: false; error: string } {
  const quantity = Math.floor(input.quantityMilli / 1000);
  if (!input.externalProductId) {
    return {
      ok: false,
      error:
        "Brak mapowania produktu na ofertę/produkt platformy — uzupełnij mapowanie SKU, aby synchronizować stan.",
    };
  }
  switch (input.platform) {
    case "woocommerce":
      return {
        ok: true,
        method: "PUT",
        path: `/wp-json/wc/v3/products/${encodeURIComponent(input.externalProductId)}`,
        body: { stock_quantity: quantity, manage_stock: true },
      };
    case "allegro":
      return {
        ok: true,
        method: "PATCH",
        path: `/sale/product-offers/${encodeURIComponent(input.externalProductId)}`,
        body: { stock: { available: quantity } },
      };
    case "shopify": {
      if (!input.externalVariantId) {
        return {
          ok: false,
          error:
            "Shopify wymaga identyfikatorów inventory item i location w mapowaniu produktu (externalVariantId = inventoryItemId@locationId).",
        };
      }
      const [inventoryItemId, locationId] = input.externalVariantId.split("@");
      if (!inventoryItemId || !locationId) {
        return {
          ok: false,
          error:
            "Mapowanie Shopify musi mieć format inventoryItemId@locationId.",
        };
      }
      return {
        ok: true,
        method: "POST",
        path: "/graphql.json",
        body: {
          query:
            "mutation SaldoSetStock($input: InventorySetQuantitiesInput!) @idempotent(key: \"" +
            input.idempotencyKey +
            "\") { inventorySetQuantities(input: $input) { userErrors { field message } } }",
          variables: {
            input: {
              name: "available",
              reason: "correction",
              quantities: [
                {
                  inventoryItemId,
                  locationId,
                  quantity,
                  changeFromQuantity: null,
                },
              ],
            },
          },
        },
      };
    }
  }
}
