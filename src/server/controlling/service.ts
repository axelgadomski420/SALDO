import type { Pool, PoolClient } from "pg";
import {
  BUDGET_CATEGORY_LABELS_PL,
  centerProfitability,
  computeVariance,
  controllingKpis,
  evaluateExpenseCheck,
  forecastYearEnd,
  parseBudgetCsv,
  type ActualInput as DomainActualInput,
  type BudgetCategory,
  type BudgetLineInput,
  type CostBehavior,
  type CostCenterKind,
} from "@/domain/controlling";
import { classifyCostAccount } from "@/domain/reports";
import { appendAudit } from "@/server/audit";

/**
 * SALDO CONTROLLING: centra kosztów/zysku, budżety roczne z wersjami
 * i rewizjami, mapowanie kont, wykonanie z zaksięgowanego dziennika
 * (posted) + wpisów ręcznych, wariancja plan/wykonanie z alertami,
 * prognoza końca roku, KPI (marża, próg rentowności, DSO/DPO),
 * rentowność centrów i miękka blokada wydatków ponad budżet
 * (soft block wymaga uzasadnienia, nie zatrzymuje płatności).
 * Kwoty w groszach. Wszystko tenant-scoped; mutacje audytowane.
 */

export class ControllingError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Row = Record<string, unknown>;
type Db = Pool | PoolClient;

const CATEGORIES: BudgetCategory[] = [
  "revenue", "operating_cost", "capex", "other_income", "other_cost",
];
const BEHAVIORS: CostBehavior[] = ["fixed", "variable", "na"];
const CENTER_KINDS: CostCenterKind[] = ["cost", "profit", "project", "department"];

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function dateOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && value) return value.slice(0, 10);
  return null;
}

async function inTransaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function audit(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId, actor: actorUserId,
    occurredAt: new Date().toISOString(), action, subject, details,
  });
}

function assertCategory(value: string): BudgetCategory {
  if (!CATEGORIES.includes(value as BudgetCategory)) {
    throw new ControllingError(422, "Nieznana kategoria budżetowa.");
  }
  return value as BudgetCategory;
}

function assertBehavior(value: string): CostBehavior {
  if (!BEHAVIORS.includes(value as CostBehavior)) {
    throw new ControllingError(422, "Nieznane zachowanie kosztu (fixed/variable/na).");
  }
  return value as CostBehavior;
}

function assertMonth(month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new ControllingError(422, "Miesiąc musi być liczbą 1–12.");
  }
  return month;
}

function assertYear(year: number): number {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new ControllingError(422, "Nieprawidłowy rok budżetowy.");
  }
  return year;
}

function assertMinor(value: number, label: string, allowNegative = false): number {
  if (!Number.isInteger(value) || (!allowNegative && value < 0)) {
    throw new ControllingError(
      422, `${label} musi być ${allowNegative ? "liczbą całkowitą" : "nieujemną liczbą całkowitą"} groszy.`);
  }
  return value;
}

async function assertCenter(
  db: Db, organizationId: string, costCenterId: string | null,
): Promise<void> {
  if (!costCenterId) return;
  const { rows } = await db.query(
    `select id from cost_centers where id = $1 and organization_id = $2`,
    [costCenterId, organizationId]);
  if (!rows[0]) {
    throw new ControllingError(404, "Centrum kosztów nie istnieje w tej organizacji.");
  }
}

async function assertAccount(
  db: Db, organizationId: string, accountCode: string | null,
): Promise<void> {
  if (!accountCode) return;
  const { rows } = await db.query(
    `select code from accounts where organization_id = $1 and code = $2`,
    [organizationId, accountCode]);
  if (!rows[0]) {
    throw new ControllingError(422, "Konto nie istnieje w planie kont tej organizacji.");
  }
}

async function loadBudgetRow(
  db: Db, organizationId: string, budgetId: string,
): Promise<Row> {
  const { rows } = await db.query(
    `select * from budgets where id = $1 and organization_id = $2`,
    [budgetId, organizationId]);
  if (!rows[0]) {
    throw new ControllingError(404, "Budżet nie istnieje w tej organizacji.");
  }
  return rows[0] as Row;
}

function assertDraft(budget: Row): void {
  if (budget.status !== "draft") {
    throw new ControllingError(
      422,
      "Linie można zmieniać tylko w budżecie roboczym (draft); zatwierdzony budżet zmieniaj przez rewizję.");
  }
}

function mapCenter(row: Row) {
  return {
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    kind: row.kind as string,
    managerName: (row.manager_name as string | null) ?? null,
    isActive: row.is_active !== false,
  };
}

function mapBudget(row: Row) {
  return {
    id: row.id as string,
    fiscalYear: Number(row.fiscal_year),
    name: row.name as string,
    version: Number(row.version),
    status: row.status as string,
    parentBudgetId: (row.parent_budget_id as string | null) ?? null,
    alertThresholdBps: Number(row.alert_threshold_bps ?? 9000),
    approvedBy: (row.approved_by as string | null) ?? null,
    approvedAt: row.approved_at instanceof Date
      ? row.approved_at.toISOString()
      : ((row.approved_at as string | null) ?? null),
  };
}

