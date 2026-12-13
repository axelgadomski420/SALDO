import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  decideVatTreatment,
  moneyToMinor,
  ossRateKind,
  parseAllegroOrder,
  parseShopifyOrder,
  parseWooOrder,
  quarterOf,
  splitGrossByBps,
  stockSyncRequest,
  verifyShopWebhookSignature,
  viuDoDueDate,
} from "../src/domain/ecommerce.ts";
import { computeInvoice, generateFa3Xml } from "../src/domain/invoices.ts";

/** Fixtures follow the official platform documentation shapes. */

const allegroFixture = {
  id: "0f6f0c2a-0000-4000-8000-000000000001",
  buyer: {
    login: "klient123",
    email: "klient@example.pl",
    firstName: "Jan",
    lastName: "Kowalski",
    companyName: "Kowalski Sp. z o.o.",
  },
  payment: { finishedAt: "2026-12-10T10:00:00Z", paidAmount: { amount: "245.99", currency: "PLN" } },
  fulfillment: { status: "READY_FOR_PROCESSING" },
  delivery: {
    cost: { amount: "19.99", currency: "PLN" },
    address: {
      firstName: "Jan",
      lastName: "Kowalski",
      companyName: "Kowalski Sp. z o.o.",
      street: "ul. Testowa 1",
      city: "Warszawa",
      postCode: "00-001",
      countryCode: "PL",
    },
  },
  invoice: {
    required: true,
    address: {
      company: { name: "Kowalski Sp. z o.o.", taxId: "5261040828" },
      street: "ul. Testowa 1",
      city: "Warszawa",
      postCode: "00-001",
      countryCode: "PL",
    },
  },
  lineItems: [
    {
      id: "item-1",
      offer: { id: "12345678901", name: "Kubek SALDO", external: { id: "SKU-KUBEK" } },
      price: { amount: "113.00", currency: "PLN" },
      quantity: 2,
    },
  ],
  summary: { totalToPay: { amount: "245.99", currency: "PLN" } },
};

const shopifyFixture = {
  id: 450789469,
  order_number: 1001,
  name: "#1001",
  email: "anna@example.de",
  currency: "PLN",
  financial_status: "paid",
  fulfillment_status: null,
  total_price: "130.90",
  subtotal_price: "119.00",
  total_discounts: "0.00",
  total_tax: "19.00",
  created_at: "2026-12-10T09:00:00+01:00",
  customer: { first_name: "Anna", last_name: "Müller", email: "anna@example.de" },
  billing_address: {
    name: "Anna Müller",
    address1: "Hauptstr. 5",
    city: "Berlin",
    zip: "10115",
    country_code: "DE",
  },
  shipping_address: {
    name: "Anna Müller",
    address1: "Hauptstr. 5",
    city: "Berlin",
    zip: "10115",
    country_code: "DE",
  },
  line_items: [
    {
      id: 466157049,
      title: "Kubek SALDO",
      quantity: 1,
      price: "119.00",
      sku: "SKU-KUBEK",
      product_id: 632910392,
      variant_id: 808950810,
      tax_lines: [{ price: "19.00", rate: 0.19, title: "VAT" }],
    },
  ],
  shipping_lines: [{ title: "DHL", price: "11.90", tax_lines: [{ price: "1.90", rate: 0.19 }] }],
  note_attributes: [],
  refunds: [],
};

const wooFixture = {
  id: 723,
  number: "723",
  status: "processing",
  currency: "PLN",
  date_created: "2026-12-10T08:00:00",
  date_paid: "2026-12-10T08:05:00",
  discount_total: "0.00",
  shipping_total: "16.26",
  shipping_tax: "3.74",
  total: "143.00",
  billing: {
    first_name: "Piotr",
    last_name: "Nowak",
    company: "Nowak JDG",
    address_1: "ul. Polna 2",
    city: "Kraków",
    postcode: "30-001",
    country: "PL",
    email: "piotr@example.pl",
  },
  shipping: {
    first_name: "Piotr",
    last_name: "Nowak",
    address_1: "ul. Polna 2",
    city: "Kraków",
    postcode: "30-001",
    country: "PL",
  },
  line_items: [
    {
      id: 12,
      name: "Kubek SALDO",
      product_id: 34,
      variation_id: 0,
      quantity: 1,
      subtotal: "100.00",
      subtotal_tax: "23.00",
      total: "100.00",
      total_tax: "23.00",
      sku: "SKU-KUBEK",
    },
  ],
  shipping_lines: [{ method_title: "InPost", total: "16.26", total_tax: "3.74" }],
  fee_lines: [{ name: "Prowizja platformy", total: "-7.15", total_tax: "0.00" }],
  refunds: [{ id: 99, total: "-20.00", reason: "Częściowy zwrot" }],
  meta_data: [{ key: "_billing_nip", value: "5261040828" }],
};

