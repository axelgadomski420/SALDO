/**
 * SALDO warehouse synchronization — Base (BaseLinker) API shapes and
 * file-import mapping, as a pure domain core.
 *
 * Base API contract (official documentation at api.baselinker.com):
 * one endpoint (connector.php), POST with `method` + JSON `parameters`,
 * the account token in the `X-BLToken` header, answers shaped
 * `{ status: "SUCCESS" | "ERROR", ... }`. Base publishes a limit of
 * 100 requests per minute per token; the server adapter throttles to
 * stay under it. Base has no push webhooks for orders/stock in the
 * public API, so synchronization is polling and every poll is logged
 * as a sync run (see docs/WAREHOUSE_BASE_IMPORT.md).
 *
 * Money is integer grosze, quantities integer milli-units — the same
 * units as the inventory core. Parsers are defensive: an unrecognized
 * payload yields an explicit error, never a guessed document.
 */

export type StockSource = "saldo" | "base" | "manual";
export const STOCK_SOURCES: readonly StockSource[] = ["saldo", "base", "manual"];

export class BasePayloadError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

/** Grosze from a decimal amount given as number or string ("12.34"). */
export function minorFromDecimal(value: unknown): number | null {
  const parsed = num(value);
  if (parsed === null) return null;
  return Math.round(parsed * 100);
}

/** Milli-units from a decimal quantity (3 = 3000). */
export function milliFromDecimal(value: unknown): number | null {
  const parsed = num(value);
  if (parsed === null) return null;
  return Math.round(parsed * 1000);
}