interface ActualInput extends DomainActualInput {
  costCenterId: string | null;
  category: BudgetCategory;
  accountCode: string | null;
  month: number;
  amountMinor: number;
  costBehavior: CostBehavior;
  source: "journal" | "manual" | "document";
}

async function loadLines(
  db: Db, organizationId: string, budgetId: string,
): Promise<BudgetLineInput[]> {
  const { rows } = await db.query(
    `select cost_center_id, category, account_code, month,
            planned_minor, cost_behavior
       from budget_lines
      where organization_id = $1 and budget_id = $2
      order by month, category`,
    [organizationId, budgetId]);
  return (rows as Row[]).map((row) => ({
    costCenterId: (row.cost_center_id as string | null) ?? null,
    category: row.category as BudgetCategory,
    accountCode: (row.account_code as string | null) ?? null,
    month: Number(row.month),
    plannedMinor: Number(row.planned_minor),
    costBehavior: (row.cost_behavior as CostBehavior) ?? "na",
  }));
}

/**
 * Wykonanie roku: (a) zaksięgowany dziennik — kategoria/centrum/
 * zachowanie z mapowania kont, inaczej kind konta (revenue->revenue,
 * expense->operating_cost, inne pomijane), kwota revenue credit-debit,
 * koszt debit-credit, zachowanie z classifyCostAccount (reports);
 * (b) wpisy ręczne/dokumentowe budget_actual_entries.
 */
async function loadActuals(
  db: Db, organizationId: string, year: number,
): Promise<ActualInput[]> {
  const journal = await db.query(
    `select l.account_code, a.kind as account_kind,
            substring(e.period from 6 for 2)::int as month,
            sum(l.debit_minor)::bigint as debit_minor,
            sum(l.credit_minor)::bigint as credit_minor,
            m.cost_center_id as map_center_id,
            m.category as map_category,
            m.cost_behavior as map_behavior
       from journal_lines l
       join journal_entries e on e.id = l.entry_id
       join accounts a
         on a.organization_id = l.organization_id and a.code = l.account_code
       left join budget_account_mappings m
         on m.organization_id = l.organization_id
        and m.account_code = l.account_code
      where l.organization_id = $1 and e.status = 'posted'
        and e.period like $2
      group by l.account_code, a.kind, e.period,
               m.cost_center_id, m.category, m.cost_behavior`,
    [organizationId, `${year}-%`]);
  const actuals: ActualInput[] = [];
  for (const row of journal.rows as Row[]) {
    const accountCode = row.account_code as string;
    const kind = row.account_kind as string;
    const category = (row.map_category as BudgetCategory | null)
      ?? (kind === "revenue" ? "revenue"
        : kind === "expense" ? "operating_cost" : null);
    if (!category) continue;
    const debit = Number(row.debit_minor);
    const credit = Number(row.credit_minor);
    const income = category === "revenue" || category === "other_income";
    const classified = classifyCostAccount(accountCode);
    actuals.push({
      costCenterId: (row.map_center_id as string | null) ?? null,
      category,
      accountCode,
      month: Number(row.month),
      amountMinor: income ? credit - debit : debit - credit,
      costBehavior: (row.map_behavior as CostBehavior | null)
        ?? (classified === "unclassified" ? "na" : classified),
      source: "journal",
    });
  }
  const manual = await db.query(
    `select cost_center_id, category, account_code,
            extract(month from entry_date)::int as month,
            amount_minor, source
       from budget_actual_entries
      where organization_id = $1
        and extract(year from entry_date) = $2`,
    [organizationId, year]);
  for (const row of manual.rows as Row[]) {
    const accountCode = (row.account_code as string | null) ?? null;
    const classified = accountCode ? classifyCostAccount(accountCode) : "unclassified";
    actuals.push({
      costCenterId: (row.cost_center_id as string | null) ?? null,
      category: row.category as BudgetCategory,
      accountCode,
      month: Number(row.month),
      amountMinor: Number(row.amount_minor),
      costBehavior: classified === "unclassified" ? "na" : classified,
      source: (row.source as string) === "document" ? "document" : "manual",
    });
  }
  return actuals;
}

/** Otwarte należności/zobowiązania: brutto faktur minus potwierdzone
 * dopasowania bankowe (PLN), jak w reports service (uproszczone). */
