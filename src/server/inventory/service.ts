/**
 * SALDO inventory (magazyn) service — products, warehouses, stock
 * movements (PZ/WZ/RW/PW/MM/COUNT), FIFO / weighted-average valuation,
 * sales orders for advance invoices.
 *
 * Booking never happens here: every valued movement produces a posting
 * PROPOSAL with the generated warehouse document (Evidence ID) as
 * evidence; a human or a Stage IV post-proposal mandate books it.
 * Stock balances and FIFO layers update transactionally with the
 * movement under a per-organization advisory lock.
 */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  averageIssue,
  averageUnitCostMinor,
  fifoConsume,
  isLowStock,
  parseProductsCsv,
  quantityValueMinor,
  validateProductInput,
  type CostLayer,
  type MovementType,
  type ValuationMethod,
} from "@/domain/inventory";
import {
  computeInvoice,
  type InvoiceLineInput,
  type VatRate,
} from "@/domain/invoices";
import { stockMovementProposal, type ProposalDraft } from "@/domain/posting";
import { appendAudit } from "@/server/audit";
import { seedAccounts } from "@/server/accounting/service";
import { storeDocumentBytes } from "@/server/documents/ingest";

type Queryable = Pool | PoolClient;

export class InventoryError extends Error {
  readonly status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

function dateText(value: unknown): string | null {
  if (!value) return null;
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ------------------------------- settings ------------------------------ */

export interface InventorySettings {
  readonly valuationMethod: ValuationMethod;
  readonly allowNegativeStock: boolean;
  readonly autoIssueOnInvoice: boolean;
}

const DEFAULT_SETTINGS: InventorySettings = {
  valuationMethod: "fifo",
  allowNegativeStock: false,
  autoIssueOnInvoice: false,
};

export async function getInventorySettings(
  db: Queryable,
  organizationId: string,
): Promise<InventorySettings> {
  const { rows } = await db.query(
    `select valuation_method, allow_negative_stock, auto_issue_on_invoice
       from inventory_settings where organization_id = $1`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return DEFAULT_SETTINGS;
  return {
    valuationMethod: row.valuation_method as ValuationMethod,
    allowNegativeStock: Boolean(row.allow_negative_stock),
    autoIssueOnInvoice: Boolean(row.auto_issue_on_invoice),
  };
}

export async function updateInventorySettings(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    valuationMethod: string;
    allowNegativeStock: boolean;
    autoIssueOnInvoice: boolean;
  },
): Promise<InventorySettings> {
  if (!["fifo", "average"].includes(input.valuationMethod)) {
    throw new InventoryError("Metoda wyceny musi być FIFO albo średnia ważona.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into inventory_settings
         (organization_id, valuation_method, allow_negative_stock,
          auto_issue_on_invoice, updated_by)
       values ($1,$2,$3,$4,$5)
       on conflict (organization_id) do update set
         valuation_method = excluded.valuation_method,
         allow_negative_stock = excluded.allow_negative_stock,
         auto_issue_on_invoice = excluded.auto_issue_on_invoice,
         updated_by = excluded.updated_by, updated_at = now()`,
      [
        input.organizationId,
        input.valuationMethod,
        input.allowNegativeStock,
        input.autoIssueOnInvoice,
        input.actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "inventory.settings_updated",
      subject: input.organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        valuationMethod: input.valuationMethod,
        allowNegativeStock: String(input.allowNegativeStock),
        autoIssueOnInvoice: String(input.autoIssueOnInvoice),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return getInventorySettings(pool, input.organizationId);
}

/* ------------------------------- products ------------------------------ */

export interface ProductView {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly unit: string;
  readonly vatRate: string;
  readonly salePriceNetMinor: number;
  readonly gtuCode: string | null;
  readonly reorderLevelMilli: number;
  readonly active: boolean;
  readonly stockQuantityMilli: number;
  readonly stockValueMinor: number;
  readonly lowStock: boolean;
}

function productView(row: Record<string, unknown>): ProductView {
  const quantity = Number(row.stock_quantity_milli ?? 0);
  const reorder = Number(row.reorder_level_milli ?? 0);
  return {
    id: row.id as string,
    sku: row.sku as string,
    name: row.name as string,
    unit: row.unit as string,
    vatRate: row.vat_rate as string,
    salePriceNetMinor: Number(row.sale_price_net_minor),
    gtuCode: (row.gtu_code as string | null) ?? null,
    reorderLevelMilli: reorder,
    active: Boolean(row.active),
    stockQuantityMilli: quantity,
    stockValueMinor: Number(row.stock_value_minor ?? 0),
    lowStock: Boolean(row.active) && isLowStock(quantity, reorder),
  };
}

const PRODUCT_SELECT = `
  select p.*,
         coalesce(sum(b.quantity_milli), 0) as stock_quantity_milli,
         coalesce(sum(b.value_minor), 0) as stock_value_minor
    from products p
    left join stock_balances b
      on b.organization_id = p.organization_id and b.product_id = p.id`;

export async function listProducts(
  pool: Pool,
  organizationId: string,
): Promise<ProductView[]> {
  const { rows } = await pool.query(
    `${PRODUCT_SELECT}
      where p.organization_id = $1
      group by p.id order by p.active desc, p.name`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(productView);
}

export async function createProduct(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; product: unknown },
): Promise<ProductView> {
  const raw = (input.product ?? {}) as Record<string, unknown>;
  const validated = validateProductInput(raw);
  if (!validated.ok) {
    throw new InventoryError(Object.values(validated.errors).join(" "));
  }
  const value = validated.value;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into products
         (organization_id, sku, name, unit, vat_rate, sale_price_net_minor,
          gtu_code, reorder_level_milli, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (organization_id, sku) do nothing
       returning id`,
      [
        input.organizationId, value.sku, value.name, value.unit, value.vatRate,
        value.salePriceNetMinor, value.gtuCode, value.reorderLevelMilli,
        input.actorUserId,
      ],
    );
    if (!rows[0]) {
      throw new InventoryError(
        `Produkt o SKU „${value.sku}” już istnieje w tej organizacji.`,
        409,
      );
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "inventory.product_created",
      subject: rows[0].id as string,
      occurredAt: new Date().toISOString(),
      details: { sku: value.sku, name: value.name },
    });
    await client.query("commit");
    const products = await listProducts(pool, input.organizationId);
    return products.find((p) => p.id === (rows[0].id as string)) as ProductView;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateProduct(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    productId: string;
    product: unknown;
    active?: boolean;
  },
): Promise<ProductView> {
  const raw = (input.product ?? {}) as Record<string, unknown>;
  const validated = validateProductInput(raw);
  if (!validated.ok) {
    throw new InventoryError(Object.values(validated.errors).join(" "));
  }
  const value = validated.value;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update products set sku = $3, name = $4, unit = $5, vat_rate = $6,
              sale_price_net_minor = $7, gtu_code = $8,
              reorder_level_milli = $9,
              active = coalesce($10, active), updated_at = now()
        where organization_id = $1 and id = $2
        returning id`,
      [
        input.organizationId, input.productId, value.sku, value.name,
        value.unit, value.vatRate, value.salePriceNetMinor, value.gtuCode,
        value.reorderLevelMilli,
        input.active === undefined ? null : input.active,
      ],
    );
    if (!rows[0]) throw new InventoryError("Nie znaleziono produktu.", 404);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "inventory.product_updated",
      subject: input.productId,
      occurredAt: new Date().toISOString(),
      details: { sku: value.sku },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (
      error instanceof Error &&
      (error as { code?: string }).code === "23505"
    ) {
      throw new InventoryError(
        `Produkt o SKU „${value.sku}” już istnieje w tej organizacji.`,
        409,
      );
    }
    throw error;
  } finally {
    client.release();
  }
  const products = await listProducts(pool, input.organizationId);
  return products.find((p) => p.id === input.productId) as ProductView;
}

export async function importProductsCsv(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; csv: string },
): Promise<{
  created: number;
  updated: number;
  errors: { line: number; message: string }[];
}> {
  const parsed = parseProductsCsv(input.csv);
  let created = 0;
  let updated = 0;
  const errors = [...parsed.errors];
  for (const row of parsed.rows) {
    try {
      const { rows } = await pool.query(
        `insert into products
           (organization_id, sku, name, unit, vat_rate, sale_price_net_minor,
            gtu_code, reorder_level_milli, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         on conflict (organization_id, sku) do update set
           name = excluded.name, unit = excluded.unit,
           vat_rate = excluded.vat_rate,
           sale_price_net_minor = excluded.sale_price_net_minor,
           gtu_code = excluded.gtu_code,
           reorder_level_milli = excluded.reorder_level_milli,
           active = true, updated_at = now()
         returning (xmax = 0) as inserted`,
        [
          input.organizationId, row.sku, row.name, row.unit, row.vatRate,
          row.salePriceNetMinor, row.gtuCode, row.reorderLevelMilli,
          input.actorUserId,
        ],
      );
      if ((rows[0] as { inserted: boolean }).inserted) created += 1;
      else updated += 1;
    } catch (error) {
      errors.push({
        line: row.line,
        message: error instanceof Error ? error.message : "Błąd importu wiersza.",
      });
    }
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "inventory.products_imported",
      subject: input.organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        created: String(created),
        updated: String(updated),
        errors: String(errors.length),
      },
    });
    await client.query("commit");
  } finally {
    client.release();
  }
  return { created, updated, errors };
}

/* ------------------------------ warehouses ----------------------------- */

export interface WarehouseView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly stockValueMinor: number;
  readonly productCount: number;
}

export async function listWarehouses(
  pool: Pool,
  organizationId: string,
): Promise<WarehouseView[]> {
  const { rows } = await pool.query(
    `select w.*,
            coalesce(sum(b.value_minor), 0) as stock_value_minor,
            count(b.product_id) filter (where b.quantity_milli <> 0)::int
              as product_count
       from warehouses w
       left join stock_balances b
         on b.organization_id = w.organization_id and b.warehouse_id = w.id
      where w.organization_id = $1
      group by w.id order by w.is_default desc, w.code`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    isDefault: Boolean(row.is_default),
    stockValueMinor: Number(row.stock_value_minor ?? 0),
    productCount: Number(row.product_count ?? 0),
  }));
}

export async function createWarehouse(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    code: string;
    name: string;
    isDefault?: boolean;
  },
): Promise<WarehouseView> {
  const code = input.code.trim().slice(0, 32);
  const name = input.name.trim().slice(0, 128);
  if (!code || name.length < 2) {
    throw new InventoryError("Podaj kod i nazwę magazynu.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const existing = await client.query(
      `select count(*)::int as count from warehouses where organization_id = $1`,
      [input.organizationId],
    );
    const isDefault =
      Boolean(input.isDefault) || Number(existing.rows[0].count) === 0;
    if (isDefault) {
      await client.query(
        `update warehouses set is_default = false where organization_id = $1`,
        [input.organizationId],
      );
    }
    const { rows } = await client.query(
      `insert into warehouses (organization_id, code, name, is_default, created_by)
       values ($1,$2,$3,$4,$5)
       on conflict (organization_id, code) do nothing
       returning id`,
      [input.organizationId, code, name, isDefault, input.actorUserId],
    );
    if (!rows[0]) {
      throw new InventoryError(`Magazyn o kodzie „${code}” już istnieje.`, 409);
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "inventory.warehouse_created",
      subject: rows[0].id as string,
      occurredAt: new Date().toISOString(),
      details: { code, name },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const warehouses = await listWarehouses(pool, input.organizationId);
  return warehouses.find((w) => w.code === code) as WarehouseView;
}

async function resolveWarehouse(
  db: Queryable,
  organizationId: string,
  warehouseId: string | null | undefined,
): Promise<{ id: string; name: string; code: string }> {
  const { rows } = warehouseId
    ? await db.query(
        `select id, name, code from warehouses
          where organization_id = $1 and id = $2`,
        [organizationId, warehouseId],
      )
    : await db.query(
        `select id, name, code from warehouses
          where organization_id = $1
          order by is_default desc, created_at limit 1`,
        [organizationId],
      );
  const row = rows[0] as { id: string; name: string; code: string } | undefined;
  if (!row) {
    throw new InventoryError(
      warehouseId
        ? "Nie znaleziono magazynu."
        : "Brak magazynu — utwórz najpierw magazyn (np. główny).",
      warehouseId ? 404 : 422,
    );
  }
  return row;
}

/* ---------------------------- stock & movements ------------------------ */

export interface StockView {
  readonly warehouseId: string;
  readonly warehouseName: string;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantityMilli: number;
  readonly valueMinor: number;
  readonly averageUnitCostMinor: number | null;
  readonly reorderLevelMilli: number;
  readonly lowStock: boolean;
}

export async function listStock(
  pool: Pool,
  organizationId: string,
): Promise<StockView[]> {
  const { rows } = await pool.query(
    `select b.warehouse_id, w.name as warehouse_name, b.product_id,
            p.sku, p.name as product_name, p.unit, p.reorder_level_milli,
            b.quantity_milli, b.value_minor
       from stock_balances b
       join warehouses w on w.id = b.warehouse_id
       join products p on p.id = b.product_id
      where b.organization_id = $1
      order by w.name, p.name`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => {
    const quantityMilli = Number(row.quantity_milli);
    const valueMinor = Number(row.value_minor);
    const reorderLevelMilli = Number(row.reorder_level_milli);
    return {
      warehouseId: row.warehouse_id as string,
      warehouseName: row.warehouse_name as string,
      productId: row.product_id as string,
      sku: row.sku as string,
      productName: row.product_name as string,
      unit: row.unit as string,
      quantityMilli,
      valueMinor,
      averageUnitCostMinor: averageUnitCostMinor({ quantityMilli, valueMinor }),
      reorderLevelMilli,
      lowStock: isLowStock(quantityMilli, reorderLevelMilli),
    };
  });
}

export interface MovementView {
  readonly id: string;
  readonly movementType: MovementType;
  readonly documentNumber: string;
  readonly occurredOn: string;
  readonly warehouseId: string;
  readonly warehouseName: string;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantityMilli: number;
  readonly unitCostMinor: number;
  readonly valueMinor: number;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly note: string | null;
  readonly proposalId: string | null;
  readonly createdAt: string;
}

export async function listMovements(
  pool: Pool,
  organizationId: string,
  limit = 200,
): Promise<MovementView[]> {
  const { rows } = await pool.query(
    `select m.*, w.name as warehouse_name, p.sku, p.name as product_name,
            p.unit
       from stock_movements m
       join warehouses w on w.id = m.warehouse_id
       join products p on p.id = m.product_id
      where m.organization_id = $1
      order by m.occurred_on desc, m.created_at desc limit $2`,
    [organizationId, limit],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    movementType: row.movement_type as MovementType,
    documentNumber: row.document_number as string,
    occurredOn: dateText(row.occurred_on) as string,
    warehouseId: row.warehouse_id as string,
    warehouseName: row.warehouse_name as string,
    productId: row.product_id as string,
    sku: row.sku as string,
    productName: row.product_name as string,
    unit: row.unit as string,
    quantityMilli: Number(row.quantity_milli),
    unitCostMinor: Number(row.unit_cost_minor),
    valueMinor: Number(row.value_minor),
    sourceType: (row.source_type as string | null) ?? null,
    sourceId: (row.source_id as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    proposalId: (row.proposal_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
}

async function insertProposalDraft(
  db: Queryable,
  organizationId: string,
  draft: ProposalDraft,
): Promise<string | null> {
  const debit = draft.lines.reduce((s, l) => s + l.debitMinor, 0);
  const credit = draft.lines.reduce((s, l) => s + l.creditMinor, 0);
  if (debit !== credit || debit <= 0 || draft.evidence.length === 0) return null;
  const { rows } = await db.query(
    `insert into posting_proposals
       (organization_id, source_type, source_id, source_key, period,
        entry_date, description, lines, justification, evidence, confidence,
        counterparty_key, counterparty_label, cost_account_code)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     on conflict (organization_id, source_key)
       where status in ('proposed', 'approved', 'posted') do nothing
     returning id`,
    [
      organizationId, draft.sourceType, draft.sourceId, draft.sourceKey,
      draft.period, draft.entryDate, draft.description,
      JSON.stringify(draft.lines), draft.justification,
      JSON.stringify(draft.evidence), draft.confidence,
      draft.counterpartyKey, draft.counterpartyLabel, draft.costAccountCode,
    ],
  );
  if (rows[0]) return rows[0].id as string;
  const existing = await db.query(
    `select id from posting_proposals
      where organization_id = $1 and source_key = $2
        and status in ('proposed', 'approved', 'posted')`,
    [organizationId, draft.sourceKey],
  );
  return (existing.rows[0]?.id as string | undefined) ?? null;
}

interface MovementCoreInput {
  organizationId: string;
  actorUserId: string;
  movementType: MovementType;
  warehouseId?: string | null;
  productId: string;
  occurredOn: string;
  /** Signed quantity for COUNT target handling is separate; here signed. */
  quantityMilli: number;
  /** Receipt unit cost (PZ/PW/count surplus); issues ignore it. */
  unitCostMinor?: number | null;
  sourceType?: string | null;
  sourceId?: string | null;
  sourceDocumentId?: string | null;
  transferGroupId?: string | null;
  note?: string | null;
  /** Exact value override for MM receipt (value moved, not recomputed). */
  valueOverrideMinor?: number | null;
  documentNumberOverride?: string | null;
}

interface MovementResult {
  movementId: string;
  documentNumber: string;
  valueMinor: number;
  unitCostMinor: number;
  quantityMilli: number;
  balanceQuantityMilli: number;
  balanceValueMinor: number;
  productName: string;
  warehouseName: string;
  valuationMethod: ValuationMethod;
}

/**
 * One movement inside the caller's transaction (advisory lock already
 * held). Valuation: receipts at given unit cost; issues FIFO layers or
 * weighted average per organization settings; negative stock blocked
 * unless settings allow it (shortage valued at last known cost).
 */
async function applyMovement(
  client: PoolClient,
  input: MovementCoreInput,
): Promise<MovementResult> {
  const settings = await getInventorySettings(client, input.organizationId);
  const warehouse = await resolveWarehouse(
    client, input.organizationId, input.warehouseId,
  );
  const { rows: productRows } = await client.query(
    `select id, name, sku, unit, sale_price_net_minor from products
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.productId],
  );
  const product = productRows[0] as Record<string, unknown> | undefined;
  if (!product) throw new InventoryError("Nie znaleziono produktu.", 404);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.occurredOn)) {
    throw new InventoryError("Podaj datę dokumentu magazynowego (RRRR-MM-DD).");
  }
  if (!Number.isSafeInteger(input.quantityMilli) || input.quantityMilli === 0) {
    throw new InventoryError("Ilość ruchu magazynowego nie może być zerowa.");
  }

  await client.query(
    `insert into stock_balances (organization_id, warehouse_id, product_id)
     values ($1,$2,$3) on conflict do nothing`,
    [input.organizationId, warehouse.id, input.productId],
  );
  const { rows: balanceRows } = await client.query(
    `select quantity_milli, value_minor from stock_balances
      where organization_id = $1 and warehouse_id = $2 and product_id = $3
      for update`,
    [input.organizationId, warehouse.id, input.productId],
  );
  const balance = {
    quantityMilli: Number(balanceRows[0].quantity_milli),
    valueMinor: Number(balanceRows[0].value_minor),
  };

  const isReceipt = input.quantityMilli > 0;
  let valueMinor: number;
  let unitCostMinor: number;

  if (input.valueOverrideMinor !== null && input.valueOverrideMinor !== undefined) {
    valueMinor = input.valueOverrideMinor;
    unitCostMinor =
      input.quantityMilli !== 0
        ? Math.round((Math.abs(valueMinor) * 1000) / Math.abs(input.quantityMilli))
        : 0;
  } else if (isReceipt) {
    unitCostMinor = input.unitCostMinor ?? 0;
    if (!Number.isSafeInteger(unitCostMinor) || unitCostMinor < 0) {
      throw new InventoryError("Koszt jednostkowy przyjęcia nie może być ujemny.");
    }
    valueMinor = quantityValueMinor(input.quantityMilli, unitCostMinor);
  } else {
    const issueQuantity = -input.quantityMilli;
    if (
      !settings.allowNegativeStock &&
      issueQuantity > balance.quantityMilli
    ) {
      throw new InventoryError(
        `Brak stanu: produkt „${product.name as string}” w magazynie ${warehouse.name} ma ${(balance.quantityMilli / 1000).toString()} jedn., a wydanie wymaga ${(issueQuantity / 1000).toString()}. Blokada stanu ujemnego jest włączona w ustawieniach magazynu.`,
        409,
      );
    }
    if (settings.valuationMethod === "fifo") {
      const { rows: layerRows } = await client.query(
        `select id, received_on::text as received_on,
                quantity_remaining_milli, unit_cost_minor
           from stock_layers
          where organization_id = $1 and warehouse_id = $2 and product_id = $3
            and quantity_remaining_milli > 0
          order by received_on, created_at
          for update`,
        [input.organizationId, warehouse.id, input.productId],
      );
      const layers: CostLayer[] = (layerRows as Record<string, unknown>[]).map(
        (row) => ({
          id: row.id as string,
          receivedOn: row.received_on as string,
          quantityRemainingMilli: Number(row.quantity_remaining_milli),
          unitCostMinor: Number(row.unit_cost_minor),
        }),
      );
      const consumption = fifoConsume(layers, issueQuantity);
      let issuedValue = consumption.valueMinor;
      if (consumption.shortageMilli > 0) {
        // Negative stock allowed: shortage at last layer cost, else the
        // average balance cost, else sale price is NOT a cost — use 0
        // and let the value stay explicit in the movement note.
        const lastCost =
          layers[layers.length - 1]?.unitCostMinor ??
          averageUnitCostMinor(balance) ??
          0;
        issuedValue += quantityValueMinor(consumption.shortageMilli, lastCost);
      }
      for (const layer of consumption.remaining) {
        const original = layers.find((l) => l.id === layer.id);
        if (original && original.quantityRemainingMilli !== layer.quantityRemainingMilli) {
          await client.query(
            `update stock_layers set quantity_remaining_milli = $2 where id = $1`,
            [layer.id, layer.quantityRemainingMilli],
          );
        }
      }
      valueMinor = -issuedValue;
      unitCostMinor =
        issueQuantity > 0
          ? Math.round((issuedValue * 1000) / issueQuantity)
          : 0;
    } else {
      const fallback =
        averageUnitCostMinor(balance) ?? input.unitCostMinor ?? 0;
      const issue = averageIssue(balance, issueQuantity, fallback);
      valueMinor = -issue.valueMinor;
      unitCostMinor =
        issueQuantity > 0
          ? Math.round((issue.valueMinor * 1000) / issueQuantity)
          : 0;
    }
  }

  // Document numbering per type and year, serialized by the org lock.
  let documentNumber = input.documentNumberOverride ?? null;
  if (!documentNumber) {
    const year = input.occurredOn.slice(0, 4);
    const { rows: countRows } = await client.query(
      `select count(*)::int as count from stock_movements
        where organization_id = $1 and movement_type = $2
          and document_number like $3`,
      [input.organizationId, input.movementType, `${input.movementType}/${year}/%`],
    );
    documentNumber = `${input.movementType}/${year}/${Number(countRows[0].count) + 1}`;
  }

  const { rows: movementRows } = await client.query(
    `insert into stock_movements
       (organization_id, warehouse_id, product_id, movement_type,
        document_number, occurred_on, quantity_milli, unit_cost_minor,
        value_minor, source_type, source_id, source_document_id,
        transfer_group_id, note, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     returning id`,
    [
      input.organizationId, warehouse.id, input.productId, input.movementType,
      documentNumber, input.occurredOn, input.quantityMilli, unitCostMinor,
      valueMinor, input.sourceType ?? "manual", input.sourceId ?? null,
      input.sourceDocumentId ?? null, input.transferGroupId ?? null,
      input.note ?? null, input.actorUserId,
    ],
  );
  const movementId = movementRows[0].id as string;

  if (isReceipt && settings.valuationMethod === "fifo") {
    await client.query(
      `insert into stock_layers
         (organization_id, warehouse_id, product_id, movement_id, received_on,
          quantity_remaining_milli, unit_cost_minor)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [
        input.organizationId, warehouse.id, input.productId, movementId,
        input.occurredOn, input.quantityMilli, unitCostMinor,
      ],
    );
  }

  const newQuantity = balance.quantityMilli + input.quantityMilli;
  const newValue =
    newQuantity === 0 ? 0 : balance.valueMinor + valueMinor;
  await client.query(
    `update stock_balances set quantity_milli = $4, value_minor = $5,
            updated_at = now()
      where organization_id = $1 and warehouse_id = $2 and product_id = $3`,
    [input.organizationId, warehouse.id, input.productId, newQuantity, newValue],
  );

  await appendAudit(client, {
    organizationId: input.organizationId,
    actor: input.actorUserId,
    action: `inventory.movement.${input.movementType.toLowerCase()}`,
    subject: movementId,
    occurredAt: new Date().toISOString(),
    details: {
      documentNumber,
      productId: input.productId,
      quantityMilli: String(input.quantityMilli),
      valueMinor: String(valueMinor),
      valuationMethod: settings.valuationMethod,
    },
  });

  return {
    movementId,
    documentNumber,
    valueMinor,
    unitCostMinor,
    quantityMilli: input.quantityMilli,
    balanceQuantityMilli: newQuantity,
    balanceValueMinor: newValue,
    productName: product.name as string,
    warehouseName: warehouse.name,
    valuationMethod: settings.valuationMethod,
  };
}

/** Generated warehouse document (Evidence ID) + posting proposal. */
async function documentAndProposal(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    movementType: MovementType;
    occurredOn: string;
    result: MovementResult;
    sourceDocumentId?: string | null;
    sourceEvidenceId?: string | null;
  },
): Promise<{ documentId: string; evidenceId: string; proposalId: string | null }> {
  const { result } = input;
  const fields: [string, string][] = [
    ["NumerDokumentu", result.documentNumber],
    ["TypDokumentu", input.movementType],
    ["Data", input.occurredOn],
    ["Produkt", result.productName],
    ["Magazyn", result.warehouseName],
    ["IloscMilli", String(result.quantityMilli)],
    ["KosztJednostkowyGrosze", String(result.unitCostMinor)],
    ["WartoscGrosze", String(result.valueMinor)],
    ["MetodaWyceny", result.valuationMethod],
    ["StanPoOperacjiMilli", String(result.balanceQuantityMilli)],
    ["WartoscStanuGrosze", String(result.balanceValueMinor)],
  ];
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<DokumentMagazynowy>\n` +
    fields.map(([k, v]) => `  <${k}>${xmlEscape(v)}</${k}>`).join("\n") +
    `\n</DokumentMagazynowy>\n`;
  const stored = await storeDocumentBytes(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    kind: "warehouse-document",
    source: "generated",
    filename: `${result.documentNumber.replaceAll("/", "-")}.xml`,
    bytes: new TextEncoder().encode(xml),
    auditAction: "inventory.document_generated",
    auditDetails: { movementId: result.movementId, documentNumber: result.documentNumber },
  });
  await seedAccounts(pool, input.organizationId).catch(() => undefined);
  const draft = stockMovementProposal({
    movementId: result.movementId,
    documentNumber: result.documentNumber,
    movementType: input.movementType,
    productName: result.productName,
    warehouseName: result.warehouseName,
    occurredOn: input.occurredOn,
    valueMinor: result.valueMinor,
    valuationMethod: result.valuationMethod,
    evidenceDocumentId: stored.id,
    evidenceId: stored.evidenceId,
  });
  const proposalId = draft
    ? await insertProposalDraft(pool, input.organizationId, draft)
    : null;
  if (proposalId) {
    await pool.query(
      `update stock_movements set proposal_id = $3
        where organization_id = $1 and id = $2`,
      [input.organizationId, result.movementId, proposalId],
    );
  }
  return { documentId: stored.id, evidenceId: stored.evidenceId, proposalId };
}