function dateFromUnix(value: unknown): string | null {
  const seconds = num(value);
  if (seconds === null || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

function vatRateFromTax(taxRate: unknown): string {
  const rate = num(taxRate);
  if (rate === null) return "23";
  if (rate === 0) return "0";
  const rounded = Math.round(rate);
  return [23, 8, 5].includes(rounded) ? String(rounded) : "23";
}

/** Unwrap a Base API answer or throw with the provider's error text. */
export function unwrapBaseResponse(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new BasePayloadError("Base zwróciło odpowiedź w nieoczekiwanym formacie.");
  }
  if (payload.status !== "SUCCESS") {
    const code = str(payload.error_code);
    const message = str(payload.error_message) || "nieznany błąd Base";
    throw new BasePayloadError(`Base: ${code ? `${code} ` : ""}${message}`);
  }
  return payload;
}

export interface BaseOrderLine {
  readonly sku: string;
  readonly name: string;
  readonly quantityMilli: number;
  /** Gross unit price, grosze (Base prices are brutto). */
  readonly unitGrossMinor: number;
  readonly vatRate: string;
}

export interface BaseOrder {
  readonly externalId: string;
  readonly buyerName: string;
  readonly buyerNip: string | null;
  readonly currency: string;
  readonly date: string | null;
  readonly lines: readonly BaseOrderLine[];
  readonly totalGrossMinor: number;
}

export function normalizeBaseOrder(raw: unknown): BaseOrder {
  if (!isRecord(raw)) throw new BasePayloadError("Zamówienie Base ma zły format.");
  const externalId = str(raw.order_id);
  if (!externalId) throw new BasePayloadError("Zamówienie Base bez order_id.");
  const products = Array.isArray(raw.products) ? raw.products : [];
  const lines: BaseOrderLine[] = [];
  for (const product of products) {
    if (!isRecord(product)) continue;
    const quantityMilli = milliFromDecimal(product.quantity) ?? 0;
    const unitGrossMinor = minorFromDecimal(product.price_brutto) ?? 0;
    if (quantityMilli <= 0) continue;
    lines.push({
      sku: str(product.sku),
      name: str(product.name) || str(product.sku) || "Pozycja Base",
      quantityMilli,
      unitGrossMinor,
      vatRate: vatRateFromTax(product.tax_rate),
    });
  }
  const totalGrossMinor = lines.reduce(
    (sum, line) => sum + Math.round((line.quantityMilli * line.unitGrossMinor) / 1000),
    0,
  );
  const buyerName =
    str(raw.invoice_full_name) || str(raw.delivery_full_name) || str(raw.user_login) || "Klient Base";
  const nip = str(raw.invoice_nip).replace(/[^0-9]/g, "");
  const currency = str(raw.currency).toUpperCase();
  return {
    externalId,
    buyerName,
    buyerNip: nip.length === 10 ? nip : null,
    currency: ["PLN", "EUR", "USD"].includes(currency) ? currency : "PLN",
    date: dateFromUnix(raw.date_add),
    lines,
    totalGrossMinor,
  };
}

export function parseBaseOrders(payload: unknown): BaseOrder[] {
  const body = unwrapBaseResponse(payload);
  const orders = Array.isArray(body.orders) ? body.orders : [];
  return orders.map((order) => normalizeBaseOrder(order));
}

export interface BaseInvoice {
  readonly externalId: string;
  readonly number: string;
  readonly orderExternalId: string | null;
  readonly buyerName: string;
  readonly buyerNip: string | null;
  readonly grossMinor: number | null;
  readonly date: string | null;
}

export function parseBaseInvoices(payload: unknown): BaseInvoice[] {
  const body = unwrapBaseResponse(payload);
  const invoices = Array.isArray(body.invoices) ? body.invoices : [];
  const result: BaseInvoice[] = [];
  for (const raw of invoices) {
    if (!isRecord(raw)) continue;
    const externalId = str(raw.invoice_id);
    if (!externalId) continue;
    const nip = str(raw.nip).replace(/[^0-9]/g, "");
    result.push({
      externalId,
      number: str(raw.number) || str(raw.full_number),
      orderExternalId: str(raw.order_id) || null,
      buyerName: str(raw.name) || str(raw.company) || "Klient Base",
      buyerNip: nip.length === 10 ? nip : null,
      grossMinor: minorFromDecimal(raw.total_brutto ?? raw.price_brutto),
      date: dateFromUnix(raw.date_add),
    });
  }
  return result;
}

export interface BaseStockEntry {
  readonly productId: string;
  readonly sku: string;
  readonly quantityMilli: number;
}

/**
 * getInventoryProductsStock answers either a list of products or a map
 * keyed by product id; both shapes normalize to entries.
 */
export function parseBaseStock(payload: unknown): BaseStockEntry[] {
  const body = unwrapBaseResponse(payload);
  const raw = body.products;
  const entries: BaseStockEntry[] = [];
  const push = (productId: string, record: Record<string, unknown>) => {
    const quantityMilli = milliFromDecimal(record.stock ?? record.quantity);
    if (quantityMilli === null) return;
    entries.push({ productId, sku: str(record.sku), quantityMilli });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isRecord(item)) push(str(item.product_id), item);
    }
  } else if (isRecord(raw)) {
    for (const [productId, item] of Object.entries(raw)) {
      if (isRecord(item)) push(productId, item);
    }
  }
  return entries;
}

/** Parameters for updateInventoryProductsStock (stock per product id). */
export function baseStockUpdateParameters(
  inventoryId: number,
  updates: readonly { productId: string; quantityMilli: number }[],
): Record<string, unknown> {
  const products: Record<string, number> = {};
  for (const update of updates) {
    products[update.productId] = update.quantityMilli / 1000;
  }
  return { inventory_id: inventoryId, products };
}

/* ------------------------- stock conflict plan ------------------------ */

export interface StockConflict {
  readonly sku: string;
  readonly saldoQuantityMilli: number;
  readonly baseQuantityMilli: number;
}

export interface StockSyncPlan {
  /** Quantities to push into Base (source of truth: SALDO). */
  readonly pushToBase: readonly { productId: string; sku: string; quantityMilli: number }[];
  /** Quantities to book into SALDO as COUNT corrections (source: Base). */
  readonly applyToSaldo: readonly { sku: string; quantityMilli: number }[];
  /** Divergences awaiting an explicit human decision. */
  readonly conflicts: readonly StockConflict[];
}