async function openReceivablesPayables(
  db: Db, organizationId: string, year: number, throughMonth: number,
) {
  const receivables = await db.query(
    `select coalesce(sum(greatest(i.gross_minor - coalesce(paid.paid_minor, 0), 0)),0)::bigint as open_minor
       from sales_invoices i
       -- lateral → pochodna z group by: przenośne PostgreSQL/D1
       -- (port D1, docs/D1_PORT.md); suma per faktura jak w lateral.
       left join (
         select m.sales_invoice_id as invoice_id,
                coalesce(sum(t.amount_minor),0)::bigint as paid_minor
           from transaction_matches m
           join bank_transactions t on t.id = m.transaction_id
          where m.status = 'confirmed'
            and t.amount_minor > 0 and t.currency = 'PLN'
          group by m.sales_invoice_id
       ) paid on paid.invoice_id = i.id
      where i.organization_id = $1 and i.currency = 'PLN'
        and i.status in ('sent','accepted','imported')`,
    [organizationId]);
  const payables = await db.query(
    `select coalesce(sum(greatest(
              coalesce(p.base_gross_minor, p.gross_minor, 0) - coalesce(paid.paid_minor, 0), 0)),0)::bigint as open_minor,
            coalesce(sum(coalesce(p.base_net_minor, p.net_minor, 0))
              filter (where extract(year from coalesce(p.issue_date, p.extracted_at::date)) = $2
                        and extract(month from coalesce(p.issue_date, p.extracted_at::date)) <= $3),0)::bigint as purchase_net_ytd
       from purchase_invoice_data p
       -- lateral → pochodna z group by: przenośne PostgreSQL/D1
       -- (port D1, docs/D1_PORT.md); suma per dokument jak w lateral.
       left join (
         select m.document_id as document_id,
                coalesce(-sum(t.amount_minor),0)::bigint as paid_minor
           from transaction_matches m
           join bank_transactions t on t.id = m.transaction_id
          where m.status = 'confirmed'
            and t.amount_minor < 0 and t.currency = 'PLN'
          group by m.document_id
       ) paid on paid.document_id = p.document_id
      where p.organization_id = $1
        and p.extraction_status = 'extracted'
        and p.review_status = 'confirmed'`,
    [organizationId, year, throughMonth]);
  return {
    receivablesMinor: Number((receivables.rows[0] as Row).open_minor),
    payablesMinor: Number((payables.rows[0] as Row).open_minor),
    purchaseNetYearMinor: Number((payables.rows[0] as Row).purchase_net_ytd),
  };
}