export interface RecordMovementInput {
  organizationId: string;
  actorUserId: string;
  movementType: MovementType;
  warehouseId?: string | null;
  productId: string;
  occurredOn: string;
  /** Positive quantity; direction comes from the movement type. For
   * COUNT this is the counted target quantity. */
  quantityMilli: number;
  unitCostMinor?: number | null;
  note?: string | null;
}

export async function recordMovement(
  pool: Pool,
  input: RecordMovementInput,
): Promise<{
  movementId: string;
  documentNumber: string;
  valueMinor: number;
  balanceQuantityMilli: number;
  balanceValueMinor: number;
  evidenceId: string;
  proposalId: string | null;
}> {
  if (!["PZ", "WZ", "RW", "PW", "COUNT"].includes(input.movementType)) {
    throw new InventoryError(
      "Typ dokumentu musi być PZ, WZ, RW, PW albo COUNT (MM ma osobną akcję przesunięcia).",
    );
  }
  if (!Number.isSafeInteger(input.quantityMilli) || input.quantityMilli < 0) {
    throw new InventoryError("Ilość musi być nieujemna (kierunek wynika z typu dokumentu).");
  }
  const client = await pool.connect();
  let result: MovementResult;
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `inventory:${input.organizationId}`,
    ]);
    let signedQuantity: number;
    let unitCostMinor = input.unitCostMinor ?? null;
    if (input.movementType === "COUNT") {
      const warehouse = await resolveWarehouse(
        client, input.organizationId, input.warehouseId,
      );
      const { rows } = await client.query(
        `select quantity_milli, value_minor from stock_balances
          where organization_id = $1 and warehouse_id = $2 and product_id = $3`,
        [input.organizationId, warehouse.id, input.productId],
      );
      const current = Number(rows[0]?.quantity_milli ?? 0);
      const currentValue = Number(rows[0]?.value_minor ?? 0);
      signedQuantity = input.quantityMilli - current;
      if (signedQuantity === 0) {
        throw new InventoryError(
          "Stan policzony jest równy stanowi ewidencyjnemu — korekta inwentaryzacyjna nie jest potrzebna.",
          409,
        );
      }
      if (signedQuantity > 0 && unitCostMinor === null) {
        unitCostMinor =
          averageUnitCostMinor({
            quantityMilli: current,
            valueMinor: currentValue,
          }) ?? 0;
      }
    } else if (input.movementType === "PZ" || input.movementType === "PW") {
      signedQuantity = input.quantityMilli;
      if (signedQuantity === 0) throw new InventoryError("Ilość przyjęcia musi być dodatnia.");
    } else {
      signedQuantity = -input.quantityMilli;
      if (signedQuantity === 0) throw new InventoryError("Ilość wydania musi być dodatnia.");
    }
    result = await applyMovement(client, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      movementType: input.movementType,
      warehouseId: input.warehouseId,
      productId: input.productId,
      occurredOn: input.occurredOn,
      quantityMilli: signedQuantity,
      unitCostMinor,
      sourceType: input.movementType === "COUNT" ? "count" : "manual",
      note: input.note ?? null,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const doc = await documentAndProposal(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    movementType: input.movementType,
    occurredOn: input.occurredOn,
    result,
  });
  return {
    movementId: result.movementId,
    documentNumber: result.documentNumber,
    valueMinor: result.valueMinor,
    balanceQuantityMilli: result.balanceQuantityMilli,
    balanceValueMinor: result.balanceValueMinor,
    evidenceId: doc.evidenceId,
    proposalId: doc.proposalId,
  };
}