/**
 * Compare SALDO balances with Base stock by SKU. The source of truth
 * chosen per connection decides automatically; 'manual' records every
 * divergence as an open conflict and changes nothing on either side.
 */
export function planStockSync(input: {
  saldo: readonly { sku: string; quantityMilli: number }[];
  base: readonly BaseStockEntry[];
  source: StockSource;
}): StockSyncPlan {
  const saldoBySku = new Map(input.saldo.map((row) => [row.sku, row.quantityMilli]));
  const pushToBase: { productId: string; sku: string; quantityMilli: number }[] = [];
  const applyToSaldo: { sku: string; quantityMilli: number }[] = [];
  const conflicts: StockConflict[] = [];
  for (const entry of input.base) {
    if (!entry.sku) continue;
    const saldoQuantity = saldoBySku.get(entry.sku);
    if (saldoQuantity === undefined) continue;
    if (saldoQuantity === entry.quantityMilli) continue;
    if (input.source === "saldo") {
      pushToBase.push({ productId: entry.productId, sku: entry.sku, quantityMilli: saldoQuantity });
    } else if (input.source === "base") {
      applyToSaldo.push({ sku: entry.sku, quantityMilli: entry.quantityMilli });
    } else {
      conflicts.push({
        sku: entry.sku,
        saldoQuantityMilli: saldoQuantity,
        baseQuantityMilli: entry.quantityMilli,
      });
    }
  }
  return { pushToBase, applyToSaldo, conflicts };
}

/* --------------------------- file import ------------------------------ */

export type WarehouseImportPreset = "base" | "subiekt" | "optima" | "generic";
export const WAREHOUSE_IMPORT_PRESETS: readonly WarehouseImportPreset[] = [
  "base",
  "subiekt",
  "optima",
  "generic",
];

/**
 * Column mapping presets: normalized header (lowercase, no spaces or
 * underscores) → field. Subiekt and Optima exports use Polish headers;
 * Base exports use English ones. 'generic' accepts both vocabularies.
 */
export const IMPORT_COLUMN_ALIASES: Readonly<
  Record<"sku" | "name" | "quantity" | "priceNet" | "vatRate" | "unit", readonly string[]>
> = {
  sku: ["sku", "kod", "indeks", "symbol", "kodtowaru", "productid", "idproduktu"],
  name: ["nazwa", "name", "produkt", "nazwatowaru", "productname"],
  quantity: ["stan", "ilość", "ilosc", "quantity", "stock", "stanmagazynowy", "ilośćszt"],
  priceNet: ["cenanetto", "cena", "price", "pricenetto", "cenazakupu", "cenajednostkowanetto"],
  vatRate: ["vat", "stawkavat", "stawka", "taxrate", "ptw"],
  unit: ["jednostka", "unit", "jm", "jednostkamiary"],
};

export interface WarehouseImportRow {
  readonly line: number;
  readonly sku: string;
  readonly name: string;
  readonly quantityMilli: number | null;
  readonly priceNetMinor: number | null;
  readonly vatRate: string;
  readonly unit: string;
}