export async function getControlling(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  opts: { year?: number; budgetId?: string; throughMonth?: number } = {},
) {
  void actorUserId;
  const now = new Date();
  const year = assertYear(opts.year ?? now.getFullYear());
  const throughMonth = assertMonth(
    opts.throughMonth ?? (year === now.getFullYear() ? now.getMonth() + 1 : 12));

  const centers = await pool.query(
    `select * from cost_centers where organization_id = $1
      order by is_active desc, code`, [organizationId]);
  const centerRows = (centers.rows as Row[]).map(mapCenter);
  const centerName = new Map(centerRows.map((c) => [c.id, c.name]));

  const budgets = await pool.query(
    `select * from budgets where organization_id = $1
      order by fiscal_year desc, version desc, created_at desc`,
    [organizationId]);
  const budgetRows = (budgets.rows as Row[]).map(mapBudget);
  let selected = null as ReturnType<typeof mapBudget> | null;
  if (opts.budgetId) {
    selected = mapBudget(await loadBudgetRow(pool, organizationId, opts.budgetId));
  } else {
    const ofYear = budgetRows.filter((b) => b.fiscalYear === year);
    selected = ofYear.find((b) => b.status === "approved")
      ?? ofYear.find((b) => b.status === "draft")
      ?? null;
  }

  const mappings = await pool.query(
    `select account_code, cost_center_id, category, cost_behavior
       from budget_account_mappings where organization_id = $1
      order by account_code`, [organizationId]);
  const accounts = await pool.query(
    `select code, name, kind from accounts
      where organization_id = $1 order by code`, [organizationId]);

  const lines = selected
    ? await loadLines(pool, organizationId, selected.id) : [];
  const actuals = await loadActuals(pool, organizationId, year);
  const ytd = actuals.filter((a) => a.month <= throughMonth);
  const sumCat = (cats: BudgetCategory[]) => ytd
    .filter((a) => cats.includes(a.category))
    .reduce((s, a) => s + a.amountMinor, 0);

  // Zobowiązania do prognozy: potwierdzone faktury zakupu z datą
  // wystawienia po throughMonth (jeszcze nie w wykonaniu YTD) — net.
  const commitments = await pool.query(
    `select coalesce(sum(coalesce(base_net_minor, net_minor, 0)),0)::bigint as net_minor
       from purchase_invoice_data
      where organization_id = $1 and extraction_status = 'extracted'
        and review_status = 'confirmed'
        and extract(year from coalesce(issue_date, extracted_at::date)) = $2
        and extract(month from coalesce(issue_date, extracted_at::date)) > $3`,
    [organizationId, year, throughMonth]);
  const commitmentsMinor = Number((commitments.rows[0] as Row).net_minor);

  const variance = selected
    ? computeVariance(lines, actuals, throughMonth, selected.alertThresholdBps)
    : null;
  const forecast = selected
    ? forecastYearEnd(lines, actuals, throughMonth,
        { operating_cost: commitmentsMinor })
    : null;
  const profitability = centerProfitability(lines, actuals, throughMonth)
    .map((row) => ({
      ...row,
      centerName: row.costCenterId
        ? (centerName.get(row.costCenterId) ?? null) : null,
    }));

  const open = await openReceivablesPayables(pool, organizationId, year, throughMonth);
  const cash = await pool.query(
    `select coalesce(sum(balance_minor),0)::bigint as cash_minor,
            count(balance_minor)::int as known
       from bank_accounts
      where organization_id = $1 and currency = 'PLN'`, [organizationId]);
  const cashRow = cash.rows[0] as Row;
  const periodDays = Math.round(
    (Date.UTC(year, throughMonth, 0) - Date.UTC(year, 0, 1)) / 86400000) + 1;
  const kpis = controllingKpis({
    revenueMinor: sumCat(["revenue"]),
    operatingCostMinor: sumCat(["operating_cost"]),
    fixedCostMinor: ytd
      .filter((a) => a.costBehavior === "fixed"
        && (a.category === "operating_cost" || a.category === "other_cost"))
      .reduce((s, a) => s + a.amountMinor, 0),
    variableCostMinor: ytd
      .filter((a) => a.costBehavior === "variable"
        && (a.category === "operating_cost" || a.category === "other_cost"))
      .reduce((s, a) => s + a.amountMinor, 0),
    // Amortyzacja: konto 400 w planie kont SALDO (domain/accounting).
    depreciationMinor: ytd.some((a) => a.accountCode === "400")
      ? ytd.filter((a) => a.accountCode === "400")
          .reduce((s, a) => s + a.amountMinor, 0)
      : null,
    receivablesMinor: open.receivablesMinor,
    payablesMinor: open.payablesMinor,
    purchaseCostMinor: open.purchaseNetYearMinor,
    cashMinor: Number(cashRow.known) > 0 ? Number(cashRow.cash_minor) : null,
    periodDays,
  });

  const manualEntries = await pool.query(
    `select * from budget_actual_entries
      where organization_id = $1
        and extract(year from entry_date) = $2
      order by entry_date desc, created_at desc limit 100`,
    [organizationId, year]);
  const checks = await pool.query(
    `select * from budget_expense_checks
      where organization_id = $1 order by created_at desc limit 20`,
    [organizationId]);

  const alerts = (variance?.rows ?? [])
    .filter((r) => r.alert !== "none")
    .map((r) => ({
      ...r,
      centerName: r.costCenterId
        ? (centerName.get(r.costCenterId) ?? null) : null,
      categoryLabel: BUDGET_CATEGORY_LABELS_PL[r.category],
    }));

  return {
    year,
    throughMonth,
    categoryLabels: BUDGET_CATEGORY_LABELS_PL,
    centers: centerRows,
    budgets: budgetRows,
    selectedBudget: selected,
    lines,
    mappings: (mappings.rows as Row[]).map((row) => ({
      accountCode: row.account_code as string,
      costCenterId: (row.cost_center_id as string | null) ?? null,
      centerName: row.cost_center_id
        ? (centerName.get(row.cost_center_id as string) ?? null) : null,
      category: row.category as string,
      costBehavior: row.cost_behavior as string,
    })),
    accounts: (accounts.rows as Row[]).map((row) => ({
      code: row.code as string,
      name: row.name as string,
      kind: row.kind as string,
    })),
    actuals,
    actualEntries: (manualEntries.rows as Row[]).map((row) => ({
      id: row.id as string,
      costCenterId: (row.cost_center_id as string | null) ?? null,
      centerName: row.cost_center_id
        ? (centerName.get(row.cost_center_id as string) ?? null) : null,
      category: row.category as string,
      accountCode: (row.account_code as string | null) ?? null,
      entryDate: dateOrNull(row.entry_date),
      amountMinor: Number(row.amount_minor),
      title: row.title as string,
      source: row.source as string,
      documentId: (row.document_id as string | null) ?? null,
    })),
    variance,
    forecast,
    commitmentsMinor,
    kpis,
    profitability,
    alerts,
    expenseChecks: (checks.rows as Row[]).map((row) => ({
      id: row.id as string,
      budgetId: row.budget_id as string,
      costCenterId: (row.cost_center_id as string | null) ?? null,
      centerName: row.cost_center_id
        ? (centerName.get(row.cost_center_id as string) ?? null) : null,
      category: row.category as string,
      month: Number(row.month),
      amountMinor: Number(row.amount_minor),
      plannedYtdMinor: Number(row.planned_ytd_minor),
      actualYtdMinor: Number(row.actual_ytd_minor),
      remainingMinor: Number(row.remaining_minor),
      status: row.status as string,
      justification: (row.justification as string | null) ?? null,
      createdAt: row.created_at instanceof Date
        ? row.created_at.toISOString() : (row.created_at as string),
    })),
    notesPl: [
      "Wykonanie: zaksięgowany dziennik (posted) wg mapowania kont, inaczej rodzaj konta (przychód/koszt operacyjny), plus wpisy ręczne; konta bilansowe bez mapowania są pomijane.",
      "Zobowiązania w prognozie: netto potwierdzonych faktur zakupu wystawionych po miesiącu granicznym; faktury już ujęte w dzienniku nie są doliczane drugi raz.",
      "Należności/zobowiązania do DSO/DPO: brutto faktur PLN pomniejszone o potwierdzone dopasowania bankowe; amortyzacja z konta 400.",
      selected ? null
        : `Brak budżetu na ${year} (zatwierdzonego ani roboczego) — wariancja i prognoza niedostępne, KPI liczone z samego wykonania.`,
    ].filter(Boolean) as string[],
  };
}