describe("e-commerce order parsers (documentation fixtures)", () => {
  it("parses an Allegro checkout-form with B2B invoice data", () => {
    const order = parseAllegroOrder(allegroFixture);
    assert.equal(order.externalId, allegroFixture.id);
    assert.equal(order.status, "paid");
    assert.equal(order.buyerTaxId, "5261040828");
    assert.equal(order.shippingCountry, "PL");
    assert.equal(order.totalGrossMinor, 24599);
    assert.equal(order.shippingGrossMinor, 1999);
    assert.equal(order.lines[0].sku, "SKU-KUBEK");
    assert.equal(order.lines[0].grossMinor, 22600);
    // Commission is not part of the checkout form.
    assert.equal(order.commissionMinor, 0);
  });

  it("parses a Shopify order (DE B2C) with tax lines", () => {
    const order = parseShopifyOrder(shopifyFixture);
    assert.equal(order.externalId, "450789469");
    assert.equal(order.externalNumber, "#1001");
    assert.equal(order.status, "paid");
    assert.equal(order.shippingCountry, "DE");
    assert.equal(order.buyerTaxId, null);
    assert.equal(order.totalGrossMinor, 13090);
    assert.equal(order.lines[0].taxRateBps, 1900);
    assert.equal(order.lines[0].grossMinor, 11900);
    assert.equal(order.shippingGrossMinor, 1190);
  });

  it("parses a WooCommerce order with NIP meta, commission fee and refund", () => {
    const order = parseWooOrder(wooFixture);
    assert.equal(order.externalId, "723");
    assert.equal(order.status, "partially_refunded");
    assert.equal(order.buyerTaxId, "5261040828");
    assert.equal(order.totalGrossMinor, 14300);
    assert.equal(order.shippingGrossMinor, 2000);
    assert.equal(order.commissionMinor, 715);
    assert.equal(order.refundedMinor, 2000);
    assert.equal(order.lines[0].grossMinor, 12300);
  });

  it("moneyToMinor is exact for decimal strings", () => {
    assert.equal(moneyToMinor("119.00"), 11900);
    assert.equal(moneyToMinor("0.1"), 10);
    assert.equal(moneyToMinor("1 234,56"), 123456);
    assert.equal(moneyToMinor(19.99), 1999);
    assert.equal(moneyToMinor("abc"), 0);
  });
});

describe("OSS/WSTO VAT treatment", () => {
  const base = {
    ossRegistered: false,
    thresholdPlnMinor: 4_200_000,
    priorYearWstoNetPlnMinor: 0,
    yearToDateWstoNetPlnMinor: 0,
    netPlnMinor: 100_00,
  };
  it("domestic, export and WDT", () => {
    assert.equal(decideVatTreatment({ ...base, shippingCountry: "PL", buyerTaxId: null }).treatment, "domestic");
    assert.equal(decideVatTreatment({ ...base, shippingCountry: "US", buyerTaxId: null }).treatment, "export");
    assert.equal(decideVatTreatment({ ...base, shippingCountry: "DE", buyerTaxId: "DE123456789" }).treatment, "wdt");
  });
  it("below the 42 000 zł threshold WSTO is Polish-taxed (WSTO_EE)", () => {
    const decision = decideVatTreatment({ ...base, shippingCountry: "DE", buyerTaxId: null });
    assert.equal(decision.treatment, "wsto_pl");
  });
  it("the crossing sale itself is destination-taxed (OSS)", () => {
    const decision = decideVatTreatment({
      ...base,
      shippingCountry: "DE",
      buyerTaxId: null,
      yearToDateWstoNetPlnMinor: 4_199_999,
      netPlnMinor: 2,
    });
    assert.equal(decision.treatment, "oss");
  });
  it("prior-year excess or OSS registration means OSS from the first sale", () => {
    assert.equal(
      decideVatTreatment({ ...base, shippingCountry: "FR", buyerTaxId: null, priorYearWstoNetPlnMinor: 4_200_001 }).treatment,
      "oss",
    );
    assert.equal(
      decideVatTreatment({ ...base, shippingCountry: "FR", buyerTaxId: null, ossRegistered: true }).treatment,
      "oss",
    );
  });
  it("rate kinds and gross split", () => {
    assert.equal(ossRateKind("23"), "standard");
    assert.equal(ossRateKind("8"), "reduced");
    assert.equal(ossRateKind("0"), null);
    assert.deepEqual(splitGrossByBps(11900, 1900), { netMinor: 10000, vatMinor: 1900 });
    assert.equal(quarterOf("2026-12-10"), "2026-Q4");
    assert.equal(viuDoDueDate("2026-Q4"), "2027-01-31");
    assert.equal(viuDoDueDate("2026-Q1"), "2026-04-30");
  });
});