export async function transferStock(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    productId: string;
    occurredOn: string;
    quantityMilli: number;
    note?: string | null;
  },
): Promise<{ documentNumber: string; valueMinor: number; evidenceId: string }> {
  if (input.fromWarehouseId === input.toWarehouseId) {
    throw new InventoryError("Magazyn źródłowy i docelowy muszą być różne.");
  }
  if (!Number.isSafeInteger(input.quantityMilli) || input.quantityMilli <= 0) {
    throw new InventoryError("Ilość przesunięcia musi być dodatnia.");
  }
  const groupId = randomUUID();
  const client = await pool.connect();
  let outResult: MovementResult;
  let inResult: MovementResult;
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `inventory:${input.organizationId}`,
    ]);
    outResult = await applyMovement(client, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      movementType: "MM",
      warehouseId: input.fromWarehouseId,
      productId: input.productId,
      occurredOn: input.occurredOn,
      quantityMilli: -input.quantityMilli,
      sourceType: "transfer",
      transferGroupId: groupId,
      note: input.note ?? null,
    });
    inResult = await applyMovement(client, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      movementType: "MM",
      warehouseId: input.toWarehouseId,
      productId: input.productId,
      occurredOn: input.occurredOn,
      quantityMilli: input.quantityMilli,
      unitCostMinor: outResult.unitCostMinor,
      valueOverrideMinor: -outResult.valueMinor,
      sourceType: "transfer",
      transferGroupId: groupId,
      note: input.note ?? null,
      documentNumberOverride: outResult.documentNumber,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const doc = await documentAndProposal(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    movementType: "MM",
    occurredOn: input.occurredOn,
    result: inResult,
  });
  return {
    documentNumber: outResult.documentNumber,
    valueMinor: -outResult.valueMinor,
    evidenceId: doc.evidenceId,
  };
}