export type ControllingData = Awaited<ReturnType<typeof getControlling>>;

export async function addCostCenter(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    code: string; name: string; kind: string;
    managerName: string | null; isActive?: boolean;
  },
) {
  const code = input.code.trim();
  const name = input.name.trim();
  if (!code || !name) {
    throw new ControllingError(422, "Podaj kod i nazwę centrum.");
  }
  if (!CENTER_KINDS.includes(input.kind as CostCenterKind)) {
    throw new ControllingError(422, "Nieznany rodzaj centrum (cost/profit/project/department).");
  }
  return inTransaction(pool, async (client) => {
    const existing = await client.query(
      `select id from cost_centers where organization_id = $1 and code = $2`,
      [input.organizationId, code]);
    let row: Row;
    if (existing.rows[0]) {
      const { rows } = await client.query(
        `update cost_centers set name = $3, kind = $4, manager_name = $5,
           is_active = $6, updated_at = now()
          where organization_id = $1 and code = $2 returning *`,
        [input.organizationId, code, name, input.kind,
          input.managerName, input.isActive !== false]);
      row = rows[0] as Row;
    } else {
      const { rows } = await client.query(
        `insert into cost_centers
           (organization_id, code, name, kind, manager_name, is_active, created_by)
         values ($1,$2,$3,$4,$5,$6,$7) returning *`,
        [input.organizationId, code, name, input.kind, input.managerName,
          input.isActive !== false, input.actorUserId]);
      row = rows[0] as Row;
    }
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.center_saved", row.id as string, { code, kind: input.kind });
    return mapCenter(row);
  });
}

export async function createBudget(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    fiscalYear: number; name: string; alertThresholdBps?: number | null;
  },
) {
  assertYear(input.fiscalYear);
  const name = input.name.trim();
  if (!name) throw new ControllingError(422, "Podaj nazwę budżetu.");
  const threshold = input.alertThresholdBps ?? 9000;
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 20000) {
    throw new ControllingError(422, "Próg alertu zużycia budżetu musi być 1–20000 bps (9000 = 90% planu YTD).");
  }
  return inTransaction(pool, async (client) => {
    const next = await client.query(
      `select coalesce(max(version),0)::int + 1 as version from budgets
        where organization_id = $1 and fiscal_year = $2 and name = $3`,
      [input.organizationId, input.fiscalYear, name]);
    const version = Number((next.rows[0] as Row).version);
    const { rows } = await client.query(
      `insert into budgets
         (organization_id, fiscal_year, name, version, status,
          alert_threshold_bps, created_by)
       values ($1,$2,$3,$4,'draft',$5,$6) returning *`,
      [input.organizationId, input.fiscalYear, name, version, threshold,
        input.actorUserId]);
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.budget_created", row.id as string,
      { fiscalYear: String(input.fiscalYear), version: String(version) });
    return mapBudget(row);
  });
}

