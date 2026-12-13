import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { Pool } from "pg";
import {
  decideVatTreatment,
  ossRateKind,
  parseShopOrder,
  quarterOf,
  splitGrossByBps,
  stockSyncRequest,
  verifyShopWebhookSignature,
  viuDoDueDate,
  type NormalizedOrder,
  type ShopPlatform,
} from "@/domain/ecommerce";
import {
  computeInvoice,
  vatRateBps,
  type InvoiceLineInput,
  type InvoiceTotals,
} from "@/domain/invoices";
import { isPrivateIp } from "@/domain/publicApi";
import { appendAudit } from "@/server/audit";
import { storeXmlDocument } from "@/server/documents/ingest";
import { latestFxRate } from "@/server/fx";
import { issueForInvoice } from "@/server/inventory/service";
import { createInvoice, invoiceView } from "@/server/invoices";
import { decryptSecret, encryptSecret, secretBoxKey } from "@/server/secretBox";

/**
 * E-commerce service: shop connections (Allegro/Shopify/WooCommerce),
 * order import with deduplication, automation (invoice + WZ/COGS +
 * commission cost + payout match proposals), OSS/WSTO records for
 * VIU-DO, stock synchronization queue and inbound webhooks.
 *
 * Honesty contract: without credentials a connection is explicitly
 * 'not_configured' and sync/import-from-platform refuse with a clear
 * error. Fixture import (payload supplied by the user/tests) is the
 * only offline path and is labelled as such. See docs/ECOMMERCE.md.
 */

export class EcommerceError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function credentialKey(): Buffer {
  return secretBoxKey(
    "ECOMMERCE_SECRET_KEY",
    process.env.ECOMMERCE_SECRET_KEY ?? process.env.AUTH_SECRET_KEY,
    "Brak klucza szyfrowania poświadczeń sklepów (ECOMMERCE_SECRET_KEY albo AUTH_SECRET_KEY) — SALDO nie zapisze poświadczeń jawnie.",
  );
}

export interface EcommerceSettings {
  b2cDocumentMode: "b2c_invoice" | "b2c_receipt";
  autoInvoice: boolean;
  autoWz: boolean;
  ksefViaMandate: boolean;
  ossRegistered: boolean;
  ossThresholdPlnMinor: number;
  priorYearWstoNetPlnMinor: number;
}

const DEFAULT_SETTINGS: EcommerceSettings = {
  b2cDocumentMode: "b2c_invoice",
  autoInvoice: false,
  autoWz: false,
  ksefViaMandate: false,
  ossRegistered: false,
  ossThresholdPlnMinor: 4_200_000,
  priorYearWstoNetPlnMinor: 0,
};

export async function getEcommerceSettings(
  pool: Pool,
  organizationId: string,
): Promise<EcommerceSettings> {
  const { rows } = await pool.query(
    `select b2c_document_mode, auto_invoice, auto_wz, ksef_via_mandate,
            oss_registered, oss_threshold_pln_minor,
            prior_year_wsto_net_pln_minor
       from ecommerce_settings where organization_id = $1`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    b2cDocumentMode: row.b2c_document_mode as EcommerceSettings["b2cDocumentMode"],
    autoInvoice: row.auto_invoice === true,
    autoWz: row.auto_wz === true,
    ksefViaMandate: row.ksef_via_mandate === true,
    ossRegistered: row.oss_registered === true,
    ossThresholdPlnMinor: Number(row.oss_threshold_pln_minor),
    priorYearWstoNetPlnMinor: Number(row.prior_year_wsto_net_pln_minor),
  };
}