/**
 * PZ receipt from a confirmed purchase invoice. Lines are user-mapped
 * (purchase extraction has no line items); their net value must not
 * exceed the invoice net. One PZ set per purchase document — a second
 * receipt for the same document is blocked to prevent double stock.
 */
export async function receiveFromPurchase(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    documentId: string;
    warehouseId?: string | null;
    occurredOn: string;
    lines: readonly {
      productId: string;
      quantityMilli: number;
      unitCostMinor: number;
    }[];
  },
): Promise<{
  movements: { movementId: string; documentNumber: string; valueMinor: number; proposalId: string | null; evidenceId: string }[];
  totalValueMinor: number;
}> {
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new InventoryError("Podaj co najmniej jedną pozycję przyjęcia PZ.");
  }
  const { rows } = await pool.query(
    `select p.base_net_minor, p.net_minor, p.invoice_number, p.document_type,
            p.review_status, p.extraction_status, d.evidence_id
       from purchase_invoice_data p
       join documents d on d.id = p.document_id
      where p.organization_id = $1 and p.document_id = $2`,
    [input.organizationId, input.documentId],
  );
  const purchase = rows[0] as Record<string, unknown> | undefined;
  if (!purchase) throw new InventoryError("Nie znaleziono faktury zakupowej.", 404);
  if (purchase.review_status !== "confirmed" || purchase.extraction_status !== "extracted") {
    throw new InventoryError(
      "Faktura zakupowa musi być potwierdzona w kolejce weryfikacji, zanim przyjmiesz towar na magazyn (PZ).",
      409,
    );
  }
  if (!["invoice", "settlement"].includes(purchase.document_type as string)) {
    throw new InventoryError(
      "PZ można wystawić tylko do faktury zakupowej zwykłej albo rozliczeniowej — zaliczka (ZAL) nie jest dostawą towaru.",
      409,
    );
  }
  const invoiceNet = Number(purchase.base_net_minor ?? purchase.net_minor ?? 0);
  const linesValue = input.lines.reduce(
    (sum, line) => sum + quantityValueMinor(line.quantityMilli, line.unitCostMinor),
    0,
  );
  if (invoiceNet > 0 && linesValue > invoiceNet) {
    throw new InventoryError(
      `Wartość pozycji PZ (${linesValue} gr) przekracza wartość netto faktury zakupowej (${invoiceNet} gr).`,
    );
  }
  const client = await pool.connect();
  const results: MovementResult[] = [];
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `inventory:${input.organizationId}`,
    ]);
    const existing = await client.query(
      `select count(*)::int as count from stock_movements
        where organization_id = $1 and movement_type = 'PZ'
          and source_type = 'purchase-document' and source_id = $2`,
      [input.organizationId, input.documentId],
    );
    if (Number(existing.rows[0].count) > 0) {
      throw new InventoryError(
        "Do tej faktury zakupowej wystawiono już PZ — ponowne przyjęcie zdublowałoby stan magazynu.",
        409,
      );
    }
    for (const line of input.lines) {
      if (!Number.isSafeInteger(line.quantityMilli) || line.quantityMilli <= 0) {
        throw new InventoryError("Ilość pozycji PZ musi być dodatnia.");
      }
      results.push(
        await applyMovement(client, {
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          movementType: "PZ",
          warehouseId: input.warehouseId,
          productId: line.productId,
          occurredOn: input.occurredOn,
          quantityMilli: line.quantityMilli,
          unitCostMinor: line.unitCostMinor,
          sourceType: "purchase-document",
          sourceId: input.documentId,
          sourceDocumentId: input.documentId,
          note: `PZ z faktury zakupowej ${(purchase.invoice_number as string | null) ?? (purchase.evidence_id as string)}`,
        }),
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const movements = [];
  for (const result of results) {
    const doc = await documentAndProposal(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      movementType: "PZ",
      occurredOn: input.occurredOn,
      result,
      sourceDocumentId: input.documentId,
      sourceEvidenceId: purchase.evidence_id as string,
    });
    movements.push({
      movementId: result.movementId,
      documentNumber: result.documentNumber,
      valueMinor: result.valueMinor,
      proposalId: doc.proposalId,
      evidenceId: doc.evidenceId,
    });
  }
  return {
    movements,
    totalValueMinor: results.reduce((s, r) => s + r.valueMinor, 0),
  };
}