async function upsertLine(
  client: PoolClient, organizationId: string, budgetId: string,
  line: BudgetLineInput,
): Promise<void> {
  const existing = await client.query(
    `select id from budget_lines
      where organization_id = $1 and budget_id = $2
        and cost_center_id is not distinct from $3
        and category = $4
        and account_code is not distinct from $5
        and month = $6`,
    [organizationId, budgetId, line.costCenterId, line.category,
      line.accountCode, line.month]);
  if (existing.rows[0]) {
    await client.query(
      `update budget_lines set planned_minor = $2, cost_behavior = $3
        where id = $1`,
      [(existing.rows[0] as Row).id, line.plannedMinor, line.costBehavior]);
  } else {
    await client.query(
      `insert into budget_lines
         (organization_id, budget_id, cost_center_id, category,
          account_code, month, planned_minor, cost_behavior)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [organizationId, budgetId, line.costCenterId, line.category,
        line.accountCode, line.month, line.plannedMinor, line.costBehavior]);
  }
}

export async function addBudgetLine(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; budgetId: string;
    costCenterId: string | null; category: string;
    accountCode: string | null; month: number;
    plannedMinor: number; costBehavior: string;
  },
) {
  const category = assertCategory(input.category);
  const costBehavior = assertBehavior(input.costBehavior || "na");
  assertMonth(input.month);
  assertMinor(input.plannedMinor, "Planowana kwota");
  return inTransaction(pool, async (client) => {
    const budget = await loadBudgetRow(client, input.organizationId, input.budgetId);
    assertDraft(budget);
    await assertCenter(client, input.organizationId, input.costCenterId);
    await assertAccount(client, input.organizationId,
      input.accountCode?.trim() || null);
    const line: BudgetLineInput = {
      costCenterId: input.costCenterId, category,
      accountCode: input.accountCode?.trim() || null,
      month: input.month, plannedMinor: input.plannedMinor, costBehavior,
    };
    await upsertLine(client, input.organizationId, input.budgetId, line);
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.budget_line_saved", input.budgetId,
      { category, month: String(input.month) });
    return { budgetId: input.budgetId, ...line };
  });
}

export async function approveBudget(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; budgetId: string },
) {
  return inTransaction(pool, async (client) => {
    const budget = await loadBudgetRow(client, input.organizationId, input.budgetId);
    if (budget.status !== "draft") {
      throw new ControllingError(422, "Zatwierdzić można tylko budżet roboczy (draft).");
    }
    const lines = await client.query(
      `select count(*)::int as count from budget_lines
        where organization_id = $1 and budget_id = $2`,
      [input.organizationId, input.budgetId]);
    if (Number((lines.rows[0] as Row).count) === 0) {
      throw new ControllingError(422, "Budżet bez linii nie może zostać zatwierdzony.");
    }
    // Poprzedni zatwierdzony budżet tego roku i nazwy -> archived.
    await client.query(
      `update budgets set status = 'archived', updated_at = now()
        where organization_id = $1 and fiscal_year = $2 and name = $3
          and status = 'approved' and id <> $4`,
      [input.organizationId, Number(budget.fiscal_year),
        budget.name as string, input.budgetId]);
    const { rows } = await client.query(
      `update budgets set status = 'approved', approved_by = $3,
         approved_at = now(), updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [input.budgetId, input.organizationId, input.actorUserId]);
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.budget_approved", input.budgetId,
      { version: String(budget.version) });
    return mapBudget(rows[0] as Row);
  });
}

export async function createRevision(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; budgetId: string },
) {
  return inTransaction(pool, async (client) => {
    const source = await loadBudgetRow(client, input.organizationId, input.budgetId);
    const next = await client.query(
      `select coalesce(max(version),0)::int + 1 as version from budgets
        where organization_id = $1 and fiscal_year = $2 and name = $3`,
      [input.organizationId, Number(source.fiscal_year), source.name as string]);
    const version = Math.max(
      Number((next.rows[0] as Row).version), Number(source.version) + 1);
    const { rows } = await client.query(
      `insert into budgets
         (organization_id, fiscal_year, name, version, status,
          parent_budget_id, alert_threshold_bps, created_by)
       values ($1,$2,$3,$4,'draft',$5,$6,$7) returning *`,
      [input.organizationId, Number(source.fiscal_year), source.name as string,
        version, input.budgetId,
        Number(source.alert_threshold_bps ?? 9000), input.actorUserId]);
    const revision = rows[0] as Row;
    const copied = await client.query(
      `insert into budget_lines
         (organization_id, budget_id, cost_center_id, category,
          account_code, month, planned_minor, cost_behavior)
       select organization_id, $3, cost_center_id, category,
              account_code, month, planned_minor, cost_behavior
         from budget_lines
        where organization_id = $1 and budget_id = $2`,
      [input.organizationId, input.budgetId, revision.id as string]);
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.budget_revision_created", revision.id as string,
      { parentBudgetId: input.budgetId, version: String(version),
        copiedLines: String(copied.rowCount ?? 0) });
    return { ...mapBudget(revision), copiedLines: copied.rowCount ?? 0 };
  });
}

