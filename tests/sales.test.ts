import assert from "node:assert/strict";
import test from "node:test";
import {
  availableMilli,
  backlogNetMinor,
  checkMargins,
  computeOffer,
  deriveOrderStatus,
  marginBps,
  offerAnalytics,
  offerEditable,
  offerExpiredOn,
  resolvePrice,
  validateOfferLines,
  type PriceListEntry,
} from "../src/domain/sales.ts";
import { salesFindings } from "../src/domain/agents.ts";

test("offer discounts: line then overall, allocated to the grosz", () => {
  const totals = computeOffer(
    [
      { name: "A", unit: "szt.", quantityMilli: 2000, unitNetMinor: 10000, vatRate: "23", discountBps: 1000 },
      { name: "B", unit: "szt.", quantityMilli: 1000, unitNetMinor: 3333, vatRate: "8" },
      { name: "C", unit: "szt.", quantityMilli: 3000, unitNetMinor: 1111, vatRate: "23" },
    ],
    500,
  );
  // A: 200.00 -10% = 180.00; B: 33.33; C: 33.33; subtotal 246.66;
  // overall 5% = 12.33 allocated proportionally, sum exact.
  assert.equal(totals.netBeforeDiscountMinor, 26666);
  assert.equal(
    totals.lines.reduce((s, l) => s + l.overallDiscountMinor, 0),
    1233,
  );
  assert.equal(totals.discountMinor, 2000 + 1233);
  assert.equal(totals.netMinor, 26666 - 3233);
  assert.equal(
    totals.netMinor,
    totals.lines.reduce((s, l) => s + l.netMinor, 0),
  );
  assert.equal(totals.grossMinor, totals.netMinor + totals.vatMinor);
  for (const line of totals.lines) {
    assert.equal(line.grossMinor, line.netMinor + line.vatMinor);
  }
});

test("offer validation rejects empty lines and bad discounts", () => {
  assert.match(validateOfferLines([], 0) ?? "", /co najmniej jedną/);
  assert.match(
    validateOfferLines(
      [{ name: "A", unit: null, quantityMilli: 1000, unitNetMinor: 100, vatRate: "23", discountBps: 10001 }],
      0,
    ) ?? "",
    /0–100%/,
  );
  assert.equal(
    validateOfferLines(
      [{ name: "A", unit: null, quantityMilli: 1000, unitNetMinor: 100, vatRate: "23" }],
      0,
    ),
    null,
  );
});

test("offer status helpers: editable and expiry boundary", () => {
  assert.equal(offerEditable("draft"), true);
  assert.equal(offerEditable("sent"), true);
  assert.equal(offerEditable("accepted"), false);
  assert.equal(offerExpiredOn("2026-12-31", "2026-12-31"), false);
  assert.equal(offerExpiredOn("2026-12-31", "2027-01-01"), true);
});

const entry = (over: Partial<PriceListEntry>): PriceListEntry => ({
  priceListId: "list-1",
  productId: "prod-1",
  segment: null,
  currency: "PLN",
  unitNetMinor: 10000,
  minQuantityMilli: 0,
  validFrom: null,
  validTo: null,
  active: true,
  ...over,
});

test("price resolution: segment, promo and quantity tier ranking", () => {
  const entries = [
    entry({ unitNetMinor: 10000 }),
    entry({ segment: "hurt", unitNetMinor: 9000 }),
    entry({ segment: "hurt", unitNetMinor: 8500, minQuantityMilli: 10000 }),
    entry({
      segment: "hurt", unitNetMinor: 8000,
      validFrom: "2026-12-01", validTo: "2026-12-31",
    }),
    entry({ segment: "detal", unitNetMinor: 7000 }),
    entry({ unitNetMinor: 6000, currency: "EUR" }),
    entry({ unitNetMinor: 5000, active: false }),
  ];
  const base = {
    productId: "prod-1", segment: "hurt", currency: "PLN",
    quantityMilli: 1000, onDate: "2026-12-14",
  };
  // Promo inside its window wins for the segment.
  assert.equal(resolvePrice(entries, base)?.unitNetMinor, 8000);
  // Outside the promo window the segment price wins over generic.
  assert.equal(
    resolvePrice(entries, { ...base, onDate: "2027-01-15" })?.unitNetMinor,
    9000,
  );
  // Quantity tier applies when reached (outside promo).
  assert.equal(
    resolvePrice(entries, { ...base, onDate: "2027-01-15", quantityMilli: 10000 })
      ?.unitNetMinor,
    8500,
  );
  // Unknown segment falls back to generic; wrong currency has no price.
  assert.equal(
    resolvePrice(entries, { ...base, segment: "inny", onDate: "2027-01-15" })
      ?.unitNetMinor,
    10000,
  );
  assert.equal(resolvePrice(entries, { ...base, currency: "USD" }), null);
});