/**
 * WZ issue for a sales invoice whose lines carry products. Idempotent:
 * an invoice already issued from stock returns the existing movements.
 * Used manually and by the auto-issue setting after KSeF acceptance.
 */
export async function issueForInvoice(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoiceId: string;
    warehouseId?: string | null;
    occurredOn?: string | null;
  },
): Promise<{
  movements: { movementId: string; documentNumber: string; valueMinor: number; proposalId: string | null; evidenceId: string }[];
  totalCogsMinor: number;
  alreadyIssued: boolean;
}> {
  const { rows: invoiceRows } = await pool.query(
    `select id, number, issue_date::text as issue_date, sale_date::text as sale_date,
            document_type, status
       from sales_invoices where organization_id = $1 and id = $2`,
    [input.organizationId, input.invoiceId],
  );
  const invoice = invoiceRows[0] as Record<string, unknown> | undefined;
  if (!invoice) throw new InventoryError("Nie znaleziono faktury sprzedażowej.", 404);
  if (!["invoice", "settlement"].includes(invoice.document_type as string)) {
    throw new InventoryError(
      "WZ wystawiamy do faktury zwykłej albo rozliczeniowej (dostawa), nie do zaliczkowej ani korekty.",
      409,
    );
  }
  const existing = await pool.query(
    `select id, document_number, value_minor, proposal_id from stock_movements
      where organization_id = $1 and movement_type = 'WZ'
        and source_type = 'sales-invoice' and source_id = $2
      order by created_at`,
    [input.organizationId, input.invoiceId],
  );
  if (existing.rows.length > 0) {
    return {
      movements: (existing.rows as Record<string, unknown>[]).map((row) => ({
        movementId: row.id as string,
        documentNumber: row.document_number as string,
        valueMinor: Number(row.value_minor),
        proposalId: (row.proposal_id as string | null) ?? null,
        evidenceId: "",
      })),
      totalCogsMinor: (existing.rows as Record<string, unknown>[]).reduce(
        (s, row) => s - Number(row.value_minor), 0,
      ),
      alreadyIssued: true,
    };
  }
  const { rows: lineRows } = await pool.query(
    `select product_id, quantity_milli, name from sales_invoice_lines
      where invoice_id = $1 and product_id is not null order by ordinal`,
    [input.invoiceId],
  );
  if (lineRows.length === 0) {
    throw new InventoryError(
      "Faktura nie ma pozycji powiązanych z produktami magazynowymi — wybierz produkt na pozycji faktury, aby wystawić WZ.",
      409,
    );
  }
  const occurredOn =
    input.occurredOn ??
    (invoice.sale_date as string | null) ??
    (invoice.issue_date as string);
  const client = await pool.connect();
  const results: MovementResult[] = [];
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `inventory:${input.organizationId}`,
    ]);
    for (const line of lineRows as Record<string, unknown>[]) {
      results.push(
        await applyMovement(client, {
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          movementType: "WZ",
          warehouseId: input.warehouseId,
          productId: line.product_id as string,
          occurredOn,
          quantityMilli: -Number(line.quantity_milli),
          sourceType: "sales-invoice",
          sourceId: input.invoiceId,
          note: `WZ do faktury ${invoice.number as string}`,
        }),
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const movements = [];
  for (const result of results) {
    const doc = await documentAndProposal(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      movementType: "WZ",
      occurredOn,
      result,
    });
    movements.push({
      movementId: result.movementId,
      documentNumber: result.documentNumber,
      valueMinor: result.valueMinor,
      proposalId: doc.proposalId,
      evidenceId: doc.evidenceId,
    });
  }
  return {
    movements,
    totalCogsMinor: results.reduce((s, r) => s - r.valueMinor, 0),
    alreadyIssued: false,
  };
}