export interface WarehouseImportResult {
  readonly rows: readonly WarehouseImportRow[];
  readonly errors: readonly { line: number; message: string }[];
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseDecimalMinor(raw: string): number | null {
  const match = /^(-?\d{1,12})(?:[.,](\d{1,2}))?$/.exec(raw.replace(/\s/g, ""));
  if (!match) return null;
  const sign = (match[1] as string).startsWith("-") ? -1 : 1;
  return sign * (Math.abs(Number(match[1])) * 100 + Number((match[2] ?? "").padEnd(2, "0")));
}

function parseDecimalMilli(raw: string): number | null {
  const match = /^(-?\d{1,9})(?:[.,](\d{1,3}))?$/.exec(raw.replace(/\s/g, ""));
  if (!match) return null;
  const sign = (match[1] as string).startsWith("-") ? -1 : 1;
  return sign * (Math.abs(Number(match[1])) * 1000 + Number((match[2] ?? "").padEnd(3, "0")));
}

/**
 * Parse a warehouse CSV export (products + stock) under a preset.
 * Every bad row is reported with its line number; valid rows are
 * returned for preview and are written only after the caller applies
 * the batch — parsing never mutates anything.
 */
export function parseWarehouseImportCsv(
  text: string,
  preset: WarehouseImportPreset,
): WarehouseImportResult {
  void preset; // presets share the alias table; the preset is recorded on the batch for provenance
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { rows: [], errors: [{ line: 1, message: "Plik jest pusty." }] };
  }
  const delimiter = (lines[0] as string).includes(";") ? ";" : ",";
  const header = splitCsvLine(lines[0] as string, delimiter).map((h) =>
    h.toLowerCase().replace(/[\s_]+/g, ""),
  );
  const column = (aliases: readonly string[]) => header.findIndex((h) => aliases.includes(h));
  const idx = {
    sku: column(IMPORT_COLUMN_ALIASES.sku),
    name: column(IMPORT_COLUMN_ALIASES.name),
    quantity: column(IMPORT_COLUMN_ALIASES.quantity),
    priceNet: column(IMPORT_COLUMN_ALIASES.priceNet),
    vatRate: column(IMPORT_COLUMN_ALIASES.vatRate),
    unit: column(IMPORT_COLUMN_ALIASES.unit),
  };
  if (idx.sku < 0 || idx.name < 0) {
    return {
      rows: [],
      errors: [
        {
          line: 1,
          message:
            "Nagłówek musi zawierać kolumny SKU/kod oraz nazwę (opcjonalnie: stan, cena netto, VAT, jednostka).",
        },
      ],
    };
  }
  const rows: WarehouseImportRow[] = [];
  const errors: { line: number; message: string }[] = [];
  const seenSku = new Set<string>();
  for (let i = 1; i < lines.length; i += 1) {
    const line = i + 1;
    const cells = splitCsvLine(lines[i] as string, delimiter);
    const get = (index: number) => (index >= 0 ? (cells[index] ?? "") : "");
    const sku = get(idx.sku);
    const name = get(idx.name);
    if (!sku || !name) {
      errors.push({ line, message: "Wiersz bez SKU albo nazwy — pominięty." });
      continue;
    }
    if (seenSku.has(sku)) {
      errors.push({ line, message: `Zduplikowane SKU ${sku} w pliku — pominięte.` });
      continue;
    }
    seenSku.add(sku);
    let quantityMilli: number | null = null;
    if (idx.quantity >= 0 && get(idx.quantity) !== "") {
      quantityMilli = parseDecimalMilli(get(idx.quantity));
      if (quantityMilli === null) {
        errors.push({ line, message: `Nierozpoznany stan „${get(idx.quantity)}” dla SKU ${sku}.` });
        continue;
      }
    }
    let priceNetMinor: number | null = null;
    if (idx.priceNet >= 0 && get(idx.priceNet) !== "") {
      priceNetMinor = parseDecimalMinor(get(idx.priceNet));
      if (priceNetMinor === null || priceNetMinor < 0) {
        errors.push({ line, message: `Nierozpoznana cena netto dla SKU ${sku}.` });
        continue;
      }
    }
    const vatRaw = idx.vatRate >= 0 ? get(idx.vatRate).replace("%", "").trim() : "";
    const vatRate = vatRaw === "" ? "23" : vatRateFromTax(vatRaw === "zw" ? 0 : vatRaw);
    rows.push({
      line,
      sku,
      name,
      quantityMilli,
      priceNetMinor,
      vatRate: vatRaw.toLowerCase() === "zw" ? "zw" : vatRate,
      unit: get(idx.unit) || "szt.",
    });
  }
  return { rows, errors };
}