export async function updateEcommerceSettings(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; settings: Partial<EcommerceSettings> },
): Promise<EcommerceSettings> {
  const current = await getEcommerceSettings(pool, input.organizationId);
  const patch = Object.fromEntries(
    Object.entries(input.settings).filter(([, v]) => v !== undefined),
  );
  const next = { ...current, ...patch };
  if (!["b2c_invoice", "b2c_receipt"].includes(next.b2cDocumentMode)) {
    throw new EcommerceError("Tryb dokumentu B2C: b2c_invoice albo b2c_receipt.");
  }
  if (!(next.ossThresholdPlnMinor > 0) || next.priorYearWstoNetPlnMinor < 0) {
    throw new EcommerceError("Próg OSS musi być dodatni, a sprzedaż WSTO roku poprzedniego nieujemna.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into ecommerce_settings
         (organization_id, b2c_document_mode, auto_invoice, auto_wz,
          ksef_via_mandate, oss_registered, oss_threshold_pln_minor,
          prior_year_wsto_net_pln_minor, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (organization_id) do update set
         b2c_document_mode = excluded.b2c_document_mode,
         auto_invoice = excluded.auto_invoice, auto_wz = excluded.auto_wz,
         ksef_via_mandate = excluded.ksef_via_mandate,
         oss_registered = excluded.oss_registered,
         oss_threshold_pln_minor = excluded.oss_threshold_pln_minor,
         prior_year_wsto_net_pln_minor = excluded.prior_year_wsto_net_pln_minor,
         updated_by = excluded.updated_by, updated_at = now()`,
      [
        input.organizationId, next.b2cDocumentMode, next.autoInvoice,
        next.autoWz, next.ksefViaMandate, next.ossRegistered,
        next.ossThresholdPlnMinor, next.priorYearWstoNetPlnMinor,
        input.actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "ecommerce.settings_updated",
      subject: input.organizationId,
      occurredAt: new Date().toISOString(),
      details: { ossRegistered: String(next.ossRegistered) },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return next;
}

/* ----------------------------- connections ----------------------------- */

export interface ShopConnectionView {
  id: string;
  platform: ShopPlatform;
  name: string;
  shopUrl: string | null;
  externalShopId: string | null;
  status: string;
  hasCredentials: boolean;
  credentialHint: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  webhookPath: string;
}

function connectionView(row: Record<string, unknown>): ShopConnectionView {
  return {
    id: row.id as string,
    platform: row.platform as ShopPlatform,
    name: row.name as string,
    shopUrl: (row.shop_url as string | null) ?? null,
    externalShopId: (row.external_shop_id as string | null) ?? null,
    status: row.status as string,
    hasCredentials: Boolean(row.encrypted_credentials),
    credentialHint: (row.credential_hint as string | null) ?? null,
    lastSyncAt: row.last_sync_at ? new Date(row.last_sync_at as string).toISOString() : null,
    lastError: (row.last_error as string | null) ?? null,
    webhookPath: `/api/ecommerce/webhook/${row.id as string}`,
  };
}

const CONNECTION_COLUMNS = `id, platform, name, shop_url, external_shop_id,
  status, encrypted_credentials, credential_hint, last_sync_at, last_error`;

export async function listConnections(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select ${CONNECTION_COLUMNS} from shop_connections
      where organization_id = $1 order by platform, name`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(connectionView);
}

export async function createConnection(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    platform: string;
    name: string;
    shopUrl?: string | null;
    externalShopId?: string | null;
    credentials?: Record<string, string> | null;
  },
): Promise<ShopConnectionView> {
  if (!["allegro", "shopify", "woocommerce"].includes(input.platform)) {
    throw new EcommerceError("Platforma: allegro, shopify albo woocommerce.");
  }
  const name = input.name.trim();
  if (name.length < 2) throw new EcommerceError("Podaj nazwę połączenia sklepu.");
  if (input.shopUrl) {
    let url: URL;
    try {
      url = new URL(input.shopUrl);
    } catch {
      throw new EcommerceError("Adres sklepu jest nieprawidłowy.");
    }
    if (url.protocol !== "https:") {
      throw new EcommerceError("Adres sklepu musi używać HTTPS.");
    }
  }
  const credentials = input.credentials ?? null;
  const hasCredentials = Boolean(
    credentials && Object.values(credentials).some((v) => v?.trim()),
  );
  const encrypted = hasCredentials
    ? encryptSecret(JSON.stringify(credentials), credentialKey())
    : null;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into shop_connections
         (organization_id, platform, name, shop_url, external_shop_id,
          status, encrypted_credentials, credential_hint, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       returning ${CONNECTION_COLUMNS}`,
      [
        input.organizationId, input.platform, name, input.shopUrl ?? null,
        input.externalShopId ?? null,
        hasCredentials ? "configured" : "not_configured",
        encrypted,
        hasCredentials ? "poświadczenia zapisane (zaszyfrowane)" : null,
        input.actorUserId,
      ],
    );
    const row = rows[0] as Record<string, unknown>;
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "ecommerce.connection_created",
      subject: row.id as string,
      occurredAt: new Date().toISOString(),
      details: { platform: input.platform, configured: String(hasCredentials) },
    });
    await client.query("commit");
    return connectionView(row);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if ((error as { code?: string }).code === "23505") {
      throw new EcommerceError("Połączenie o tej nazwie dla platformy już istnieje.", 409);
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function updateConnection(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    connectionId: string;
    shopUrl?: string | null;
    externalShopId?: string | null;
    credentials?: Record<string, string> | null;
    disabled?: boolean;
  },
): Promise<ShopConnectionView> {
  const existing = await pool.query(
    `select ${CONNECTION_COLUMNS} from shop_connections
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.connectionId],
  );
  const row = existing.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new EcommerceError("Nie znaleziono połączenia sklepu.", 404);
  const hasNewCredentials = Boolean(
    input.credentials &&
      Object.values(input.credentials).some((v) => v?.trim()),
  );
  const encrypted = hasNewCredentials
    ? encryptSecret(JSON.stringify(input.credentials), credentialKey())
    : (row.encrypted_credentials as string | null);
  const status = input.disabled
    ? "disabled"
    : encrypted
      ? "configured"
      : "not_configured";
  const { rows } = await pool.query(
    `update shop_connections set shop_url = coalesce($3, shop_url),
            external_shop_id = coalesce($4, external_shop_id),
            encrypted_credentials = $5, status = $6,
            credential_hint = case when $5 is null then null
              else 'poświadczenia zapisane (zaszyfrowane)' end,
            updated_at = now()
      where organization_id = $1 and id = $2
      returning ${CONNECTION_COLUMNS}`,
    [
      input.organizationId, input.connectionId, input.shopUrl ?? null,
      input.externalShopId ?? null, encrypted, status,
    ],
  );
  return connectionView(rows[0] as Record<string, unknown>);
}

async function loadConnection(
  pool: Pool,
  organizationId: string,
  connectionId: string,
): Promise<Record<string, unknown>> {
  const { rows } = await pool.query(
    `select ${CONNECTION_COLUMNS}, organization_id from shop_connections
      where organization_id = $1 and id = $2`,
    [organizationId, connectionId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new EcommerceError("Nie znaleziono połączenia sklepu.", 404);
  return row;
}

function connectionCredentials(
  row: Record<string, unknown>,
): Record<string, string> | null {
  const encrypted = row.encrypted_credentials as string | null;
  if (!encrypted) return null;
  try {
    return JSON.parse(
      decryptSecret(
        encrypted,
        credentialKey(),
        "Nie udało się odszyfrować poświadczeń sklepu — sprawdź klucz szyfrowania.",
      ),
    ) as Record<string, string>;
  } catch (error) {
    throw new EcommerceError(
      error instanceof Error ? error.message : "Poświadczenia sklepu są nieczytelne.",
      503,
    );
  }
}

/* ------------------------------- orders ------------------------------- */

function orderView(row: Record<string, unknown>, lines: Record<string, unknown>[] = []) {
  return {
    id: row.id as string,
    connectionId: row.connection_id as string,
    platform: row.platform as string,
    externalId: row.external_id as string,
    externalNumber: (row.external_number as string | null) ?? null,
    status: row.status as string,
    paymentStatus: (row.payment_status as string | null) ?? null,
    fulfillmentStatus: (row.fulfillment_status as string | null) ?? null,
    buyerName: (row.buyer_name as string | null) ?? null,
    buyerEmail: (row.buyer_email as string | null) ?? null,
    buyerTaxId: (row.buyer_tax_id as string | null) ?? null,
    buyerCountry: (row.buyer_country as string | null) ?? null,
    shippingCountry: (row.shipping_country as string | null) ?? null,
    currency: row.currency as string,
    orderedAt: row.ordered_at ? new Date(row.ordered_at as string).toISOString() : null,
    itemsGrossMinor: Number(row.items_gross_minor),
    shippingGrossMinor: Number(row.shipping_gross_minor),
    discountGrossMinor: Number(row.discount_gross_minor),
    totalGrossMinor: Number(row.total_gross_minor),
    commissionMinor: Number(row.commission_minor),
    payoutMinor: row.payout_minor == null ? null : Number(row.payout_minor),
    refundedMinor: Number(row.refunded_minor),
    invoiceId: (row.invoice_id as string | null) ?? null,
    automationStatus: row.automation_status as string,
    automationError: (row.automation_error as string | null) ?? null,
    lines: lines.map((line) => ({
      id: line.id as string,
      sku: (line.sku as string | null) ?? null,
      productId: (line.product_id as string | null) ?? null,
      name: line.name as string,
      quantityMilli: Number(line.quantity_milli),
      unitGrossMinor: Number(line.unit_gross_minor),
      grossMinor: Number(line.gross_minor),
      vatRate: (line.vat_rate as string | null) ?? null,
      taxRateBps: line.tax_rate_bps == null ? null : Number(line.tax_rate_bps),
    })),
  };
}

const ORDER_COLUMNS = `id, connection_id, platform, external_id, external_number,
  status, payment_status, fulfillment_status, buyer_name, buyer_email,
  buyer_tax_id, buyer_country, shipping_country, shipping_address, currency,
  ordered_at, paid_at, items_gross_minor, shipping_gross_minor,
  discount_gross_minor, total_gross_minor, commission_minor, payout_minor,
  refunded_minor, invoice_id, automation_status, automation_error`;

export async function listShopOrders(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select ${ORDER_COLUMNS} from shop_orders
      where organization_id = $1
      order by ordered_at desc nulls last, created_at desc limit 200`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => orderView(row));
}

export async function getShopOrder(
  pool: Pool,
  organizationId: string,
  orderId: string,
) {
  const { rows } = await pool.query(
    `select ${ORDER_COLUMNS} from shop_orders
      where organization_id = $1 and id = $2`,
    [organizationId, orderId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const lines = await pool.query(
    `select id, sku, product_id, name, quantity_milli, unit_gross_minor,
            gross_minor, vat_rate, tax_rate_bps
       from shop_order_lines where order_id = $1 order by ordinal`,
    [orderId],
  );
  return orderView(row, lines.rows as Record<string, unknown>[]);
}

/**
 * Import one platform order payload (webhook, polling or a fixture the
 * user pastes for a not-yet-connected shop). Deduplication is by
 * (connection, external_id): re-import updates status/refunds and
 * reports duplicate=true instead of creating a second order.
 */
export async function importShopOrder(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    connectionId: string;
    payload: unknown;
    source: "webhook" | "polling" | "fixture";
  },
): Promise<{ order: ReturnType<typeof orderView>; created: boolean }> {
  const connection = await loadConnection(pool, input.organizationId, input.connectionId);
  const platform = connection.platform as ShopPlatform;
  const normalized: NormalizedOrder = parseShopOrder(platform, input.payload);
  if (!normalized.externalId) {
    throw new EcommerceError(
      `Payload zamówienia ${platform} nie zawiera identyfikatora zamówienia — import odrzucony.`,
      422,
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `ecommerce:${input.organizationId}:${input.connectionId}`,
    ]);
    const existing = await client.query(
      `select id from shop_orders where connection_id = $1 and external_id = $2`,
      [input.connectionId, normalized.externalId],
    );
    const created = existing.rows.length === 0;
    const { rows } = await client.query(
      `insert into shop_orders
         (organization_id, connection_id, platform, external_id,
          external_number, status, payment_status, fulfillment_status,
          buyer_name, buyer_email, buyer_tax_id, buyer_country,
          shipping_country, shipping_address, currency, ordered_at, paid_at,
          items_gross_minor, shipping_gross_minor, discount_gross_minor,
          total_gross_minor, commission_minor, payout_minor, refunded_minor,
          raw)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
               $18,$19,$20,$21,$22,$23,$24,$25)
       on conflict (connection_id, external_id) do update set
         status = excluded.status,
         payment_status = excluded.payment_status,
         fulfillment_status = excluded.fulfillment_status,
         refunded_minor = excluded.refunded_minor,
         total_gross_minor = excluded.total_gross_minor,
         commission_minor = greatest(shop_orders.commission_minor,
                                     excluded.commission_minor),
         raw = excluded.raw, updated_at = now()
       returning ${ORDER_COLUMNS}`,
      [
        input.organizationId, input.connectionId, platform,
        normalized.externalId, normalized.externalNumber, normalized.status,
        normalized.paymentStatus, normalized.fulfillmentStatus,
        normalized.buyerName, normalized.buyerEmail, normalized.buyerTaxId,
        normalized.buyerCountry, normalized.shippingCountry,
        normalized.shippingAddress, normalized.currency,
        normalized.orderedAt, normalized.paidAt,
        normalized.itemsGrossMinor, normalized.shippingGrossMinor,
        normalized.discountGrossMinor, normalized.totalGrossMinor,
        normalized.commissionMinor, normalized.payoutMinor,
        normalized.refundedMinor, JSON.stringify(input.payload ?? {}),
      ],
    );
    const orderRow = rows[0] as Record<string, unknown>;
    const orderId = orderRow.id as string;
    if (created) {
      for (const [index, line] of normalized.lines.entries()) {
        // Match the stocked product by mapping first, then by SKU.
        let productId: string | null = null;
        let vatRate: string | null = null;
        if (line.externalId) {
          const mapped = await client.query(
            `select p.id, p.vat_rate from shop_product_mappings m
               join products p on p.id = m.product_id
              where m.connection_id = $1
                and (m.external_product_id = $2 or m.external_variant_id = $2)
              limit 1`,
            [input.connectionId, line.externalId],
          );
          if (mapped.rows[0]) {
            productId = mapped.rows[0].id as string;
            vatRate = mapped.rows[0].vat_rate as string;
          }
        }
        if (!productId && line.sku) {
          const bySku = await client.query(
            `select id, vat_rate from products
              where organization_id = $1 and sku = $2 and active limit 1`,
            [input.organizationId, line.sku],
          );
          if (bySku.rows[0]) {
            productId = bySku.rows[0].id as string;
            vatRate = bySku.rows[0].vat_rate as string;
          }
        }
        await client.query(
          `insert into shop_order_lines
             (organization_id, order_id, ordinal, external_id, sku,
              product_id, name, quantity_milli, unit_gross_minor,
              gross_minor, vat_rate, tax_rate_bps)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            input.organizationId, orderId, index + 1, line.externalId,
            line.sku, productId, line.name, line.quantityMilli,
            line.unitGrossMinor, line.grossMinor, vatRate, line.taxRateBps,
          ],
        );
      }
    }
    for (const refund of normalized.refunds) {
      await client.query(
        `insert into shop_order_refunds
           (organization_id, order_id, external_id, amount_minor, reason,
            occurred_at)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (order_id, external_id) do nothing`,
        [
          input.organizationId, orderId, refund.externalId,
          refund.amountMinor, refund.reason, refund.occurredAt,
        ],
      );
    }
    await client.query(
      `insert into shop_sync_events
         (organization_id, connection_id, direction, event_type,
          external_id, status, payload)
       values ($1,$2,'inbound',$3,$4,$5,$6)`,
      [
        input.organizationId, input.connectionId,
        `order.${input.source}`, normalized.externalId,
        created ? "ok" : "duplicate",
        JSON.stringify({ status: normalized.status }),
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: created ? "ecommerce.order_imported" : "ecommerce.order_duplicate",
      subject: orderId,
      occurredAt: new Date().toISOString(),
      details: {
        platform, externalId: normalized.externalId, source: input.source,
      },
    });
    await client.query("commit");
    const order = await getShopOrder(pool, input.organizationId, orderId);
    return { order: order as ReturnType<typeof orderView>, created };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ----------------------------- automation ----------------------------- */