/* ------------------------------- summary ------------------------------- */

export interface InventorySummary {
  readonly valueMinor: number;
  readonly productCount: number;
  readonly warehouseCount: number;
  readonly lowStock: readonly {
    productId: string;
    sku: string;
    name: string;
    unit: string;
    quantityMilli: number;
    reorderLevelMilli: number;
  }[];
}

export async function inventorySummary(
  pool: Pool,
  organizationId: string,
): Promise<InventorySummary> {
  const [value, products, warehouses] = await Promise.all([
    pool.query(
      `select coalesce(sum(value_minor), 0) as value from stock_balances
        where organization_id = $1`,
      [organizationId],
    ).catch(() => ({ rows: [{ value: 0 }] })),
    listProducts(pool, organizationId).catch(() => [] as ProductView[]),
    listWarehouses(pool, organizationId).catch(() => [] as WarehouseView[]),
  ]);
  return {
    valueMinor: Number(value.rows[0]?.value ?? 0),
    productCount: products.filter((p) => p.active).length,
    warehouseCount: warehouses.length,
    lowStock: products
      .filter((p) => p.lowStock)
      .map((p) => ({
        productId: p.id,
        sku: p.sku,
        name: p.name,
        unit: p.unit,
        quantityMilli: p.stockQuantityMilli,
        reorderLevelMilli: p.reorderLevelMilli,
      })),
  };
}

