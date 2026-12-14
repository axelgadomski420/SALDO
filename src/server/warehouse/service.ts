/**
 * SALDO warehouse synchronization service — Base (BaseLinker)
 * connection, polling sync (orders / invoices / stock), explicit
 * stock-conflict resolution and CSV/XLSX warehouse file import.
 *
 * Honesty contract (docs/WAREHOUSE_BASE_IMPORT.md):
 *  - without a token the connection is 'not_configured' and every
 *    sync refuses with a clear error — nothing is faked;
 *  - the Base token is stored only as a SecretBox ciphertext and
 *    never returned to the browser;
 *  - Base has no public webhooks for orders/stock, so sync is polling
 *    and every poll leaves a base_sync_runs row;
 *  - documents are deduplicated by (organization, external type,
 *    external id): a repeated sync never creates a second invoice;
 *  - stock divergences under the 'manual' source of truth change
 *    nothing on either side until a human resolves the conflict.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { splitGrossByBps } from "@/domain/ecommerce";
import {
  computeInvoice,
  vatRateBps,
  type InvoiceLineInput,
} from "@/domain/invoices";
import {
  baseStockUpdateParameters,
  parseBaseInvoices,
  parseBaseOrders,
  parseBaseStock,
  parseWarehouseImportCsv,
  planStockSync,
  unwrapBaseResponse,
  BasePayloadError,
  type BaseOrder,
  type StockSource,
  type WarehouseImportPreset,
  type WarehouseImportResult,
} from "@/domain/warehouseSync";
import { appendAudit } from "@/server/audit";
import {
  createProduct,
  listStock,
  recordMovement,
} from "@/server/inventory/service";
import { createInvoice } from "@/server/invoices";
import { fixturesAllowed, testModesAllowed } from "@/server/productionGuard";
import { decryptSecret, encryptSecret, secretBoxKey } from "@/server/secretBox";
import { xlsxToCsv } from "./xlsx";

async function audit(
  pool: Pool,
  input: Parameters<typeof appendAudit>[1],
): Promise<void> {
  const client = await pool.connect();
  try {
    await appendAudit(client, input);
  } finally {
    client.release();
  }
}

export class WarehouseSyncError extends Error {
  readonly status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

function credentialKey(): Buffer {
  return secretBoxKey(
    "WAREHOUSE_SECRET_KEY",
    process.env.WAREHOUSE_SECRET_KEY ?? process.env.ECOMMERCE_SECRET_KEY ?? process.env.AUTH_SECRET_KEY,
    "Brak klucza szyfrowania tokenu Base (WAREHOUSE_SECRET_KEY albo ECOMMERCE_SECRET_KEY albo AUTH_SECRET_KEY) — SALDO nie zapisze tokenu jawnie.",
  );
}

const BASE_API_URL = "https://api.baselinker.com/connector.php";

/* ------------------------------ connection ----------------------------- */

export interface BaseConnectionView {
  readonly status: "not_configured" | "connected" | "error";
  readonly stockSource: StockSource;
  readonly inventoryId: number | null;
  readonly lastSyncAt: string | null;
  readonly lastError: string | null;
  readonly hasToken: boolean;
}

interface ConnectionRow {
  token_encrypted: string | null;
  inventory_id: string | number | null;
  stock_source: StockSource;
  status: BaseConnectionView["status"];
  last_error: string | null;
  last_sync_at: Date | string | null;
}

async function connectionRow(
  pool: Pool,
  organizationId: string,
): Promise<ConnectionRow | null> {
  const { rows } = await pool.query(
    `select token_encrypted, inventory_id, stock_source, status, last_error, last_sync_at
       from base_connections where organization_id = $1`,
    [organizationId],
  );
  return (rows[0] as ConnectionRow | undefined) ?? null;
}

export async function getBaseConnection(
  pool: Pool,
  organizationId: string,
): Promise<BaseConnectionView> {
  const row = await connectionRow(pool, organizationId);
  if (!row) {
    return {
      status: "not_configured",
      stockSource: "manual",
      inventoryId: null,
      lastSyncAt: null,
      lastError: null,
      hasToken: false,
    };
  }
  return {
    status: row.status,
    stockSource: row.stock_source,
    inventoryId: row.inventory_id === null ? null : Number(row.inventory_id),
    lastSyncAt: row.last_sync_at
      ? row.last_sync_at instanceof Date
        ? row.last_sync_at.toISOString()
        : String(row.last_sync_at)
      : null,
    lastError: row.last_error,
    hasToken: Boolean(row.token_encrypted),
  };
}