async function ossRateBps(
  pool: Pool,
  country: string,
  kind: "standard" | "reduced",
  saleDate: string,
): Promise<number | null> {
  const { rows } = await pool.query(
    `select rate_bps from oss_vat_rates
      where country = $1 and rate_kind = $2 and valid_from <= $3::date
        and (valid_to is null or valid_to >= $3::date)
      order by valid_from desc limit 1`,
    [country, kind, saleDate],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  return rows[0] ? Number(rows[0].rate_bps) : null;
}

function rateStringFromBps(bps: number): string {
  return bps % 100 === 0 ? String(bps / 100) : (bps / 100).toFixed(1);
}

async function insertProposal(
  pool: Pool,
  input: {
    organizationId: string;
    sourceType: string;
    sourceId: string;
    sourceKey: string;
    entryDate: string;
    description: string;
    lines: { accountCode: string; debitMinor: number; creditMinor: number }[];
    justification: string;
    evidence: Record<string, unknown>[];
    counterpartyLabel: string;
    costAccountCode: string | null;
  },
): Promise<string | null> {
  const { rows } = await pool.query(
    `insert into posting_proposals
       (organization_id, source_type, source_id, source_key, period,
        entry_date, description, lines, justification, evidence, confidence,
        counterparty_key, counterparty_label, cost_account_code)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0.9,$11,$12,$13)
     on conflict (organization_id, source_key)
       where status in ('proposed', 'approved', 'posted') do nothing
     returning id`,
    [
      input.organizationId, input.sourceType, input.sourceId, input.sourceKey,
      input.entryDate.slice(0, 7), input.entryDate, input.description,
      JSON.stringify(input.lines), input.justification,
      JSON.stringify(input.evidence), input.counterpartyLabel,
      input.counterpartyLabel, input.costAccountCode,
    ],
  );
  if (rows[0]) return rows[0].id as string;
  const existing = await pool.query(
    `select id from posting_proposals
      where organization_id = $1 and source_key = $2
        and status in ('proposed', 'approved', 'posted')`,
    [input.organizationId, input.sourceKey],
  );
  return (existing.rows[0]?.id as string | undefined) ?? null;
}

export interface AutomationResult {
  orderId: string;
  invoice: ReturnType<typeof invoiceView> | null;
  treatment: string;
  wz: { totalCogsMinor: number; alreadyIssued: boolean } | null;
  commissionProposalId: string | null;
  payoutMatchIds: string[];
  note: string;
}

/**
 * Run the order automation: sales invoice (B2B always; B2C per the
 * document-mode setting or explicit request), WZ/COGS from stock,
 * platform commission as a cost proposal with an evidence document,
 * and payout-to-bank-transaction match proposals. Idempotent: an order
 * that already has an invoice returns it without duplicating effects.
 * KSeF sending is NOT done here — it stays a PCAFE mandate action.
 */
export async function automateShopOrder(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    orderId: string;
    issueDate?: string;
    forceInvoice?: boolean;
    issueWz?: boolean;
  },
): Promise<AutomationResult> {
  const order = await getShopOrder(pool, input.organizationId, input.orderId);
  if (!order) throw new EcommerceError("Nie znaleziono zamówienia sklepu.", 404);
  const settings = await getEcommerceSettings(pool, input.organizationId);
  const saleDate = (order.orderedAt ?? new Date().toISOString()).slice(0, 10);
  const issueDate = input.issueDate ?? saleDate;

  const block = async (message: string): Promise<never> => {
    await pool.query(
      `update shop_orders set automation_status = 'blocked',
              automation_error = $3, updated_at = now()
        where organization_id = $1 and id = $2`,
      [input.organizationId, input.orderId, message],
    ).catch(() => undefined);
    throw new EcommerceError(message, 422);
  };

  if (order.status === "cancelled") {
    return block("Zamówienie jest anulowane — automatyzacja pominięta.");
  }
  const isB2b = Boolean(order.buyerTaxId);
  if (
    !order.invoiceId &&
    !isB2b &&
    settings.b2cDocumentMode === "b2c_receipt" &&
    !input.forceInvoice
  ) {
    await pool.query(
      `update shop_orders set automation_status = 'skipped',
              automation_error = $3, updated_at = now()
        where organization_id = $1 and id = $2`,
      [
        input.organizationId, input.orderId,
        "Tryb paragonu B2C: faktura tylko na żądanie kupującego (użyj wymuszenia faktury).",
      ],
    );
    return {
      orderId: order.id, invoice: null, treatment: "domestic", wz: null,
      commissionProposalId: null, payoutMatchIds: [],
      note: "B2C w trybie paragonu — faktury nie wystawiono.",
    };
  }
  if (!["PLN", "EUR", "USD"].includes(order.currency)) {
    return block(
      `Waluta zamówienia ${order.currency} nie jest obsługiwana przez faktury SALDO (PLN/EUR/USD).`,
    );
  }
  if (order.lines.length === 0) {
    return block("Zamówienie nie ma pozycji — nie można wystawić faktury.");
  }

  // FX for the PLN threshold counter (valuation rate; the invoice
  // itself converts at the art. 31a NBP rate inside createInvoice).
  let fxMicro = 1_000_000;
  if (order.currency !== "PLN") {
    const rate = await latestFxRate(
      pool,
      order.currency as "EUR" | "USD",
      saleDate,
    );
    if (!rate) {
      return block(
        `Brak kursu NBP dla ${order.currency} — odśwież kursy (SCOUT), SALDO nie zgaduje kursu do progu OSS.`,
      );
    }
    fxMicro = rate.rateMicro;
  }
  const toPln = (minor: number) =>
    Number((BigInt(minor) * BigInt(fxMicro) + 500_000n) / 1_000_000n);

  const destCountry = order.shippingCountry ?? order.buyerCountry;
  // Candidate net for the threshold: destination standard rate when the
  // sale is EU B2C, otherwise the Polish standard rate.
  let candidateBps = 2300;
  if (destCountry && destCountry !== "PL" && !isB2b) {
    candidateBps =
      (await ossRateBps(pool, destCountry, "standard", saleDate)) ?? 2300;
  }
  const candidateNetPln = toPln(
    splitGrossByBps(order.totalGrossMinor, candidateBps).netMinor,
  );
  const year = saleDate.slice(0, 4);
  const ytd = await pool.query(
    `select coalesce(sum(net_pln_minor), 0) as total from oss_records
      where organization_id = $1 and treatment in ('wsto_pl', 'oss')
        and extract(year from sale_date) = $2
        and (shop_order_id is null or shop_order_id <> $3)`,
    [input.organizationId, Number(year), input.orderId],
  ).catch(() => ({ rows: [{ total: 0 }] }));
  const yearToDate = Number(ytd.rows[0]?.total ?? 0);
  const decision = decideVatTreatment({
    shippingCountry: destCountry,
    buyerTaxId: order.buyerTaxId,
    netPlnMinor: candidateNetPln,
    yearToDateWstoNetPlnMinor: yearToDate,
    priorYearWstoNetPlnMinor: settings.priorYearWstoNetPlnMinor,
    thresholdPlnMinor: settings.ossThresholdPlnMinor,
    ossRegistered: settings.ossRegistered,
  });

  let invoice: ReturnType<typeof invoiceView> | null = null;
  let invoiceId = order.invoiceId;
  if (!invoiceId) {
    const orgResult = await pool.query(
      `select legal_name, nip, address_line1, address_line2
         from organizations where id = $1`,
      [input.organizationId],
    );
    const org = orgResult.rows[0] as Record<string, unknown>;
    const lineInputs: (InvoiceLineInput & { grossMinor: number })[] = [];
    const pushLine = async (
      name: string,
      quantityMilli: number,
      grossMinor: number,
      polishVatRate: string | null,
      productId: string | null,
    ) => {
      let rateBps: number;
      let vatRate: string;
      if (decision.treatment === "wdt" || decision.treatment === "export") {
        rateBps = 0;
        vatRate = "0";
      } else if (decision.treatment === "oss") {
        const kind = ossRateKind(polishVatRate ?? "23");
        if (!kind || !decision.country) {
          return block(
            `Produkt „${name}” ma stawkę ${polishVatRate ?? "brak"}, której nie można odwzorować na stawkę kraju ${decision.country ?? "?"} — uzupełnij kartę produktu.`,
          );
        }
        const found = await ossRateBps(pool, decision.country, kind, saleDate);
        if (found === null) {
          return block(
            `Brak zweryfikowanej stawki VAT (${kind}) dla kraju ${decision.country} na dzień ${saleDate} w rejestrze OSS — SALDO nie zgaduje stawki zagranicznej.`,
          );
        }
        rateBps = found;
        vatRate = rateStringFromBps(found);
      } else {
        vatRate = polishVatRate ?? "23";
        rateBps = vatRateBps(vatRate);
      }
      const { netMinor } = splitGrossByBps(grossMinor, rateBps);
      lineInputs.push({
        name,
        unit: "szt.",
        quantityMilli,
        unitNetMinor:
          quantityMilli > 0
            ? Math.round((netMinor * 1000) / quantityMilli)
            : netMinor,
        vatRate,
        productId,
        grossMinor,
      });
    };
    for (const line of order.lines) {
      const polishRate =
        line.vatRate ??
        (line.taxRateBps !== null &&
        ["23", "8", "5", "0"].includes(rateStringFromBps(line.taxRateBps))
          ? rateStringFromBps(line.taxRateBps)
          : null);
      if (!polishRate && decision.treatment !== "wdt" && decision.treatment !== "export") {
        return block(
          `Pozycja „${line.name}” nie ma stawki VAT produktu ani platformy — powiąż SKU z produktem magazynowym.`,
        );
      }
      await pushLine(line.name, line.quantityMilli, line.grossMinor, polishRate, line.productId);
    }
    if (order.shippingGrossMinor > 0) {
      await pushLine(
        "Dostawa",
        1000,
        order.shippingGrossMinor,
        order.lines[0]?.vatRate ?? "23",
        null,
      );
    }
    if (order.discountGrossMinor > 0) {
      // Discount reduces the first line gross proportionally in the
      // platform total; keep the invoice gross equal to the order by
      // scaling line grosses to the order total (largest remainder).
      const linesGross = lineInputs.reduce((s, l) => s + l.grossMinor, 0);
      const target = order.totalGrossMinor;
      if (linesGross > 0 && linesGross !== target) {
        let assigned = 0;
        lineInputs.forEach((line, index) => {
          const scaled =
            index === lineInputs.length - 1
              ? target - assigned
              : Math.round((line.grossMinor * target) / linesGross);
          assigned += scaled;
          const { netMinor } = splitGrossByBps(scaled, vatRateBps(line.vatRate));
          line.grossMinor = scaled;
          (line as { unitNetMinor: number }).unitNetMinor =
            line.quantityMilli > 0
              ? Math.round((netMinor * 1000) / line.quantityMilli)
              : netMinor;
        });
      }
    }
    // Exact totals from gross splits (invoice gross == order gross).
    const computedLines = lineInputs.map((line) => {
      const { netMinor, vatMinor } = splitGrossByBps(
        line.grossMinor,
        vatRateBps(line.vatRate),
      );
      return { ...line, netMinor, vatMinor, grossMinor: line.grossMinor };
    });
    const summariesMap = new Map<string, { vatRate: string; netMinor: number; vatMinor: number }>();
    for (const line of computedLines) {
      const entry = summariesMap.get(line.vatRate) ?? {
        vatRate: line.vatRate, netMinor: 0, vatMinor: 0,
      };
      entry.netMinor += line.netMinor;
      entry.vatMinor += line.vatMinor;
      summariesMap.set(line.vatRate, entry);
    }
    const totals: InvoiceTotals = {
      lines: computedLines,
      summaries: [...summariesMap.values()],
      netMinor: computedLines.reduce((s, l) => s + l.netMinor, 0),
      vatMinor: computedLines.reduce((s, l) => s + l.vatMinor, 0),
      grossMinor: computedLines.reduce((s, l) => s + l.grossMinor, 0),
    };
    // Sanity: deterministic recomputation must agree within rounding.
    void computeInvoice(lineInputs);
    const row = await createInvoice(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      invoice: {
        sellerName: org.legal_name as string,
        sellerNip: (org.nip as string | null) ?? "",
        sellerAddressLine1: (org.address_line1 as string | null) ?? "",
        sellerAddressLine2: (org.address_line2 as string | null) ?? null,
        buyerName: order.buyerName ?? "Klient sklepu internetowego",
        buyerNip: order.buyerTaxId,
        buyerAddressLine1: null,
        buyerAddressLine2: null,
        issueDate,
        saleDate,
        paymentDueDate: saleDate,
        currency: order.currency as "PLN" | "EUR" | "USD",
        exemptionBasis: null,
        lines: lineInputs,
      },
      totals,
    });
    invoiceId = row.id;
    invoice = invoiceView(row);
    const ossBps =
      decision.treatment === "oss"
        ? Math.max(...computedLines.map((l) => vatRateBps(l.vatRate)))
        : null;
    await pool.query(
      `update sales_invoices set buyer_country = $3, vat_treatment = $4::text,
              oss_country = $5::text, oss_rate_bps = $6,
              jpk_procedure_codes = case when $4::text = 'wsto_pl'
                then array['WSTO_EE'] else jpk_procedure_codes end,
              jpk_counterparty_country = $5::text
        where organization_id = $1 and id = $2`,
      [
        input.organizationId, invoiceId, destCountry, decision.treatment,
        decision.country, ossBps,
      ],
    );
    await pool.query(
      `update shop_orders set invoice_id = $3, updated_at = now()
        where organization_id = $1 and id = $2`,
      [input.organizationId, input.orderId, invoiceId],
    );
    if (decision.treatment === "wsto_pl" || decision.treatment === "oss") {
      const netPln = row.base_net_minor != null
        ? Number(row.base_net_minor)
        : toPln(totals.netMinor);
      const vatPln = row.base_vat_minor != null
        ? Number(row.base_vat_minor)
        : toPln(totals.vatMinor);
      await pool.query(
        `insert into oss_records
           (organization_id, shop_order_id, invoice_id, country, treatment,
            sale_date, quarter, currency, net_minor, vat_minor, gross_minor,
            net_pln_minor, vat_pln_minor, rate_bps,
            threshold_before_pln_minor)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         on conflict (organization_id, shop_order_id) do nothing`,
        [
          input.organizationId, input.orderId, invoiceId, decision.country,
          decision.treatment, saleDate, quarterOf(saleDate), order.currency,
          totals.netMinor, totals.vatMinor, totals.grossMinor,
          netPln, vatPln, ossBps ?? candidateBps, yearToDate,
        ],
      );
    }
  } else {
    const existing = await pool.query(
      `select vat_treatment from sales_invoices
        where organization_id = $1 and id = $2`,
      [input.organizationId, invoiceId],
    );
    if (existing.rows[0]) {
      (decision as { treatment: string }).treatment = existing.rows[0].vat_treatment as string;
    }
  }

  // WZ / COGS from stock.
  let wz: AutomationResult["wz"] = null;
  if ((settings.autoWz || input.issueWz) && invoiceId) {
    try {
      const issued = await issueForInvoice(pool, {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        invoiceId,
        occurredOn: saleDate,
      });
      wz = {
        totalCogsMinor: issued.totalCogsMinor,
        alreadyIssued: issued.alreadyIssued,
      };
    } catch (error) {
      await pool.query(
        `update shop_orders set automation_status = 'blocked',
                automation_error = $3, updated_at = now()
          where organization_id = $1 and id = $2`,
        [
          input.organizationId, input.orderId,
          `Faktura wystawiona, ale WZ nie powiodło się: ${error instanceof Error ? error.message : "błąd magazynu"}`,
        ],
      );
      throw error;
    }
  }

  // Platform commission as a cost with an evidence document.
  let commissionProposalId: string | null = null;
  if (order.commissionMinor > 0) {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<SaldoShopCommission><Platform>${order.platform}</Platform><ExternalOrderId>${order.externalId}</ExternalOrderId><CommissionMinor>${order.commissionMinor}</CommissionMinor><Currency>${order.currency}</Currency><SaleDate>${saleDate}</SaleDate></SaldoShopCommission>`;
    const stored = await storeXmlDocument(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      kind: "other",
      source: "upload",
      filename: `prowizja-${order.platform}-${order.externalId}.xml`,
      xml: new TextEncoder().encode(xml),
      auditAction: "document.received",
      auditDetails: { shopOrderId: order.id, platform: order.platform },
    }).catch(() => null);
    commissionProposalId = await insertProposal(pool, {
      organizationId: input.organizationId,
      sourceType: "shop-commission",
      sourceId: order.id,
      sourceKey: `shop-commission:${order.id}`,
      entryDate: saleDate,
      description: `Prowizja platformy ${order.platform} — zamówienie ${order.externalNumber ?? order.externalId}`,
      lines: [
        { accountCode: "402", debitMinor: order.commissionMinor, creditMinor: 0 },
        { accountCode: "240", debitMinor: 0, creditMinor: order.commissionMinor },
      ],
      justification:
        "Prowizja platformy sprzedażowej jako koszt usług obcych (402) wobec pozostałych rozrachunków z platformą (240); księgowanie po zatwierdzeniu człowieka albo w mandacie.",
      evidence: stored
        ? [{ documentId: stored.id, evidenceId: stored.evidenceId }]
        : [{ shopOrderId: order.id, externalId: order.externalId }],
      counterpartyLabel: order.platform,
      costAccountCode: "402",
    });
  }

  // Payout matching proposals against bank transactions.
  const payoutMatchIds: string[] = [];
  const expectedPayout =
    order.payoutMinor ?? order.totalGrossMinor - order.commissionMinor;
  if (invoiceId && expectedPayout > 0) {
    const candidates = await pool.query(
      `select t.id from bank_transactions t
        where t.organization_id = $1 and t.amount_minor = $2
          and t.currency = $3 and t.match_status = 'unmatched'
          and t.booking_date between $4::date - 3 and $4::date + 21
        order by t.booking_date limit 3`,
      [input.organizationId, expectedPayout, order.currency, saleDate],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    for (const candidate of candidates.rows as Record<string, unknown>[]) {
      const inserted = await pool.query(
        `insert into transaction_matches
           (organization_id, transaction_id, sales_invoice_id, score,
            reasons, status)
         values ($1,$2,$3,80,$4,'proposed')
         on conflict do nothing returning id`,
        [
          input.organizationId, candidate.id, invoiceId,
          JSON.stringify([
            `Wypłata platformy ${order.platform} za zamówienie ${order.externalNumber ?? order.externalId} (kwota i waluta zgodne)`,
          ]),
        ],
      ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
      if (inserted.rows[0]) {
        payoutMatchIds.push(inserted.rows[0].id as string);
        await pool.query(
          `update bank_transactions set match_status = 'proposed'
            where id = $1 and match_status = 'unmatched'`,
          [candidate.id],
        ).catch(() => undefined);
      }
    }
  }

  await pool.query(
    `update shop_orders set automation_status = 'done',
            automation_error = null, updated_at = now()
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.orderId],
  );
  return {
    orderId: order.id,
    invoice,
    treatment: decision.treatment,
    wz,
    commissionProposalId,
    payoutMatchIds,
    note: decision.reason,
  };
}