/* ------------------------------ sales orders --------------------------- */

export interface OrderLineView {
  readonly ordinal: number;
  readonly productId: string | null;
  readonly name: string;
  readonly unit: string | null;
  readonly quantityMilli: number;
  readonly unitNetMinor: number;
  readonly vatRate: string;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
}

export interface OrderView {
  readonly id: string;
  readonly number: string;
  readonly buyerName: string;
  readonly buyerNip: string | null;
  readonly buyerAddressLine1: string | null;
  readonly buyerAddressLine2: string | null;
  readonly currency: string;
  readonly status: string;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  readonly exemptionBasis: string | null;
  readonly note: string | null;
  readonly advancesGrossMinor: number;
  readonly remainingGrossMinor: number;
  readonly settled: boolean;
  readonly lines: readonly OrderLineView[];
  readonly createdAt: string;
}

async function orderLines(
  db: Queryable,
  organizationId: string,
  orderId: string,
): Promise<OrderLineView[]> {
  const { rows } = await db.query(
    `select ordinal, product_id, name, unit, quantity_milli, unit_net_minor,
            vat_rate, net_minor, vat_minor, gross_minor
       from sales_order_lines
      where organization_id = $1 and order_id = $2 order by ordinal`,
    [organizationId, orderId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    ordinal: Number(row.ordinal),
    productId: (row.product_id as string | null) ?? null,
    name: row.name as string,
    unit: (row.unit as string | null) ?? null,
    quantityMilli: Number(row.quantity_milli),
    unitNetMinor: Number(row.unit_net_minor),
    vatRate: row.vat_rate as string,
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
  }));
}