describe("shop webhook signatures", () => {
  const secret = "shpss_test_secret";
  const body = JSON.stringify(shopifyFixture);
  const signature = createHmac("sha256", secret).update(body).digest("base64");
  it("accepts a valid Shopify/WooCommerce HMAC and rejects tampering", () => {
    assert.equal(verifyShopWebhookSignature({ platform: "shopify", secret, rawBody: body, signature }), true);
    assert.equal(verifyShopWebhookSignature({ platform: "woocommerce", secret, rawBody: body, signature }), true);
    assert.equal(verifyShopWebhookSignature({ platform: "shopify", secret, rawBody: `${body} `, signature }), false);
    assert.equal(verifyShopWebhookSignature({ platform: "shopify", secret: "wrong", rawBody: body, signature }), false);
    assert.equal(verifyShopWebhookSignature({ platform: "shopify", secret, rawBody: body, signature: null }), false);
  });
  it("Allegro has no order webhooks", () => {
    assert.equal(verifyShopWebhookSignature({ platform: "allegro", secret, rawBody: body, signature }), false);
  });
});

describe("stock synchronization requests", () => {
  it("builds WooCommerce, Allegro and Shopify requests", () => {
    const woo = stockSyncRequest({ platform: "woocommerce", externalProductId: "34", externalVariantId: null, quantityMilli: 5000, idempotencyKey: "k1" });
    assert.equal(woo.ok, true);
    if (woo.ok) assert.equal(woo.path, "/wp-json/wc/v3/products/34");
    const allegro = stockSyncRequest({ platform: "allegro", externalProductId: "123", externalVariantId: null, quantityMilli: 3000, idempotencyKey: "k2" });
    assert.equal(allegro.ok, true);
    if (allegro.ok) assert.deepEqual(allegro.body, { stock: { available: 3 } });
    const shopify = stockSyncRequest({
      platform: "shopify",
      externalProductId: "gid://shopify/Product/1",
      externalVariantId: "gid://shopify/InventoryItem/2@gid://shopify/Location/3",
      quantityMilli: 7000,
      idempotencyKey: "k3",
    });
    assert.equal(shopify.ok, true);
    if (shopify.ok) assert.match(JSON.stringify(shopify.body), /inventorySetQuantities/);
  });
  it("blocks explicitly without a product mapping", () => {
    const blocked = stockSyncRequest({ platform: "woocommerce", externalProductId: null, externalVariantId: null, quantityMilli: 1000, idempotencyKey: "k" });
    assert.equal(blocked.ok, false);
  });
});

describe("OSS invoice computation and FA(3)", () => {
  it("computes a foreign 19% rate and maps it to P_13_5/P_14_5", () => {
    const totals = computeInvoice([
      { name: "Kubek SALDO", unit: "szt", quantityMilli: 1000, unitNetMinor: 10000, vatRate: "19" },
    ]);
    assert.equal(totals.netMinor, 10000);
    assert.equal(totals.vatMinor, 1900);
    assert.equal(totals.grossMinor, 11900);
    assert.equal(totals.summaries[0].vatRate, "19");

    const xml = generateFa3Xml(
      {
        number: "FV/2026/1",
        issueDate: "2026-12-10",
        saleDate: "2026-12-10",
        currency: "PLN",
        sellerName: "SALDO Test Sp. z o.o.",
        sellerNip: "5261040828",
        sellerAddressLine1: "ul. A 1",
        sellerAddressLine2: "00-001 Warszawa",
        buyerName: "Anna Müller",
        buyerNip: null,
        buyerAddressLine1: "Hauptstr. 5",
        buyerAddressLine2: "10115 Berlin",
        paymentDueDate: null,
        exemptionBasis: null,
        lines: [
          { name: "Kubek SALDO", unit: "szt", quantityMilli: 1000, unitNetMinor: 10000, vatRate: "19" },
        ],
      },
      new Date("2026-12-10T10:00:00Z"),
    );
    assert.match(xml, /<P_12>19<\/P_12>/);
    assert.match(xml, /<P_13_5>100\.00<\/P_13_5>/);
    assert.match(xml, /<P_14_5>19\.00<\/P_14_5>/);
  });
});