export async function importBudgetCsv(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    budgetId: string; csv: string;
  },
) {
  if (!input.csv.trim()) {
    throw new ControllingError(422, "Pusty plik CSV budżetu.");
  }
  const parsed = parseBudgetCsv(input.csv);
  return inTransaction(pool, async (client) => {
    const budget = await loadBudgetRow(client, input.organizationId, input.budgetId);
    assertDraft(budget);
    const errors: string[] = [...parsed.errors];
    let imported = 0;
    let createdCenters = 0;
    for (const [index, raw] of parsed.rows.entries()) {
      try {
        const code = (raw.centerCode ?? "").trim();
        const category = assertCategory(raw.category);
        const month = assertMonth(raw.month);
        const plannedMinor = assertMinor(raw.plannedMinor, "Planowana kwota");
        const costBehavior = assertBehavior(raw.costBehavior);
        let costCenterId: string | null = null;
        if (code) {
          const existing = await client.query(
            `select id from cost_centers
              where organization_id = $1 and code = $2`,
            [input.organizationId, code]);
          if (existing.rows[0]) {
            costCenterId = (existing.rows[0] as Row).id as string;
          } else {
            const { rows } = await client.query(
              `insert into cost_centers
                 (organization_id, code, name, kind, created_by)
               values ($1,$2,$3,'cost',$4) returning id`,
              [input.organizationId, code, code, input.actorUserId]);
            costCenterId = (rows[0] as Row).id as string;
            createdCenters += 1;
          }
        }
        await assertAccount(client, input.organizationId, raw.accountCode);
        await upsertLine(client, input.organizationId, input.budgetId, {
          costCenterId, category,
          accountCode: raw.accountCode,
          month, plannedMinor, costBehavior,
        });
        imported += 1;
      } catch (error) {
        errors.push(
          `Wiersz ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.budget_csv_imported", input.budgetId,
      { imported: String(imported), errors: String(errors.length),
        createdCenters: String(createdCenters) });
    return { imported, createdCenters, errors };
  });
}

export async function mapAccount(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    accountCode: string; costCenterId: string | null;
    category: string; costBehavior: string;
  },
) {
  const category = assertCategory(input.category);
  const costBehavior = assertBehavior(input.costBehavior || "na");
  const accountCode = input.accountCode.trim();
  if (!accountCode) throw new ControllingError(422, "Podaj kod konta.");
  return inTransaction(pool, async (client) => {
    const account = await client.query(
      `select code from accounts where organization_id = $1 and code = $2`,
      [input.organizationId, accountCode]);
    if (!account.rows[0]) {
      throw new ControllingError(404, "Konto nie istnieje w planie kont tej organizacji.");
    }
    await assertCenter(client, input.organizationId, input.costCenterId);
    const existing = await client.query(
      `select account_code from budget_account_mappings
        where organization_id = $1 and account_code = $2`,
      [input.organizationId, accountCode]);
    if (existing.rows[0]) {
      await client.query(
        `update budget_account_mappings
            set cost_center_id = $3, category = $4, cost_behavior = $5
          where organization_id = $1 and account_code = $2`,
        [input.organizationId, accountCode, input.costCenterId,
          category, costBehavior]);
    } else {
      await client.query(
        `insert into budget_account_mappings
           (organization_id, account_code, cost_center_id, category, cost_behavior)
         values ($1,$2,$3,$4,$5)`,
        [input.organizationId, accountCode, input.costCenterId,
          category, costBehavior]);
    }
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.account_mapped", accountCode, { category, costBehavior });
    return { accountCode, costCenterId: input.costCenterId, category, costBehavior };
  });
}

export async function addActualEntry(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    costCenterId: string | null; category: string;
    accountCode: string | null; entryDate: string;
    amountMinor: number; title: string;
    source: string; documentId: string | null;
  },
) {
  const category = assertCategory(input.category);
  assertMinor(input.amountMinor, "Kwota wykonania", true);
  if (input.amountMinor === 0) {
    throw new ControllingError(422, "Kwota wykonania nie może być zerowa.");
  }
  if (!input.title.trim()) {
    throw new ControllingError(422, "Podaj tytuł wpisu wykonania.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.entryDate)) {
    throw new ControllingError(422, "Data wpisu musi mieć format RRRR-MM-DD.");
  }
  const source = input.source === "document" ? "document" : "manual";
  if (source === "document" && !input.documentId) {
    throw new ControllingError(422, "Wpis dokumentowy wymaga dokumentu dowodowego.");
  }
  return inTransaction(pool, async (client) => {
    await assertCenter(client, input.organizationId, input.costCenterId);
    await assertAccount(client, input.organizationId,
      input.accountCode?.trim() || null);
    if (input.documentId) {
      const doc = await client.query(
        `select id from documents where id = $1 and organization_id = $2`,
        [input.documentId, input.organizationId]);
      if (!doc.rows[0]) {
        throw new ControllingError(404, "Dokument nie istnieje w tej organizacji.");
      }
      const duplicate = await client.query(
        `select id from budget_actual_entries
          where organization_id = $1 and document_id = $2`,
        [input.organizationId, input.documentId]);
      if (duplicate.rows[0]) {
        throw new ControllingError(
          409, "Ten dokument jest już ujęty we wpisie wykonania budżetu.");
      }
    }
    let row: Row;
    try {
      const { rows } = await client.query(
        `insert into budget_actual_entries
           (organization_id, cost_center_id, category, account_code,
            entry_date, amount_minor, title, source, document_id, created_by)
         values ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10) returning *`,
        [input.organizationId, input.costCenterId, category,
          input.accountCode?.trim() || null, input.entryDate,
          input.amountMinor, input.title.trim(), source,
          input.documentId, input.actorUserId]);
      row = rows[0] as Row;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ControllingError(
          409, "Ten dokument jest już ujęty we wpisie wykonania budżetu.");
      }
      throw error;
    }
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.actual_entry_added", row.id as string,
      { category, source });
    return {
      id: row.id as string, category, amountMinor: input.amountMinor,
      entryDate: input.entryDate, source,
    };
  });
}

export async function checkExpense(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    budgetId: string; costCenterId: string | null;
    category: string; month: number; amountMinor: number;
    justification: string | null;
  },
) {
  const category = assertCategory(input.category);
  assertMonth(input.month);
  assertMinor(input.amountMinor, "Kwota wydatku");
  if (input.amountMinor === 0) {
    throw new ControllingError(422, "Kwota wydatku musi być dodatnia.");
  }
  return inTransaction(pool, async (client) => {
    const budget = await loadBudgetRow(client, input.organizationId, input.budgetId);
    await assertCenter(client, input.organizationId, input.costCenterId);
    const year = Number(budget.fiscal_year);
    const planned = await client.query(
      `select coalesce(sum(planned_minor),0)::bigint as planned_minor
         from budget_lines
        where organization_id = $1 and budget_id = $2 and category = $3
          and month <= $4
          and ($5::uuid is null or cost_center_id = $5)`,
      [input.organizationId, input.budgetId, category, input.month,
        input.costCenterId]);
    const plannedYtdMinor = Number((planned.rows[0] as Row).planned_minor);
    const actuals = await loadActuals(client, input.organizationId, year);
    const actualYtdMinor = actuals
      .filter((a) => a.category === category && a.month <= input.month
        && (!input.costCenterId || a.costCenterId === input.costCenterId))
      .reduce((s, a) => s + a.amountMinor, 0);
    const justification = input.justification?.trim() || null;
    const evaluation = evaluateExpenseCheck({
      plannedYtdMinor, actualYtdMinor,
      amountMinor: input.amountMinor, justification,
    });
    const over = evaluation.overByMinor > 0
      || evaluation.status.startsWith("soft_block");
    if (over && (!justification || justification.length < 10)) {
      throw new ControllingError(
        422,
        `Wydatek przekracza budżet YTD o ${evaluation.overByMinor} gr (miękka blokada) — podaj uzasadnienie (min. 10 znaków), aby kontynuować.`);
    }
    const status = over ? "soft_block_justified" : "within_budget";
    const { rows } = await client.query(
      `insert into budget_expense_checks
         (organization_id, budget_id, cost_center_id, category, month,
          amount_minor, planned_ytd_minor, actual_ytd_minor,
          remaining_minor, status, justification, requested_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
      [input.organizationId, input.budgetId, input.costCenterId, category,
        input.month, input.amountMinor, plannedYtdMinor, actualYtdMinor,
        evaluation.remainingMinor, status, justification, input.actorUserId]);
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "controlling.expense_checked", row.id as string,
      { category, status, month: String(input.month) });
    return {
      id: row.id as string,
      budgetId: input.budgetId,
      costCenterId: input.costCenterId,
      category,
      month: input.month,
      amountMinor: input.amountMinor,
      plannedYtdMinor,
      actualYtdMinor,
      remainingMinor: evaluation.remainingMinor,
      overByMinor: evaluation.overByMinor,
      status,
      justification,
    };
  });
}

/** Kontekst agenta: null bez zatwierdzonego budżetu bieżącego roku. */
export async function loadControllingAgentContext(
  pool: Pool,
  organizationId: string,
  asOf: string = today(),
) {
  const year = Number(asOf.slice(0, 4));
  const throughMonth = Math.min(12, Math.max(1, Number(asOf.slice(5, 7)) || 1));
  const { rows } = await pool.query(
    `select * from budgets
      where organization_id = $1 and fiscal_year = $2 and status = 'approved'
      order by version desc, created_at desc limit 1`,
    [organizationId, year]);
  if (!rows[0]) return null;
  const budget = mapBudget(rows[0] as Row);
  const data = await getControlling(pool, organizationId, "agent", {
    year, budgetId: budget.id, throughMonth,
  });
  return {
    year,
    budgetName: budget.name,
    budgetVersion: budget.version,
    throughMonth,
    alerts: data.alerts.map((a) => ({
      costCenterId: a.costCenterId,
      centerName: a.centerName,
      category: a.category,
      plannedYtdMinor: a.plannedYtdMinor,
      actualYtdMinor: a.actualYtdMinor,
      usedPercent: a.usedPercent,
      alert: a.alert,
    })),
    resultVarianceMinor: data.variance?.result.varianceMinor ?? 0,
    forecastResultMinor: data.forecast?.result.forecastMinor ?? 0,
    marginPercent: data.kpis.marginPercent,
    breakEvenRevenueMinor: data.kpis.breakEvenRevenueMinor,
  };
}