test("margin guard: unknown cost is null, below minimum flagged", () => {
  assert.equal(marginBps(10000, 8000), 2000);
  assert.equal(marginBps(0, 8000), null);
  const totals = computeOffer(
    [
      { name: "A", unit: null, quantityMilli: 1000, unitNetMinor: 10000, vatRate: "23", unitCostMinor: 9500 },
      { name: "B", unit: null, quantityMilli: 1000, unitNetMinor: 10000, vatRate: "23", unitCostMinor: null },
    ],
    0,
  );
  const checks = checkMargins(totals.lines, 1000);
  assert.equal(checks[0].belowMinimum, true);
  assert.equal(checks[0].marginBps, 500);
  assert.equal(checks[1].marginBps, null);
  assert.equal(checks[1].belowMinimum, false);
});

test("reservations availability and order status derivation", () => {
  assert.equal(availableMilli(10000, 4000), 6000);
  assert.equal(availableMilli(10000, 12000), -2000);
  const lines = [
    { productId: "p1", quantityMilli: 10000, deliveredQuantityMilli: 0 },
    { productId: null, quantityMilli: 1000, deliveredQuantityMilli: 0 },
  ];
  assert.equal(deriveOrderStatus({ current: "confirmed", lines }), "confirmed");
  lines[0].deliveredQuantityMilli = 4000;
  assert.equal(
    deriveOrderStatus({ current: "confirmed", lines }),
    "partially_delivered",
  );
  lines[0].deliveredQuantityMilli = 10000;
  assert.equal(deriveOrderStatus({ current: "confirmed", lines }), "completed");
  assert.equal(deriveOrderStatus({ current: "cancelled", lines }), "cancelled");
});

test("backlog counts only the uninvoiced remainder", () => {
  assert.equal(
    backlogNetMinor([
      { quantityMilli: 10000, invoicedQuantityMilli: 4000, unitNetMinor: 10000 },
      { quantityMilli: 1000, invoicedQuantityMilli: 1000, unitNetMinor: 5000 },
    ]),
    60000,
  );
});

test("offer analytics: conversion, average, acceptance time, lost reasons", () => {
  const analytics = offerAnalytics([
    { status: "accepted", grossMinor: 12300, currency: "PLN", sentAt: "2026-12-01T10:00:00Z", acceptedAt: "2026-12-02T10:00:00Z", rejectionReason: null },
    { status: "accepted", grossMinor: 24600, currency: "PLN", sentAt: "2026-12-01T10:00:00Z", acceptedAt: "2026-12-03T10:00:00Z", rejectionReason: null },
    { status: "rejected", grossMinor: 10000, currency: "PLN", sentAt: "2026-12-01T10:00:00Z", acceptedAt: null, rejectionReason: "Za drogo" },
    { status: "expired", grossMinor: 10000, currency: "PLN", sentAt: "2026-12-01T10:00:00Z", acceptedAt: null, rejectionReason: null },
    { status: "sent", grossMinor: 10000, currency: "PLN", sentAt: "2026-12-10T10:00:00Z", acceptedAt: null, rejectionReason: null },
  ]);
  assert.equal(analytics.total, 5);
  assert.equal(analytics.conversionPct, 50);
  assert.equal(analytics.averageAcceptanceHours, 36);
  assert.equal(analytics.lostReasons.length, 2);
  assert.equal(offerAnalytics([]).conversionPct, null);
});

test("SCOUT findings for expiring offers and overdue orders", () => {
  const findings = salesFindings({
    transactions: [],
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
    sales: {
      expiringOffers: [
        { id: "o1", number: "OFE/2026/1", buyerName: "Klient", grossMinor: 12300, currency: "PLN", validUntil: "2026-12-16", status: "viewed" },
      ],
      openOrders: 2,
      overdueOrders: [
        { id: "z1", number: "ZAM/2026/1", buyerName: "Klient", expectedDeliveryDate: "2026-12-10", backlogNetMinor: 50000 },
      ],
      backlogNetMinor: 80000,
    },
  });
  assert.equal(findings.length, 2);
  assert.ok(findings.every((f) => f.agentId === "scout"));
  assert.equal(findings[0].evidence[0].kind, "sales-offer");
  assert.equal(findings[1].evidence[0].kind, "sales-order");
  assert.deepEqual(
    salesFindings({
      transactions: [], problematicInvoices: [],
      pendingDocumentsOld: [], rejectedDocuments: [],
    }),
    [],
  );
});
