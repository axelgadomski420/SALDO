import assert from "node:assert/strict";
import { test } from "node:test";
import {
  baseStockUpdateParameters,
  parseBaseInvoices,
  parseBaseOrders,
  parseBaseStock,
  parseWarehouseImportCsv,
  planStockSync,
  unwrapBaseResponse,
  BasePayloadError,
} from "../src/domain/warehouseSync.ts";

/* Fixtures shaped after the official Base API documentation
   (api.baselinker.com): one connector endpoint, SUCCESS envelope. */

const ORDERS_FIXTURE = {
  status: "SUCCESS",
  orders: [
    {
      order_id: 123456,
      date_add: 1765000000,
      currency: "PLN",
      invoice_full_name: "Przykładowa Sp. z o.o.",
      invoice_nip: "5261040828",
      products: [
        { product_id: 11, sku: "ABC-1", name: "Produkt A", quantity: 2, price_brutto: 123.0, tax_rate: 23 },
        { product_id: 12, sku: "ABC-2", name: "Produkt B", quantity: 1, price_brutto: 54.0, tax_rate: 8 },
      ],
    },
  ],
};

test("Base orders normalize to grosze and milli-units", () => {
  const [order] = parseBaseOrders(ORDERS_FIXTURE);
  assert.ok(order);
  assert.equal(order.externalId, "123456");
  assert.equal(order.buyerNip, "5261040828");
  assert.equal(order.lines.length, 2);
  assert.equal(order.lines[0]?.quantityMilli, 2000);
  assert.equal(order.lines[0]?.unitGrossMinor, 12300);
  assert.equal(order.totalGrossMinor, 2 * 12300 + 5400);
});

test("Base error envelope throws with the provider message", () => {
  assert.throws(
    () => unwrapBaseResponse({ status: "ERROR", error_code: "ERROR_TOKEN", error_message: "Invalid token" }),
    (error: unknown) => error instanceof BasePayloadError && /ERROR_TOKEN/.test(error.message),
  );
});

test("Base invoices parse and keep the order link", () => {
  const invoices = parseBaseInvoices({
    status: "SUCCESS",
    invoices: [
      { invoice_id: 77, number: "FV/1", order_id: 123456, name: "Klient", nip: "5261040828", total_brutto: 300.0, date_add: 1765000000 },
    ],
  });
  assert.equal(invoices[0]?.externalId, "77");
  assert.equal(invoices[0]?.orderExternalId, "123456");
  assert.equal(invoices[0]?.grossMinor, 30000);
});

test("Base stock parses both the list and the map shape", () => {
  const fromList = parseBaseStock({
    status: "SUCCESS",
    products: [{ product_id: 11, sku: "ABC-1", stock: 5 }],
  });
  assert.deepEqual(fromList, [{ productId: "11", sku: "ABC-1", quantityMilli: 5000 }]);
  const fromMap = parseBaseStock({
    status: "SUCCESS",
    products: { "11": { sku: "ABC-1", stock: 3 } },
  });
  assert.equal(fromMap[0]?.quantityMilli, 3000);
});

test("stock update parameters use decimal quantities per product id", () => {
  const params = baseStockUpdateParameters(9, [{ productId: "11", quantityMilli: 2500 }]);
  assert.deepEqual(params, { inventory_id: 9, products: { "11": 2.5 } });
});

test("planStockSync: manual source records conflicts and changes nothing", () => {
  const plan = planStockSync({
    saldo: [{ sku: "ABC-1", quantityMilli: 5000 }],
    base: [{ productId: "11", sku: "ABC-1", quantityMilli: 3000 }],
    source: "manual",
  });
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.pushToBase.length, 0);
  assert.equal(plan.applyToSaldo.length, 0);
});

test("planStockSync: saldo source pushes, base source applies, equal stock is silent", () => {
  const push = planStockSync({
    saldo: [{ sku: "A", quantityMilli: 7000 }],
    base: [{ productId: "1", sku: "A", quantityMilli: 2000 }],
    source: "saldo",
  });
  assert.deepEqual(push.pushToBase, [{ productId: "1", sku: "A", quantityMilli: 7000 }]);
  const apply = planStockSync({
    saldo: [{ sku: "A", quantityMilli: 7000 }],
    base: [{ productId: "1", sku: "A", quantityMilli: 2000 }],
    source: "base",
  });
  assert.deepEqual(apply.applyToSaldo, [{ sku: "A", quantityMilli: 2000 }]);
  const equal = planStockSync({
    saldo: [{ sku: "A", quantityMilli: 2000 }],
    base: [{ productId: "1", sku: "A", quantityMilli: 2000 }],
    source: "manual",
  });
  assert.equal(equal.conflicts.length, 0);
});

test("warehouse CSV import: Subiekt preset headers, per-row errors", () => {
  const csv = [
    "Symbol;Nazwa;Stan; Cena netto ;VAT",
    "ABC-1;Produkt A;5;100,00;23",
    "ABC-2;;3;10,00;23",
    "ABC-3;Produkt C;xyz;10,00;23",
    "ABC-1;Duplikat;1;1,00;23",
  ].join("\n");
  const result = parseWarehouseImportCsv(csv, "subiekt");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.quantityMilli, 5000);
  assert.equal(result.rows[0]?.priceNetMinor, 10000);
  assert.equal(result.errors.length, 3);
});

test("warehouse CSV import: Base preset headers in English", () => {
  const csv = "SKU,Name,Stock,Price,VAT\nB-1,Widget,2,9.99,23";
  const result = parseWarehouseImportCsv(csv, "base");
  assert.equal(result.errors.length, 0);
  assert.equal(result.rows[0]?.sku, "B-1");
  assert.equal(result.rows[0]?.priceNetMinor, 999);
});

test("warehouse CSV import: missing required headers is one clear error", () => {
  const result = parseWarehouseImportCsv("foo;bar\n1;2", "optima");
  assert.equal(result.rows.length, 0);
  assert.equal(result.errors.length, 1);
});