async function toOrderView(
  db: Queryable,
  organizationId: string,
  row: Record<string, unknown>,
): Promise<OrderView> {
  const advancesGrossMinor = Number(row.advances_gross_minor ?? 0);
  const grossMinor = Number(row.gross_minor);
  return {
    id: row.id as string,
    number: row.number as string,
    buyerName: row.buyer_name as string,
    buyerNip: (row.buyer_nip as string | null) ?? null,
    buyerAddressLine1: (row.buyer_address_line1 as string | null) ?? null,
    buyerAddressLine2: (row.buyer_address_line2 as string | null) ?? null,
    currency: row.currency as string,
    status: row.status as string,
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor,
    exemptionBasis: (row.exemption_basis as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    advancesGrossMinor,
    remainingGrossMinor: grossMinor - advancesGrossMinor,
    settled: Boolean(row.settled),
    lines: await orderLines(db, organizationId, row.id as string),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

const ORDER_SELECT = `
  select o.*,
         coalesce((select sum(i.gross_minor) from sales_invoices i
                    where i.organization_id = o.organization_id
                      and i.order_id = o.id and i.document_type = 'advance'
                      and i.status not in ('rejected', 'error')), 0)
           + coalesce((select sum(c.gross_minor) from sales_invoices c
                        where c.organization_id = o.organization_id
                          and c.document_type = 'correction'
                          and c.correction_target_kind = 'advance'
                          and c.status in ('accepted', 'issued_offline', 'imported')
                          and c.correction_root_invoice_id in
                            (select i2.id from sales_invoices i2
                              where i2.order_id = o.id
                                and i2.document_type = 'advance')), 0)
           as advances_gross_minor,
         exists (select 1 from sales_invoices s
                  where s.organization_id = o.organization_id
                    and s.order_id = o.id and s.document_type = 'settlement'
                    and s.status not in ('rejected', 'error')) as settled
    from sales_orders o`;

export async function listOrders(
  pool: Pool,
  organizationId: string,
): Promise<OrderView[]> {
  const { rows } = await pool.query(
    `${ORDER_SELECT} where o.organization_id = $1 order by o.created_at desc limit 100`,
    [organizationId],
  );
  const views: OrderView[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    views.push(await toOrderView(pool, organizationId, row));
  }
  return views;
}

export async function getOrder(
  pool: Pool,
  organizationId: string,
  orderId: string,
): Promise<OrderView | null> {
  const { rows } = await pool.query(
    `${ORDER_SELECT} where o.organization_id = $1 and o.id = $2`,
    [organizationId, orderId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? toOrderView(pool, organizationId, row) : null;
}

export async function createOrder(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    buyerName: string;
    buyerNip?: string | null;
    buyerAddressLine1?: string | null;
    buyerAddressLine2?: string | null;
    currency?: string;
    exemptionBasis?: string | null;
    note?: string | null;
    lines: readonly InvoiceLineInput[];
  },
): Promise<OrderView> {
  const buyerName = input.buyerName.trim().slice(0, 256);
  if (buyerName.length < 2) throw new InventoryError("Podaj nazwę nabywcy zamówienia.");
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new InventoryError("Zamówienie musi mieć co najmniej jedną pozycję.");
  }
  for (const line of input.lines) {
    if (!line.name?.trim()) throw new InventoryError("Podaj nazwę pozycji zamówienia.");
    if (!Number.isSafeInteger(line.quantityMilli) || line.quantityMilli <= 0) {
      throw new InventoryError("Ilość pozycji zamówienia musi być dodatnia.");
    }
    if (!Number.isSafeInteger(line.unitNetMinor) || line.unitNetMinor <= 0) {
      throw new InventoryError("Cena netto pozycji zamówienia musi być dodatnia.");
    }
    if (!["23", "8", "5", "0", "zw"].includes(line.vatRate)) {
      throw new InventoryError("Wybierz stawkę VAT: 23, 8, 5, 0 albo zw.");
    }
  }
  if (
    input.lines.some((line) => line.vatRate === "zw") &&
    !input.exemptionBasis?.trim()
  ) {
    throw new InventoryError(
      "Dla sprzedaży zwolnionej (zw) FA(3) wymaga podstawy zwolnienia.",
    );
  }
  const currency = (input.currency ?? "PLN").toUpperCase();
  if (!["PLN", "EUR", "USD"].includes(currency)) {
    throw new InventoryError("Obsługiwane waluty: PLN, EUR, USD.");
  }
  const totals = computeInvoice(input.lines);
  const year = new Date().getFullYear();
  const client = await pool.connect();
  let orderId: string;
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `order-numbering:${input.organizationId}:${year}`,
    ]);
    // Product references must belong to the organization.
    for (const line of input.lines) {
      if (line.productId) {
        const { rows } = await client.query(
          `select id from products where organization_id = $1 and id = $2`,
          [input.organizationId, line.productId],
        );
        if (!rows[0]) throw new InventoryError("Nie znaleziono produktu z pozycji zamówienia.", 404);
      }
    }
    const { rows: countRows } = await client.query(
      `select count(*)::int as count from sales_orders
        where organization_id = $1 and number like $2`,
      [input.organizationId, `ZAM/${year}/%`],
    );
    const number = `ZAM/${year}/${Number(countRows[0].count) + 1}`;
    const { rows } = await client.query(
      `insert into sales_orders
         (organization_id, number, buyer_name, buyer_nip,
          buyer_address_line1, buyer_address_line2, currency, status,
          net_minor, vat_minor, gross_minor, exemption_basis, note, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,'confirmed',$8,$9,$10,$11,$12,$13)
       returning id`,
      [
        input.organizationId, number, buyerName,
        input.buyerNip?.replace(/[\s-]/g, "") || null,
        input.buyerAddressLine1?.trim() || null,
        input.buyerAddressLine2?.trim() || null,
        currency, totals.netMinor, totals.vatMinor, totals.grossMinor,
        input.exemptionBasis?.trim() || null, input.note?.trim() || null,
        input.actorUserId,
      ],
    );
    orderId = rows[0].id as string;
    for (const [index, line] of totals.lines.entries()) {
      await client.query(
        `insert into sales_order_lines
           (organization_id, order_id, ordinal, product_id, name, unit,
            quantity_milli, unit_net_minor, vat_rate, net_minor, vat_minor,
            gross_minor)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          input.organizationId, orderId, index + 1, line.productId ?? null,
          line.name, line.unit, line.quantityMilli, line.unitNetMinor,
          line.vatRate, line.netMinor, line.vatMinor, line.grossMinor,
        ],
      );
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "inventory.order_created",
      subject: orderId,
      occurredAt: new Date().toISOString(),
      details: { number, grossMinor: String(totals.grossMinor), buyerName },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const order = await getOrder(pool, input.organizationId, orderId);
  return order as OrderView;
}

export async function cancelOrder(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; orderId: string },
): Promise<OrderView> {
  const order = await getOrder(pool, input.organizationId, input.orderId);
  if (!order) throw new InventoryError("Nie znaleziono zamówienia.", 404);
  if (order.advancesGrossMinor > 0 || order.settled) {
    throw new InventoryError(
      "Zamówienia z fakturą zaliczkową albo rozliczeniową nie można anulować — wystaw korektę faktury.",
      409,
    );
  }
  await pool.query(
    `update sales_orders set status = 'cancelled', updated_at = now()
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.orderId],
  );
  return (await getOrder(pool, input.organizationId, input.orderId)) as OrderView;
}

export type { MovementType, ValuationMethod, VatRate };