export async function saveBaseConnection(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    token?: string | null;
    inventoryId?: number | null;
    stockSource?: StockSource;
  },
): Promise<BaseConnectionView> {
  const existing = await connectionRow(pool, input.organizationId);
  const tokenEncrypted =
    input.token === undefined
      ? existing?.token_encrypted ?? null
      : input.token === null || input.token.trim() === ""
        ? null
        : encryptSecret(input.token.trim(), credentialKey());
  const status = tokenEncrypted ? "connected" : "not_configured";
  await pool.query(
    `insert into base_connections
       (organization_id, token_encrypted, inventory_id, stock_source, status, last_error, updated_by)
     values ($1, $2, $3, $4, $5, null, $6)
     on conflict (organization_id) do update
       set token_encrypted = excluded.token_encrypted,
           inventory_id = excluded.inventory_id,
           stock_source = excluded.stock_source,
           status = excluded.status,
           last_error = null,
           updated_by = excluded.updated_by,
           updated_at = now()`,
    [
      input.organizationId,
      tokenEncrypted,
      input.inventoryId ?? existing?.inventory_id ?? null,
      input.stockSource ?? existing?.stock_source ?? "manual",
      status,
      input.actorUserId,
    ],
  );
  await audit(pool, {
    organizationId: input.organizationId,
    actor: input.actorUserId,
    action: "warehouse.base_connection_saved",
    subject: input.organizationId,
    occurredAt: new Date().toISOString(),
    details: {
      stockSource: input.stockSource ?? existing?.stock_source ?? "manual",
      token: tokenEncrypted ? "set" : "cleared",
    },
  });
  return getBaseConnection(pool, input.organizationId);
}

/* ------------------------------ Base client ---------------------------- */

const lastCallAt = new Map<string, number>();

/** Base publishes 100 requests/minute per token — throttle to ≤ 90/min. */
async function throttle(tokenHash: string): Promise<void> {
  const now = Date.now();
  const previous = lastCallAt.get(tokenHash) ?? 0;
  const wait = Math.max(0, previous + 670 - now);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastCallAt.set(tokenHash, Date.now());
}

async function fixtureResponse(method: string): Promise<unknown | null> {
  if (!fixturesAllowed()) return null;
  const file = process.env.SALDO_BASE_FIXTURE_FILE;
  if (!file) return null;
  const parsed = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  return parsed[method] ?? null;
}

export async function callBaseApi(
  pool: Pool,
  organizationId: string,
  method: string,
  parameters: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const row = await connectionRow(pool, organizationId);
  if (!row?.token_encrypted) {
    throw new WarehouseSyncError(
      "Połączenie Base nie jest skonfigurowane — podaj token API Base.",
      409,
    );
  }
  // The fixture (tests only, behind the production guard) replaces the
  // network transport, never the configuration check: an unconfigured
  // connection refuses exactly as it would against the real API.
  const fixture = await fixtureResponse(method);
  if (fixture !== null) return unwrapBaseResponse(fixture);
  const token = decryptSecret(row.token_encrypted, credentialKey(), "Zapisany token Base jest uszkodzony — podaj go ponownie.");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await throttle(tokenHash);
  const url =
    testModesAllowed() && process.env.SALDO_BASE_API_URL
      ? process.env.SALDO_BASE_API_URL
      : BASE_API_URL;
  const body = new URLSearchParams({
    method,
    parameters: JSON.stringify(parameters),
  });
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "X-BLToken": token,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!response.ok) {
    throw new WarehouseSyncError(`Base zwróciło HTTP ${response.status}.`, 502);
  }
  return unwrapBaseResponse(await response.json());
}

/* --------------------------------- sync -------------------------------- */