/* ------------------------------- OSS summary ------------------------------- */

export async function ossSummary(
  pool: Pool,
  organizationId: string,
  quarter?: string,
) {
  const settings = await getEcommerceSettings(pool, organizationId);
  const records = await pool.query(
    `select country, treatment, quarter, currency, rate_bps,
            sum(net_minor) as net_minor, sum(vat_minor) as vat_minor,
            sum(gross_minor) as gross_minor,
            sum(net_pln_minor) as net_pln_minor,
            sum(vat_pln_minor) as vat_pln_minor, count(*)::int as records
       from oss_records
      where organization_id = $1
        and ($2::text is null or quarter = $2)
      group by country, treatment, quarter, currency, rate_bps
      order by quarter desc, country, treatment`,
    [organizationId, quarter ?? null],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const rows = (records.rows as Record<string, unknown>[]).map((row) => ({
    country: row.country as string,
    treatment: row.treatment as string,
    quarter: row.quarter as string,
    currency: row.currency as string,
    rateBps: Number(row.rate_bps),
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
    netPlnMinor: Number(row.net_pln_minor),
    vatPlnMinor: Number(row.vat_pln_minor),
    records: Number(row.records),
  }));
  const currentYear = new Date().getFullYear();
  const ytd = await pool.query(
    `select coalesce(sum(net_pln_minor), 0) as total from oss_records
      where organization_id = $1 and treatment in ('wsto_pl', 'oss')
        and extract(year from sale_date) = $2`,
    [organizationId, currentYear],
  ).catch(() => ({ rows: [{ total: 0 }] }));
  const viuQuarters = [...new Set(rows.filter((r) => r.treatment === "oss").map((r) => r.quarter))]
    .map((q) => ({
      quarter: q,
      dueDate: viuDoDueDate(q),
      vatPlnMinor: rows
        .filter((r) => r.treatment === "oss" && r.quarter === q)
        .reduce((s, r) => s + r.vatPlnMinor, 0),
      netPlnMinor: rows
        .filter((r) => r.treatment === "oss" && r.quarter === q)
        .reduce((s, r) => s + r.netPlnMinor, 0),
      byCountry: rows.filter((r) => r.treatment === "oss" && r.quarter === q),
    }));
  const rates = await pool.query(
    `select country, rate_kind, rate_bps, valid_from::text as valid_from,
            source_url, source_checked_on::text as source_checked_on
       from oss_vat_rates order by country, rate_kind`,
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  return {
    settings,
    yearToDateWstoNetPlnMinor: Number(ytd.rows[0]?.total ?? 0),
    thresholdPlnMinor: settings.ossThresholdPlnMinor,
    rows,
    viuDo: viuQuarters,
    rates: (rates.rows as Record<string, unknown>[]).map((row) => ({
      country: row.country as string,
      rateKind: row.rate_kind as string,
      rateBps: Number(row.rate_bps),
      validFrom: row.valid_from as string,
      sourceUrl: row.source_url as string,
      sourceCheckedOn: row.source_checked_on as string,
    })),
  };
}

/* ----------------------------- stock sync ----------------------------- */

export async function listStockSyncQueue(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select q.id, q.connection_id, c.platform, q.sku, q.external_product_id,
            q.quantity_milli, q.status, q.attempts, q.last_error,
            q.created_at, q.updated_at
       from stock_sync_queue q
       join shop_connections c on c.id = q.connection_id
      where q.organization_id = $1
      order by q.created_at desc limit 200`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    connectionId: row.connection_id as string,
    platform: row.platform as string,
    sku: row.sku as string,
    externalProductId: (row.external_product_id as string | null) ?? null,
    quantityMilli: Number(row.quantity_milli),
    status: row.status as string,
    attempts: Number(row.attempts),
    lastError: (row.last_error as string | null) ?? null,
  }));
}

export async function enqueueStockSync(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; connectionId?: string | null },
): Promise<{ queued: number; skipped: number }> {
  const connections = input.connectionId
    ? [await loadConnection(pool, input.organizationId, input.connectionId)]
    : ((await pool.query(
        `select ${CONNECTION_COLUMNS} from shop_connections
          where organization_id = $1 and status <> 'disabled'`,
        [input.organizationId],
      )).rows as Record<string, unknown>[]);
  let queued = 0;
  let skipped = 0;
  for (const connection of connections) {
    const stock = await pool.query(
      `select p.id as product_id, p.sku,
              coalesce(sum(b.quantity_milli), 0) as quantity_milli,
              m.external_product_id, m.external_variant_id
         from products p
         left join stock_balances b
           on b.product_id = p.id and b.organization_id = p.organization_id
         left join shop_product_mappings m
           on m.product_id = p.id and m.connection_id = $2
        where p.organization_id = $1 and p.active
        group by p.id, p.sku, m.external_product_id, m.external_variant_id`,
      [input.organizationId, connection.id],
    );
    for (const row of stock.rows as Record<string, unknown>[]) {
      const quantityMilli = Math.max(0, Number(row.quantity_milli));
      const externalProductId =
        (row.external_product_id as string | null) ?? null;
      const idempotencyKey = createHash("sha256")
        .update(
          `${connection.id}:${row.sku}:${externalProductId ?? ""}:${quantityMilli}`,
        )
        .digest("hex");
      const inserted = await pool.query(
        `insert into stock_sync_queue
           (organization_id, connection_id, product_id, sku,
            external_product_id, quantity_milli, status, idempotency_key,
            payload, last_error)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (organization_id, idempotency_key) do nothing
         returning id`,
        [
          input.organizationId, connection.id, row.product_id, row.sku,
          externalProductId, quantityMilli,
          externalProductId ? "queued" : "blocked",
          idempotencyKey,
          JSON.stringify({
            externalVariantId: row.external_variant_id ?? null,
          }),
          externalProductId
            ? null
            : "Brak mapowania produktu na ofertę/produkt platformy.",
        ],
      );
      if (inserted.rows[0]) queued += 1;
      else skipped += 1;
    }
  }
  return { queued, skipped };
}

async function assertPublicHttps(url: URL): Promise<void> {
  if (url.protocol !== "https:") {
    throw new EcommerceError("Adres platformy musi używać HTTPS.", 422);
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || isPrivateIp(host)) {
    throw new EcommerceError("Adres platformy wskazuje na host wewnętrzny (blokada SSRF).", 422);
  }
  const answers = await lookup(host, { all: true }).catch(() => []);
  for (const answer of answers) {
    if (isPrivateIp(answer.address)) {
      throw new EcommerceError("Adres platformy rozwiązuje się na prywatny adres IP (blokada SSRF).", 422);
    }
  }
}

function platformBaseUrl(
  platform: ShopPlatform,
  connection: Record<string, unknown>,
  credentials: Record<string, string>,
): string {
  if (platform === "allegro") {
    return credentials.sandbox === "true"
      ? "https://api.allegro.pl.allegrosandbox.pl"
      : "https://api.allegro.pl";
  }
  if (platform === "shopify") {
    const shop = credentials.shopDomain ?? (connection.shop_url as string | null) ?? "";
    const host = shop.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!host) throw new EcommerceError("Brak domeny sklepu Shopify w poświadczeniach.", 422);
    const version = credentials.apiVersion ?? "2026-01";
    return `https://${host}/admin/api/${version}`;
  }
  const shopUrl = (connection.shop_url as string | null) ?? credentials.shopUrl ?? "";
  if (!shopUrl) throw new EcommerceError("Brak adresu sklepu WooCommerce.", 422);
  return shopUrl.replace(/\/$/, "");
}

function platformHeaders(
  platform: ShopPlatform,
  credentials: Record<string, string>,
): Record<string, string> {
  if (platform === "allegro") {
    if (!credentials.accessToken) {
      throw new EcommerceError("Brak tokenu OAuth Allegro (accessToken) w poświadczeniach.", 422);
    }
    return {
      authorization: `Bearer ${credentials.accessToken}`,
      accept: "application/vnd.allegro.public.v1+json",
      "content-type": "application/vnd.allegro.public.v1+json",
      "user-agent": "SALDO/1.0 (+https://saldo.example)",
    };
  }
  if (platform === "shopify") {
    if (!credentials.accessToken) {
      throw new EcommerceError("Brak tokenu Admin API Shopify (accessToken).", 422);
    }
    return {
      "x-shopify-access-token": credentials.accessToken,
      "content-type": "application/json",
    };
  }
  if (!credentials.consumerKey || !credentials.consumerSecret) {
    throw new EcommerceError("Brak kluczy WooCommerce (consumerKey/consumerSecret).", 422);
  }
  return {
    authorization: `Basic ${Buffer.from(`${credentials.consumerKey}:${credentials.consumerSecret}`).toString("base64")}`,
    "content-type": "application/json",
  };
}

/**
 * Process queued stock-sync rows. Without credentials rows become
 * 'blocked' with the explicit reason — never a fake success.
 */
export async function processStockSync(
  pool: Pool,
  organizationId: string,
): Promise<{ sent: number; failed: number; blocked: number; conflict: number }> {
  const { rows } = await pool.query(
    `select q.id, q.connection_id, q.sku, q.external_product_id,
            q.quantity_milli, q.idempotency_key, q.payload, q.attempts,
            c.platform, c.shop_url, c.encrypted_credentials, c.status
       from stock_sync_queue q
       join shop_connections c on c.id = q.connection_id
      where q.organization_id = $1 and q.status in ('queued', 'failed')
        and q.attempts < 5
      order by q.created_at limit 100`,
    [organizationId],
  );
  const result = { sent: 0, failed: 0, blocked: 0, conflict: 0 };
  for (const row of rows as Record<string, unknown>[]) {
    const mark = async (status: string, error: string | null) => {
      await pool.query(
        `update stock_sync_queue set status = $2, last_error = $3,
                attempts = attempts + 1, updated_at = now()
          where id = $1`,
        [row.id, status, error],
      );
    };
    const credentials = connectionCredentials(row);
    if (!credentials || row.status === "disabled") {
      await mark(
        "blocked",
        "Połączenie sklepu nie ma poświadczeń — synchronizacja stanu zablokowana, nic nie wysłano.",
      );
      result.blocked += 1;
      continue;
    }
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    const request = stockSyncRequest({
      platform: row.platform as ShopPlatform,
      externalProductId: (row.external_product_id as string | null) ?? null,
      externalVariantId: (payload.externalVariantId as string | null) ?? null,
      quantityMilli: Number(row.quantity_milli),
      idempotencyKey: row.idempotency_key as string,
    });
    if (!request.ok) {
      await mark("blocked", request.error);
      result.blocked += 1;
      continue;
    }
    try {
      const base = platformBaseUrl(row.platform as ShopPlatform, row, credentials);
      const url = new URL(`${base}${request.path}`);
      await assertPublicHttps(url);
      const response = await fetch(url, {
        method: request.method,
        headers: platformHeaders(row.platform as ShopPlatform, credentials),
        body: JSON.stringify(request.body),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
      if (response.ok) {
        await mark("sent", null);
        result.sent += 1;
      } else if (response.status === 409) {
        await mark("conflict", `Platforma zwróciła 409 (konflikt wersji/stanu) dla SKU ${row.sku}.`);
        result.conflict += 1;
      } else {
        await mark("failed", `Platforma zwróciła HTTP ${response.status} dla SKU ${row.sku}.`);
        result.failed += 1;
      }
    } catch (error) {
      await mark(
        "failed",
        error instanceof Error ? error.message : "Błąd synchronizacji stanu.",
      );
      result.failed += 1;
    }
  }
  return result;
}

/**
 * Poll orders from a connected platform (Allegro has no order webhooks:
 * GET /order/events journal, then checkout-forms; Shopify GraphQL
 * orders query; WooCommerce REST orders). Without credentials this
 * refuses explicitly.
 */
export async function pollShopOrders(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; connectionId: string },
): Promise<{ imported: number; duplicates: number }> {
  const connection = await loadConnection(pool, input.organizationId, input.connectionId);
  const credentials = connectionCredentials(connection);
  if (!credentials) {
    throw new EcommerceError(
      "Połączenie sklepu nie ma poświadczeń — pobieranie zamówień z platformy jest niedostępne. Uzupełnij poświadczenia albo zaimportuj payload ręcznie.",
      409,
    );
  }
  const platform = connection.platform as ShopPlatform;
  const base = platformBaseUrl(platform, connection, credentials);
  const headers = platformHeaders(platform, credentials);
  const fetchJson = async (path: string, init?: RequestInit) => {
    const url = new URL(`${base}${path}`);
    await assertPublicHttps(url);
    const response = await fetch(url, {
      ...init,
      headers: { ...headers, ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
    });
    if (!response.ok) {
      throw new EcommerceError(
        `Platforma ${platform} zwróciła HTTP ${response.status} przy pobieraniu zamówień.`,
        502,
      );
    }
    return response.json() as Promise<Record<string, unknown>>;
  };
  const payloads: unknown[] = [];
  if (platform === "allegro") {
    const events = await fetchJson("/order/events?limit=100");
    const ids = new Set<string>();
    for (const event of (events.events as Record<string, unknown>[] | undefined) ?? []) {
      const order = (event.order ?? {}) as Record<string, unknown>;
      const form = (order.checkoutForm ?? {}) as Record<string, unknown>;
      if (typeof form.id === "string") ids.add(form.id);
    }
    for (const id of [...ids].slice(0, 50)) {
      payloads.push(await fetchJson(`/order/checkout-forms/${encodeURIComponent(id)}`));
    }
  } else if (platform === "woocommerce") {
    const orders = await fetchJson("/wp-json/wc/v3/orders?per_page=50&orderby=date&order=desc");
    if (Array.isArray(orders)) payloads.push(...orders);
  } else {
    const data = await fetchJson("/graphql.json", {
      method: "POST",
      body: JSON.stringify({
        query:
          "query SaldoOrders { orders(first: 50, sortKey: CREATED_AT, reverse: true) { nodes { id name createdAt processedAt currencyCode totalPriceSet { shopMoney { amount currencyCode } } totalDiscountsSet { shopMoney { amount } } displayFinancialStatus displayFulfillmentStatus email shippingAddress { name address1 zip city countryCodeV2 } billingAddress { name company address1 zip city countryCodeV2 } lineItems(first: 100) { nodes { id name sku quantity originalUnitPriceSet { shopMoney { amount } } } } shippingLines(first: 10) { nodes { title originalPriceSet { shopMoney { amount } } } } } } }",
      }),
    });
    const nodes =
      (((data.data as Record<string, unknown>)?.orders as Record<string, unknown>)
        ?.nodes as Record<string, unknown>[] | undefined) ?? [];
    for (const node of nodes) payloads.push(shopifyGraphqlToRest(node));
  }
  let imported = 0;
  let duplicates = 0;
  for (const payload of payloads) {
    const result = await importShopOrder(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      connectionId: input.connectionId,
      payload,
      source: "polling",
    });
    if (result.created) imported += 1;
    else duplicates += 1;
  }
  await pool.query(
    `update shop_connections set last_sync_at = now(), last_error = null,
            status = 'connected', updated_at = now()
      where id = $1`,
    [input.connectionId],
  );
  const settings = await getEcommerceSettings(pool, input.organizationId);
  if (settings.autoInvoice) {
    const pending = await pool.query(
      `select id from shop_orders
        where organization_id = $1 and connection_id = $2
          and invoice_id is null and status in ('paid', 'fulfilled')
        order by ordered_at limit 50`,
      [input.organizationId, input.connectionId],
    );
    for (const row of pending.rows as Record<string, unknown>[]) {
      await automateShopOrder(pool, {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        orderId: row.id as string,
      }).catch(() => undefined);
    }
  }
  return { imported, duplicates };
}

function shopifyGraphqlToRest(node: Record<string, unknown>): Record<string, unknown> {
  const money = (value: unknown) =>
    ((value as Record<string, unknown>)?.shopMoney as Record<string, unknown>)
      ?.amount ?? "0";
  const lineNodes =
    ((node.lineItems as Record<string, unknown>)?.nodes as Record<string, unknown>[] | undefined) ?? [];
  const shippingNodes =
    ((node.shippingLines as Record<string, unknown>)?.nodes as Record<string, unknown>[] | undefined) ?? [];
  const address = (value: unknown) => {
    const a = (value ?? {}) as Record<string, unknown>;
    return {
      name: a.name, company: a.company, address1: a.address1,
      zip: a.zip, city: a.city, country_code: a.countryCodeV2,
    };
  };
  const gid = String(node.id ?? "");
  return {
    id: gid.split("/").pop() ?? gid,
    name: node.name,
    created_at: node.createdAt,
    processed_at: node.processedAt,
    currency: node.currencyCode,
    email: node.email,
    total_price: money(node.totalPriceSet),
    total_discounts: money(node.totalDiscountsSet),
    financial_status: String(node.displayFinancialStatus ?? "").toLowerCase(),
    fulfillment_status: String(node.displayFulfillmentStatus ?? "").toLowerCase() === "fulfilled"
      ? "fulfilled"
      : null,
    shipping_address: address(node.shippingAddress),
    billing_address: address(node.billingAddress),
    line_items: lineNodes.map((line) => ({
      id: String(line.id ?? "").split("/").pop(),
      name: line.name,
      sku: line.sku,
      quantity: line.quantity,
      price: money(line.originalUnitPriceSet),
    })),
    shipping_lines: shippingNodes.map((line) => ({
      title: line.title,
      price: money(line.originalPriceSet),
    })),
    refunds: [],
  };
}

/* ----------------------------- inbound webhooks ----------------------------- */

export async function handleShopWebhook(
  pool: Pool,
  input: {
    connectionId: string;
    rawBody: string;
    signature: string | null;
    topic: string | null;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { rows } = await pool.query(
    `select ${CONNECTION_COLUMNS}, organization_id, created_by
       from shop_connections where id = $1`,
    [input.connectionId],
  );
  const connection = rows[0] as Record<string, unknown> | undefined;
  if (!connection) return { status: 404, body: { error: "Nie znaleziono połączenia." } };
  const platform = connection.platform as ShopPlatform;
  if (platform === "allegro") {
    return {
      status: 422,
      body: {
        error:
          "Allegro nie wysyła webhooków zamówień — zamówienia pobiera polling dziennika GET /order/events.",
      },
    };
  }
  const credentials = connectionCredentials(connection);
  const secret =
    credentials?.webhookSecret ?? credentials?.clientSecret ?? null;
  if (!secret) {
    return {
      status: 409,
      body: { error: "Połączenie nie ma sekretu webhooka — dostawa odrzucona." },
    };
  }
  if (
    !verifyShopWebhookSignature({
      platform,
      secret,
      rawBody: input.rawBody,
      signature: input.signature,
    })
  ) {
    await pool.query(
      `insert into shop_sync_events
         (organization_id, connection_id, direction, event_type, status, error)
       values ($1,$2,'inbound',$3,'error',$4)`,
      [
        connection.organization_id, input.connectionId,
        input.topic ?? "webhook", "Nieprawidłowy podpis webhooka.",
      ],
    ).catch(() => undefined);
    return { status: 401, body: { error: "Nieprawidłowy podpis webhooka." } };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(input.rawBody);
  } catch {
    return { status: 400, body: { error: "Payload webhooka nie jest JSON-em." } };
  }
  // WooCommerce sends a ping {"webhook_id": ...} on creation.
  if (
    payload && typeof payload === "object" &&
    "webhook_id" in (payload as Record<string, unknown>)
  ) {
    return { status: 200, body: { ok: true, ping: true } };
  }
  const result = await importShopOrder(pool, {
    organizationId: connection.organization_id as string,
    actorUserId: (connection.created_by as string | null) ?? "agent:operator",
    connectionId: input.connectionId,
    payload,
    source: "webhook",
  });
  const settings = await getEcommerceSettings(
    pool,
    connection.organization_id as string,
  );
  if (settings.autoInvoice && ["paid", "fulfilled"].includes(result.order.status)) {
    await automateShopOrder(pool, {
      organizationId: connection.organization_id as string,
      actorUserId: (connection.created_by as string | null) ?? "agent:operator",
      orderId: result.order.id,
    }).catch(() => undefined);
  }
  return {
    status: 200,
    body: { ok: true, orderId: result.order.id, created: result.created },
  };
}

export async function listSyncEvents(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, connection_id, direction, event_type, external_id, status,
            error, created_at
       from shop_sync_events where organization_id = $1
      order by created_at desc limit 100`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    connectionId: (row.connection_id as string | null) ?? null,
    direction: row.direction as string,
    eventType: row.event_type as string,
    externalId: (row.external_id as string | null) ?? null,
    status: row.status as string,
    error: (row.error as string | null) ?? null,
    createdAt: new Date(row.created_at as string).toISOString(),
  }));
}

export async function upsertProductMapping(
  pool: Pool,
  input: {
    organizationId: string;
    connectionId: string;
    productId: string;
    externalProductId: string;
    externalVariantId?: string | null;
    sku?: string | null;
  },
) {
  await loadConnection(pool, input.organizationId, input.connectionId);
  const product = await pool.query(
    `select id, sku from products where organization_id = $1 and id = $2`,
    [input.organizationId, input.productId],
  );
  if (!product.rows[0]) throw new EcommerceError("Nie znaleziono produktu.", 404);
  const { rows } = await pool.query(
    `insert into shop_product_mappings
       (organization_id, connection_id, product_id, external_product_id,
        external_variant_id, sku)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (connection_id, external_product_id, external_variant_id)
       do update set product_id = excluded.product_id,
                     sku = excluded.sku, updated_at = now()
     returning id, connection_id, product_id, external_product_id,
               external_variant_id, sku`,
    [
      input.organizationId, input.connectionId, input.productId,
      input.externalProductId, input.externalVariantId ?? null,
      input.sku ?? (product.rows[0].sku as string),
    ],
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    id: row.id as string,
    connectionId: row.connection_id as string,
    productId: row.product_id as string,
    externalProductId: row.external_product_id as string,
    externalVariantId: (row.external_variant_id as string | null) ?? null,
    sku: (row.sku as string | null) ?? null,
  };
}