async function logRun(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  kind: string,
  status: string,
  stats: { fetched?: number; created?: number; duplicates?: number; conflicts?: number },
  detail: string | null,
): Promise<void> {
  await pool.query(
    `insert into base_sync_runs
       (organization_id, kind, status, fetched, created_count, duplicates, conflicts, detail, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      organizationId,
      kind,
      status,
      stats.fetched ?? 0,
      stats.created ?? 0,
      stats.duplicates ?? 0,
      stats.conflicts ?? 0,
      detail,
      actorUserId,
    ],
  );
  await pool.query(
    `update base_connections
        set last_sync_at = now(),
            status = case when $2 = 'error' then 'error' else status end,
            last_error = case when $2 = 'error' then $3 else last_error end
      where organization_id = $1`,
    [organizationId, status, detail],
  );
}

async function orgSeller(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select legal_name, nip, address_line1, address_line2
       from organizations where id = $1`,
    [organizationId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new WarehouseSyncError("Nie znaleziono organizacji.", 404);
  return row;
}

async function invoiceFromBaseOrder(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  order: BaseOrder,
): Promise<string> {
  const org = await orgSeller(pool, organizationId);
  const lineInputs: InvoiceLineInput[] = order.lines.map((line) => {
    const grossTotal = Math.round((line.quantityMilli * line.unitGrossMinor) / 1000);
    const { netMinor } = splitGrossByBps(grossTotal, vatRateBps(line.vatRate as never));
    return {
      name: line.name,
      unit: "szt.",
      quantityMilli: line.quantityMilli,
      unitNetMinor:
        line.quantityMilli > 0 ? Math.round((netMinor * 1000) / line.quantityMilli) : netMinor,
      vatRate: line.vatRate as InvoiceLineInput["vatRate"],
    };
  });
  const totals = computeInvoice(lineInputs);
  const today = new Date().toISOString().slice(0, 10);
  const issueDate = order.date ?? today;
  const row = await createInvoice(pool, {
    organizationId,
    actorUserId,
    invoice: {
      sellerName: org.legal_name as string,
      sellerNip: (org.nip as string | null) ?? "",
      sellerAddressLine1: (org.address_line1 as string | null) ?? "",
      sellerAddressLine2: (org.address_line2 as string | null) ?? null,
      buyerName: order.buyerName,
      buyerNip: order.buyerNip,
      buyerAddressLine1: null,
      buyerAddressLine2: null,
      issueDate,
      saleDate: issueDate,
      paymentDueDate: issueDate,
      currency: order.currency as "PLN" | "EUR" | "USD",
      exemptionBasis: null,
      lines: lineInputs,
    },
    totals,
  });
  return row.id;
}

export interface SyncSummary {
  readonly fetched: number;
  readonly created: number;
  readonly duplicates: number;
  readonly conflicts: number;
}

export async function syncBaseOrders(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
): Promise<SyncSummary> {
  try {
    const payload = await callBaseApi(pool, organizationId, "getOrders", {
      date_from: Math.floor(Date.now() / 1000) - 90 * 24 * 3600,
      get_unconfirmed_orders: false,
    });
    const orders = parseBaseOrders(payload);
    let created = 0;
    let duplicates = 0;
    for (const order of orders) {
      if (order.lines.length === 0) continue;
      const hash = createHash("sha256").update(JSON.stringify(order)).digest("hex");
      const existing = await pool.query(
        `select id from base_external_records
          where organization_id = $1 and external_type = 'order' and external_id = $2`,
        [organizationId, order.externalId],
      );
      if (existing.rows.length > 0) {
        duplicates += 1;
        continue;
      }
      const invoiceId = await invoiceFromBaseOrder(pool, organizationId, actorUserId, order);
      await pool.query(
        `insert into base_external_records
           (organization_id, external_type, external_id, saldo_invoice_id, payload_hash)
         values ($1, 'order', $2, $3, $4)
         on conflict (organization_id, external_type, external_id) do nothing`,
        [organizationId, order.externalId, invoiceId, hash],
      );
      created += 1;
    }
    const summary = { fetched: orders.length, created, duplicates, conflicts: 0 };
    await logRun(pool, organizationId, actorUserId, "orders", "ok", summary, null);
    return summary;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Błąd synchronizacji Base.";
    await logRun(pool, organizationId, actorUserId, "orders", "error", {}, message).catch(() => undefined);
    throw error instanceof WarehouseSyncError || error instanceof BasePayloadError
      ? new WarehouseSyncError(message, error instanceof WarehouseSyncError ? error.status : 502)
      : error;
  }
}

export async function syncBaseInvoices(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
): Promise<SyncSummary> {
  const payload = await callBaseApi(pool, organizationId, "getInvoices", {
    date_from: Math.floor(Date.now() / 1000) - 90 * 24 * 3600,
  });
  const invoices = parseBaseInvoices(payload);
  let created = 0;
  let duplicates = 0;
  for (const invoice of invoices) {
    const hash = createHash("sha256").update(JSON.stringify(invoice)).digest("hex");
    // A Base invoice for an already-synced order is a duplicate of the
    // order document — never a second SALDO invoice.
    const seen = await pool.query(
      `select id from base_external_records
        where organization_id = $1 and external_id = $2
          and (external_type = 'invoice' or ($3::text is not null and external_type = 'order' and external_id = $3))`,
      [organizationId, invoice.externalId, invoice.orderExternalId],
    );
    if (seen.rows.length > 0) {
      duplicates += 1;
      continue;
    }
    await pool.query(
      `insert into base_external_records
         (organization_id, external_type, external_id, saldo_invoice_id, payload_hash)
       values ($1, 'invoice', $2, null, $3)
       on conflict (organization_id, external_type, external_id) do nothing`,
      [organizationId, invoice.externalId, hash],
    );
    created += 1;
  }
  const summary = { fetched: invoices.length, created, duplicates, conflicts: 0 };
  await logRun(pool, organizationId, actorUserId, "invoices", "ok", summary, null);
  return summary;
}

async function saldoStockBySku(
  pool: Pool,
  organizationId: string,
): Promise<{ sku: string; quantityMilli: number; productId: string; warehouseId: string }[]> {
  const stock = await listStock(pool, organizationId);
  return stock.map((row) => ({
    sku: row.sku,
    quantityMilli: row.quantityMilli,
    productId: row.productId,
    warehouseId: row.warehouseId,
  }));
}

export async function syncBaseStock(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
): Promise<SyncSummary> {
  const connection = await getBaseConnection(pool, organizationId);
  if (connection.inventoryId === null) {
    throw new WarehouseSyncError(
      "Podaj identyfikator magazynu Base (inventory_id), aby synchronizować stany.",
      409,
    );
  }
  const payload = await callBaseApi(pool, organizationId, "getInventoryProductsStock", {
    inventory_id: connection.inventoryId,
  });
  const baseStock = parseBaseStock(payload);
  const saldo = await saldoStockBySku(pool, organizationId);
  const plan = planStockSync({
    saldo,
    base: baseStock,
    source: connection.stockSource,
  });
  if (plan.pushToBase.length > 0) {
    await callBaseApi(
      pool,
      organizationId,
      "updateInventoryProductsStock",
      baseStockUpdateParameters(connection.inventoryId, plan.pushToBase),
    );
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const apply of plan.applyToSaldo) {
    const row = saldo.find((entry) => entry.sku === apply.sku);
    if (!row) continue;
    await recordMovement(pool, {
      organizationId,
      actorUserId,
      movementType: "COUNT",
      warehouseId: row.warehouseId,
      productId: row.productId,
      occurredOn: today,
      quantityMilli: apply.quantityMilli,
      note: "Synchronizacja stanów z Base (źródło prawdy: Base).",
    });
  }
  for (const conflict of plan.conflicts) {
    await pool.query(
      `insert into base_stock_conflicts
         (organization_id, sku, saldo_quantity_milli, base_quantity_milli)
       values ($1, $2, $3, $4)`,
      [organizationId, conflict.sku, conflict.saldoQuantityMilli, conflict.baseQuantityMilli],
    );
  }
  const summary = {
    fetched: baseStock.length,
    created: plan.pushToBase.length + plan.applyToSaldo.length,
    duplicates: 0,
    conflicts: plan.conflicts.length,
  };
  await logRun(pool, organizationId, actorUserId, "stock", "ok", summary, null);
  return summary;
}

export async function listStockConflicts(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, sku, saldo_quantity_milli, base_quantity_milli, status, resolution, created_at
       from base_stock_conflicts
      where organization_id = $1
      order by (status = 'open') desc, created_at desc
      limit 100`,
    [organizationId],
  );
  return rows.map((row: Record<string, unknown>) => ({
    id: row.id as string,
    sku: row.sku as string,
    saldoQuantityMilli: Number(row.saldo_quantity_milli),
    baseQuantityMilli: Number(row.base_quantity_milli),
    status: row.status as string,
    resolution: (row.resolution as string | null) ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  }));
}

export async function resolveStockConflict(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  conflictId: string,
  resolution: "saldo" | "base",
): Promise<void> {
  const { rows } = await pool.query(
    `select sku, saldo_quantity_milli, base_quantity_milli, status
       from base_stock_conflicts where organization_id = $1 and id = $2`,
    [organizationId, conflictId],
  );
  const conflict = rows[0] as Record<string, unknown> | undefined;
  if (!conflict) throw new WarehouseSyncError("Nie znaleziono konfliktu stanów.", 404);
  if (conflict.status !== "open") {
    throw new WarehouseSyncError("Konflikt został już rozstrzygnięty.", 409);
  }
  if (resolution === "base") {
    const saldo = await saldoStockBySku(pool, organizationId);
    const row = saldo.find((entry) => entry.sku === conflict.sku);
    if (!row) throw new WarehouseSyncError("Produkt konfliktu nie istnieje już w SALDO.", 409);
    await recordMovement(pool, {
      organizationId,
      actorUserId,
      movementType: "COUNT",
      warehouseId: row.warehouseId,
      productId: row.productId,
      occurredOn: new Date().toISOString().slice(0, 10),
      quantityMilli: Number(conflict.base_quantity_milli),
      note: "Rozstrzygnięcie konfliktu stanów Base na korzyść Base.",
    });
  } else {
    const connection = await getBaseConnection(pool, organizationId);
    if (connection.inventoryId === null) {
      throw new WarehouseSyncError("Brak inventory_id Base — nie można wypchnąć stanu.", 409);
    }
    const payload = await callBaseApi(pool, organizationId, "getInventoryProductsStock", {
      inventory_id: connection.inventoryId,
    });
    const entry = parseBaseStock(payload).find((item) => item.sku === conflict.sku);
    if (!entry) throw new WarehouseSyncError("Produktu konfliktu nie ma w magazynie Base.", 409);
    await callBaseApi(pool, organizationId, "updateInventoryProductsStock",
      baseStockUpdateParameters(connection.inventoryId, [
        { productId: entry.productId, quantityMilli: Number(conflict.saldo_quantity_milli) },
      ]),
    );
  }
  await pool.query(
    `update base_stock_conflicts
        set status = 'resolved', resolution = $3, resolved_at = now(), resolved_by = $4
      where organization_id = $1 and id = $2`,
    [organizationId, conflictId, resolution, actorUserId],
  );
  await audit(pool, {
    organizationId,
    actor: actorUserId,
    action: "warehouse.base_conflict_resolved",
    subject: conflictId,
    occurredAt: new Date().toISOString(),
    details: { sku: conflict.sku as string, resolution },
  });
}

/* ------------------------------- import -------------------------------- */

export interface ImportBatchView {
  readonly id: string;
  readonly preset: string;
  readonly fileName: string;
  readonly status: string;
  readonly totalRows: number;
  readonly validRows: number;
  readonly report: readonly { line: number; message: string }[];
  readonly createdAt: string;
}

function batchView(row: Record<string, unknown>): ImportBatchView {
  return {
    id: row.id as string,
    preset: row.preset as string,
    fileName: row.file_name as string,
    status: row.status as string,
    totalRows: Number(row.total_rows),
    validRows: Number(row.valid_rows),
    report: (row.report as { line: number; message: string }[]) ?? [],
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/**
 * Validate an uploaded warehouse file and store the batch as
 * 'validated' with its per-row error report. Nothing is written to
 * products or stock until applyWarehouseImport runs.
 */
export async function validateWarehouseImport(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    preset: WarehouseImportPreset;
    fileName: string;
    content: Buffer;
  },
): Promise<{ batch: ImportBatchView; preview: WarehouseImportResult }> {
  const isXlsx = input.fileName.toLowerCase().endsWith(".xlsx");
  const text = isXlsx ? xlsxToCsv(input.content) : input.content.toString("utf8");
  const preview = parseWarehouseImportCsv(text, input.preset);
  const { rows } = await pool.query(
    `insert into warehouse_import_batches
       (organization_id, preset, file_name, file_format, status, total_rows, valid_rows, report, created_by)
     values ($1, $2, $3, $4, 'validated', $5, $6, $7, $8)
     returning *`,
    [
      input.organizationId,
      input.preset,
      input.fileName,
      isXlsx ? "xlsx" : "csv",
      preview.rows.length + preview.errors.length,
      preview.rows.length,
      JSON.stringify(preview.errors),
      input.actorUserId,
    ],
  );
  // The parsed rows ride in the audit-free batch payload column via a
  // second update: keep them with the batch so apply needs no re-upload.
  await pool.query(
    `update warehouse_import_batches set report = $3
      where organization_id = $1 and id = $2`,
    [
      input.organizationId,
      (rows[0] as Record<string, unknown>).id,
      JSON.stringify({ errors: preview.errors, rows: preview.rows }),
    ],
  );
  const batch = batchView(rows[0] as Record<string, unknown>);
  return { batch: { ...batch, report: preview.errors }, preview };
}

export async function applyWarehouseImport(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  batchId: string,
): Promise<{ applied: number }> {
  const { rows } = await pool.query(
    `select * from warehouse_import_batches
      where organization_id = $1 and id = $2`,
    [organizationId, batchId],
  );
  const batch = rows[0] as Record<string, unknown> | undefined;
  if (!batch) throw new WarehouseSyncError("Nie znaleziono partii importu.", 404);
  if (batch.status !== "validated") {
    throw new WarehouseSyncError("Ta partia importu została już zastosowana albo odrzucona.", 409);
  }
  const payload = batch.report as {
    rows?: WarehouseImportResult["rows"];
    errors?: { line: number; message: string }[];
  };
  const importRows = payload.rows ?? [];
  if (importRows.length === 0) {
    throw new WarehouseSyncError("Partia nie zawiera poprawnych wierszy do zastosowania.", 422);
  }
  const stock = await listStock(pool, organizationId).catch(() => []);
  let warehouseId: string | null = stock[0]?.warehouseId ?? null;
  if (!warehouseId) {
    const warehouses = await pool.query(
      `select id from warehouses where organization_id = $1
        order by is_default desc, created_at limit 1`,
      [organizationId],
    );
    warehouseId = (warehouses.rows[0] as { id: string } | undefined)?.id ?? null;
  }
  let applied = 0;
  const today = new Date().toISOString().slice(0, 10);
  for (const row of importRows) {
    const existing = await pool.query(
      `select id from products where organization_id = $1 and sku = $2`,
      [organizationId, row.sku],
    );
    let productId = (existing.rows[0] as { id: string } | undefined)?.id;
    if (!productId) {
      const created = await createProduct(pool, {
        organizationId,
        actorUserId,
        product: {
          sku: row.sku,
          name: row.name,
          unit: row.unit,
          vatRate: row.vatRate,
          salePriceNetMinor: row.priceNetMinor ?? 0,
          gtuCode: null,
          reorderLevelMilli: 0,
        },
      });
      productId = created.id;
    }
    if (row.quantityMilli !== null && warehouseId) {
      await recordMovement(pool, {
        organizationId,
        actorUserId,
        movementType: "COUNT",
        warehouseId,
        productId,
        occurredOn: today,
        quantityMilli: row.quantityMilli,
        note: `Import pliku magazynowego (${batch.preset as string}: ${batch.file_name as string}).`,
      });
    }
    applied += 1;
  }
  await pool.query(
    `update warehouse_import_batches set status = 'applied'
      where organization_id = $1 and id = $2`,
    [organizationId, batchId],
  );
  await audit(pool, {
    organizationId,
    actor: actorUserId,
    action: "warehouse.import_applied",
    subject: batchId,
    occurredAt: new Date().toISOString(),
    details: { batch: batchId, rows: String(applied) },
  });
  return { applied };
}

export async function listImportBatches(
  pool: Pool,
  organizationId: string,
): Promise<ImportBatchView[]> {
  const { rows } = await pool.query(
    `select id, preset, file_name, file_format, status, total_rows, valid_rows, report, created_at
       from warehouse_import_batches
      where organization_id = $1
      order by created_at desc
      limit 20`,
    [organizationId],
  );
  return rows.map((row: Record<string, unknown>) => {
    const view = batchView(row);
    const report = row.report as { errors?: { line: number; message: string }[] } | unknown[];
    return {
      ...view,
      report: Array.isArray(report) ? (report as { line: number; message: string }[]) : (report.errors ?? []),
    };
  });
}

export async function listSyncRuns(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, kind, status, fetched, created_count, duplicates, conflicts, detail, created_at
       from base_sync_runs where organization_id = $1
      order by created_at desc limit 20`,
    [organizationId],
  );
  return rows.map((row: Record<string, unknown>) => ({
    id: row.id as string,
    kind: row.kind as string,
    status: row.status as string,
    fetched: Number(row.fetched),
    created: Number(row.created_count),
    duplicates: Number(row.duplicates),
    conflicts: Number(row.conflicts),
    detail: (row.detail as string | null) ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  }));
}
