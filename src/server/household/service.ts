import type { Pool, PoolClient } from "pg";
import {
  HOUSEHOLD_CATEGORIES,
  HOUSEHOLD_CATEGORY_LABELS_PL,
  categorizeHouseholdTransaction,
  emergencyFundMonths,
  expenseAnomalies,
  findDuplicateBill,
  goalProgress,
  householdRecommendations,
  normalizeHouseholdKey,
  rollDueDate,
  subscriptionAlerts,
  subscriptionSavings,
  subscriptionYearlyCostMinor,
  summarizeBudget,
  type HouseholdCategory,
  type HouseholdEntryInput,
  type HouseholdRecurrence,
} from "@/domain/household";
import { forecastCashflow, type ScheduledFlow } from "@/domain/forecast";
import { appendAudit } from "@/server/audit";

/**
 * SALDO HOUSEHOLD service (budżet domowy PRIVATE). Actuals come from
 * manual entries (optional document evidence) and bank transactions
 * imported through the existing banking pipeline; a bank transaction
 * becomes an entry at most once (unique index), so plan vs actual
 * never double counts. Month-end balance projection reuses the
 * Future Engine (forecastCashflow) with bills, subscriptions and
 * debt installments as scheduled flows.
 */

export class HouseholdError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function dateOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && value) return value.slice(0, 10);
  return null;
}

function assertCategory(value: string): HouseholdCategory {
  if (!(HOUSEHOLD_CATEGORIES as readonly string[]).includes(value)) {
    throw new HouseholdError(400, "Nieznana kategoria budżetu domowego.");
  }
  return value as HouseholdCategory;
}

function assertPositiveMinor(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new HouseholdError(400, `${label} musi być dodatnią kwotą w groszach.`);
  }
  return value;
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
    organizationId,
    actor: actorUserId,
    occurredAt: new Date().toISOString(),
    action,
    subject,
    details,
  });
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

type Row = Record<string, unknown>;

function mapEntry(row: Row) {
  return {
    id: row.id as string,
    kind: row.kind as "income" | "expense",
    category: row.category as HouseholdCategory,
    categoryLabel: HOUSEHOLD_CATEGORY_LABELS_PL[row.category as HouseholdCategory],
    amountMinor: Number(row.amount_minor),
    currency: row.currency as string,
    entryDate: dateOrNull(row.entry_date) as string,
    title: row.title as string,
    source: row.source as string,
    bankTransactionId: (row.bank_transaction_id as string | null) ?? null,
    documentId: (row.document_id as string | null) ?? null,
    evidenceId: (row.evidence_id as string | null) ?? null,
    categorySource: row.category_source as string,
  };
}

function mapBill(row: Row) {
  return {
    id: row.id as string,
    title: row.title as string,
    payee: (row.payee as string | null) ?? null,
    category: row.category as HouseholdCategory,
    categoryLabel: HOUSEHOLD_CATEGORY_LABELS_PL[row.category as HouseholdCategory],
    amountMinor: Number(row.amount_minor),
    currency: row.currency as string,
    nextDueDate: dateOrNull(row.next_due_date) as string,
    recurrence: row.recurrence as HouseholdRecurrence,
    active: row.active as boolean,
    lastPaidDate: dateOrNull(row.last_paid_date),
  };
}

function mapSubscription(row: Row) {
  const amountMinor = Number(row.amount_minor);
  const period = row.period as "monthly" | "yearly";
  return {
    id: row.id as string,
    name: row.name as string,
    amountMinor,
    previousAmountMinor:
      row.previous_amount_minor === null ? null : Number(row.previous_amount_minor),
    currency: row.currency as string,
    period,
    yearlyCostMinor: subscriptionYearlyCostMinor({ amountMinor, period }),
    nextRenewalDate: dateOrNull(row.next_renewal_date) as string,
    status: row.status as "active" | "cancelled",
  };
}

function mapGoal(row: Row) {
  return {
    id: row.id as string,
    name: row.name as string,
    kind: row.kind as "savings" | "emergency",
    targetMinor: Number(row.target_minor),
    currentMinor: Number(row.current_minor),
    currency: row.currency as string,
    deadline: dateOrNull(row.deadline),
  };
}

function mapDebt(row: Row) {
  return {
    id: row.id as string,
    name: row.name as string,
    lender: (row.lender as string | null) ?? null,
    balanceMinor: Number(row.balance_minor),
    installmentMinor: Number(row.installment_minor),
    currency: row.currency as string,
    dueDay: Number(row.due_day),
    interestRateBps:
      row.interest_rate_bps === null ? null : Number(row.interest_rate_bps),
    endDate: dateOrNull(row.end_date),
    status: row.status as "active" | "paid",
  };
}

export async function getHousehold(
  pool: Pool,
  organizationId: string,
  month: string,
  asOf: string = today(),
) {
  const monthStart = `${month}-01`;
  const [plan, entries, bills, subscriptions, goals, debts, accounts, history] =
    await Promise.all([
      pool.query(
        `select category, planned_minor from household_budget_plans
          where organization_id = $1 and month = $2::date`,
        [organizationId, monthStart],
      ),
      pool.query(
        `select e.*, d.evidence_id from household_entries e
           left join documents d on d.id = e.document_id
          where e.organization_id = $1
            and e.entry_date >= $2::date - interval '3 months'
            and e.entry_date < $2::date + interval '1 month'
          order by e.entry_date desc, e.created_at desc`,
        [organizationId, monthStart],
      ),
      pool.query(
        `select * from household_bills where organization_id = $1
          order by active desc, next_due_date`,
        [organizationId],
      ),
      pool.query(
        `select * from household_subscriptions where organization_id = $1
          order by status, next_renewal_date`,
        [organizationId],
      ),
      pool.query(
        `select * from household_goals where organization_id = $1 order by created_at`,
        [organizationId],
      ),
      pool.query(
        `select * from household_debts where organization_id = $1
          order by status, due_day`,
        [organizationId],
      ),
      pool.query(
        `select coalesce(sum(balance_minor), 0) as balance_minor,
                count(balance_minor) as known_accounts
           from bank_accounts
          where organization_id = $1 and currency = 'PLN'`,
        [organizationId],
      ),
      pool.query(
        `select to_char(entry_date, 'YYYY-MM') as month,
                sum(amount_minor) as expense_minor
           from household_entries
          where organization_id = $1 and kind = 'expense'
            and entry_date >= date_trunc('month', $2::date) - interval '6 months'
            and entry_date < date_trunc('month', $2::date)
          group by 1 order by 1`,
        [organizationId, asOf],
      ),
    ]);

  const entryRecords = (entries.rows as Row[]).map(mapEntry);
  const entryInputs: HouseholdEntryInput[] = entryRecords.map((entry) => ({
    kind: entry.kind,
    category: entry.category,
    amountMinor: entry.amountMinor,
    entryDate: entry.entryDate,
    title: entry.title,
  }));
  const summary = summarizeBudget(
    month,
    (plan.rows as Row[]).map((row) => ({
      category: row.category as HouseholdCategory,
      plannedMinor: Number(row.planned_minor),
    })),
    entryInputs,
  );

  const billRecords = (bills.rows as Row[]).map(mapBill);
  const subscriptionRecords = (subscriptions.rows as Row[]).map(mapSubscription);
  const goalRecords = (goals.rows as Row[]).map(mapGoal);
  const debtRecords = (debts.rows as Row[]).map(mapDebt);
  const alerts = subscriptionAlerts(subscriptionRecords, asOf);
  const savings = subscriptionSavings(subscriptionRecords);
  const subscriptionsYearlyMinor = subscriptionRecords
    .filter((sub) => sub.status === "active")
    .reduce((sum, sub) => sum + sub.yearlyCostMinor, 0);

  // Previous complete months (up to 3) for anomaly detection.
  const previousMonths: HouseholdEntryInput[][] = [];
  const [year, monthNumber] = month.split("-").map(Number);
  for (let back = 1; back <= 3; back += 1) {
    const total = year * 12 + (monthNumber - 1) - back;
    const key = `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
    const monthEntries = entryInputs.filter((entry) => entry.entryDate.startsWith(key));
    if (monthEntries.length > 0) previousMonths.push(monthEntries);
  }
  const anomalies = expenseAnomalies(entryInputs, previousMonths, month);

  const emergencyFundMinor = goalRecords
    .filter((goal) => goal.kind === "emergency")
    .reduce((sum, goal) => sum + goal.currentMinor, 0);
  const emergencyMonths = emergencyFundMonths(
    emergencyFundMinor,
    (history.rows as Row[]).map((row) => Number(row.expense_minor)),
  );
  const goalProgressList = goalRecords.map((goal) => ({
    ...goal,
    progress: goalProgress(goal, asOf),
  }));

  // Month-end balance projection through the Future Engine: starting
  // balance is the real bank balance when known, otherwise the
  // month-to-date budget balance (labelled as such).
  const knownAccounts = Number((accounts.rows[0] as Row).known_accounts);
  const bankBalanceMinor = Number((accounts.rows[0] as Row).balance_minor);
  const startingKnown = knownAccounts > 0;
  const startingMinor = startingKnown ? bankBalanceMinor : summary.balanceActualMinor;
  const monthEnd = new Date(Date.UTC(year, monthNumber, 0))
    .toISOString()
    .slice(0, 10);
  const horizonDays = Math.max(
    1,
    Math.round((Date.parse(monthEnd) - Date.parse(asOf)) / 86_400_000),
  );
  const flows: ScheduledFlow[] = [];
  for (const bill of billRecords) {
    if (!bill.active) continue;
    let due = bill.nextDueDate;
    let guard = 0;
    while (due <= monthEnd && guard < 12) {
      if (due > asOf) {
        flows.push({
          date: due,
          label: `Rachunek: ${bill.title}`,
          amountMinor: -bill.amountMinor,
          kind: "payable",
          source: "household-bill",
          certainty: "confirmed",
        });
      }
      due = rollDueDate(due, bill.recurrence);
      guard += 1;
    }
  }
  for (const sub of subscriptionRecords) {
    if (sub.status !== "active") continue;
    if (sub.nextRenewalDate > asOf && sub.nextRenewalDate <= monthEnd) {
      flows.push({
        date: sub.nextRenewalDate,
        label: `Subskrypcja: ${sub.name}`,
        amountMinor: -sub.amountMinor,
        kind: "recurring",
        source: "household-subscription",
        certainty: "confirmed",
      });
    }
  }
  for (const debt of debtRecords) {
    if (debt.status !== "active") continue;
    const due = `${month}-${String(debt.dueDay).padStart(2, "0")}`;
    if (due > asOf && due <= monthEnd) {
      flows.push({
        date: due,
        label: `Rata: ${debt.name}`,
        amountMinor: -debt.installmentMinor,
        kind: "loan",
        source: "household-debt",
        certainty: "confirmed",
      });
    }
  }
  const forecast = forecastCashflow({
    asOf,
    days: horizonDays,
    startingMinor,
    receivables: [],
    recurringCharges: [],
    vatDue: null,
    scheduledFlows: flows,
  });
  const baseScenario = forecast.scenarios.find((s) => s.assumptions.id === "base");
  const pessimisticScenario = forecast.scenarios.find(
    (s) => s.assumptions.id === "pessimistic",
  );

  const recommendations = householdRecommendations({
    summary,
    alerts,
    anomalies,
    emergencyMonths,
    goals: goalProgressList.map((goal) => goal.progress),
    subscriptionsYearlyMinor,
    subscriptionSavings: savings,
  });

  return {
    month,
    asOf,
    categories: HOUSEHOLD_CATEGORIES.map((category) => ({
      id: category,
      labelPl: HOUSEHOLD_CATEGORY_LABELS_PL[category],
    })),
    summary,
    entries: entryRecords.filter((entry) => entry.entryDate.startsWith(month)),
    bills: billRecords,
    subscriptions: subscriptionRecords,
    subscriptionsYearlyMinor,
    subscriptionAlerts: alerts,
    subscriptionSavings: savings,
    goals: goalProgressList,
    emergencyFund: {
      fundMinor: emergencyFundMinor,
      monthsOfExpenses: emergencyMonths,
      notePl:
        emergencyMonths === null
          ? "Brak historii wydatków z pełnych miesięcy — SALDO nie zgaduje pokrycia funduszu."
          : `Fundusz awaryjny pokrywa ${emergencyMonths} mies. przeciętnych wydatków.`,
    },
    debts: debtRecords,
    debtsTotalBalanceMinor: debtRecords
      .filter((debt) => debt.status === "active")
      .reduce((sum, debt) => sum + debt.balanceMinor, 0),
    debtsMonthlyInstallmentsMinor: debtRecords
      .filter((debt) => debt.status === "active")
      .reduce((sum, debt) => sum + debt.installmentMinor, 0),
    anomalies,
    recommendations,
    monthEndForecast: {
      monthEnd,
      startingMinor,
      startingKnown,
      startingSourcePl: startingKnown
        ? "Saldo rachunków bankowych (AIS/import wyciągów)."
        : "Saldo budżetu miesiąca do dziś (brak znanego salda bankowego).",
      baseEndingMinor: baseScenario?.endingMinor ?? startingMinor,
      pessimisticEndingMinor: pessimisticScenario?.endingMinor ?? startingMinor,
      firstNegativeDate: baseScenario?.firstNegativeDate ?? null,
      flows: flows.sort((a, b) => a.date.localeCompare(b.date)),
      notePl:
        "Prognoza Future Engine: rachunki, subskrypcje i raty do końca miesiąca jako zobowiązania pewne; wpływy nieuwzględnione, dopóki nie są znane.",
    },
  };
}

export type HouseholdData = Awaited<ReturnType<typeof getHousehold>>;

/** Agent context: CFO/FUTURE findings source for PRIVATE briefing. */
export async function loadHouseholdAgentContext(
  pool: Pool,
  organizationId: string,
  asOf: string = today(),
) {
  const month = asOf.slice(0, 7);
  const data = await getHousehold(pool, organizationId, month, asOf);
  const hasData =
    data.entries.length > 0 ||
    data.bills.length > 0 ||
    data.subscriptions.length > 0 ||
    data.goals.length > 0 ||
    data.debts.length > 0;
  if (!hasData) return null;
  return {
    month,
    balanceActualMinor: data.summary.balanceActualMinor,
    incomeActualMinor: data.summary.incomeActualMinor,
    expenseActualMinor: data.summary.expenseActualMinor,
    savingsRatePercent: data.summary.savingsRatePercent,
    emergencyMonths: data.emergencyFund.monthsOfExpenses,
    subscriptionAlerts: data.subscriptionAlerts,
    anomalies: data.anomalies,
    recommendations: data.recommendations,
    monthEndBaseMinor: data.monthEndForecast.baseEndingMinor,
    monthEndFirstNegativeDate: data.monthEndForecast.firstNegativeDate,
    overdueBills: data.bills
      .filter((bill) => bill.active && bill.nextDueDate < asOf)
      .map((bill) => ({
        id: bill.id,
        title: bill.title,
        amountMinor: bill.amountMinor,
        nextDueDate: bill.nextDueDate,
      })),
  };
}

export type HouseholdContextData = NonNullable<
  Awaited<ReturnType<typeof loadHouseholdAgentContext>>
>;

export async function setBudgetPlan(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    month: string;
    category: string;
    plannedMinor: number;
  },
) {
  const category = assertCategory(input.category);
  if (!Number.isInteger(input.plannedMinor) || input.plannedMinor < 0) {
    throw new HouseholdError(400, "Plan musi być nieujemną kwotą w groszach.");
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into household_budget_plans
         (organization_id, month, category, planned_minor, created_by)
       values ($1, $2::date, $3, $4, $5)
       on conflict (organization_id, month, category)
       do update set planned_minor = excluded.planned_minor, updated_at = now()
       returning *`,
      [
        input.organizationId,
        `${input.month}-01`,
        category,
        input.plannedMinor,
        input.actorUserId,
      ],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "household.plan_set", (rows[0] as Row).id as string,
      { month: input.month, category });
    return { category, plannedMinor: input.plannedMinor, month: input.month };
  });
}

export async function addHouseholdEntry(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    kind: string;
    category: string;
    amountMinor: number;
    entryDate: string;
    title: string;
    documentId: string | null;
  },
) {
  if (input.kind !== "income" && input.kind !== "expense") {
    throw new HouseholdError(400, "Rodzaj wpisu musi być income albo expense.");
  }
  const category =
    input.kind === "income" ? "income" : assertCategory(input.category);
  if (input.kind === "expense" && category === "income") {
    throw new HouseholdError(400, "Wydatek nie może mieć kategorii dochodów.");
  }
  assertPositiveMinor(input.amountMinor, "Kwota wpisu");
  if (!input.title.trim()) throw new HouseholdError(400, "Tytuł wpisu jest wymagany.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.entryDate)) {
    throw new HouseholdError(400, "Data wpisu musi mieć format RRRR-MM-DD.");
  }
  return inTransaction(pool, async (client) => {
    if (input.documentId) {
      const doc = await client.query(
        `select id from documents where id = $1 and organization_id = $2`,
        [input.documentId, input.organizationId],
      );
      if (doc.rowCount === 0) {
        throw new HouseholdError(404, "Nie znaleziono dokumentu dowodowego w tej organizacji.");
      }
    }
    const { rows } = await client.query(
      `insert into household_entries
         (organization_id, kind, category, amount_minor, entry_date, title,
          source, document_id, category_source, created_by)
       values ($1,$2,$3,$4,$5,$6,'manual',$7,'manual',$8)
       returning *`,
      [
        input.organizationId, input.kind, category, input.amountMinor,
        input.entryDate, input.title.trim(), input.documentId, input.actorUserId,
      ],
    );
    const entry = mapEntry(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.entry_add", entry.id, { kind: entry.kind, category });
    return entry;
  });
}

/**
 * Import bank transactions of a month into household entries through
 * the existing banking pipeline data. Learned category rules win over
 * built-in keywords. Idempotent: a transaction already imported is
 * skipped (unique index), never double counted.
 */
export async function importBankTransactions(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; month: string },
) {
  return inTransaction(pool, async (client) => {
    const rules = await client.query(
      `select match_value, category from household_category_rules
        where organization_id = $1`,
      [input.organizationId],
    );
    const learned = (rules.rows as Row[]).map((row) => ({
      matchValue: row.match_value as string,
      category: row.category as HouseholdCategory,
    }));
    const transactions = await client.query(
      `select t.id, t.booking_date::text as booking_date, t.amount_minor,
              t.counterparty_name, t.title
         from bank_transactions t
        where t.organization_id = $1 and t.currency = 'PLN'
          and t.booking_date >= $2::date
          and t.booking_date < $2::date + interval '1 month'
          and t.category <> 'own_transfer'
          and not exists (
            select 1 from household_entries e
             where e.bank_transaction_id = t.id)
        order by t.booking_date`,
      [input.organizationId, `${input.month}-01`],
    );
    let imported = 0;
    for (const row of transactions.rows as Row[]) {
      const amountMinor = Number(row.amount_minor);
      const counterpartyName = (row.counterparty_name as string | null) ?? null;
      const title = (row.title as string) || counterpartyName || "Transakcja bankowa";
      let categorized = categorizeHouseholdTransaction({
        counterpartyName,
        title,
        amountMinor,
      });
      let categorySource = "builtin";
      if (categorized.kind === "expense") {
        const haystack = normalizeHouseholdKey(`${counterpartyName ?? ""} ${title}`);
        const rule = learned.find(
          (candidate) =>
            candidate.matchValue !== "" && haystack.includes(candidate.matchValue),
        );
        if (rule) {
          categorized = { kind: "expense", category: rule.category };
          categorySource = "learned-rule";
        }
      }
      const inserted = await client.query(
        `insert into household_entries
           (organization_id, kind, category, amount_minor, entry_date, title,
            source, bank_transaction_id, category_source, created_by)
         values ($1,$2,$3,$4,$5,$6,'bank',$7,$8,$9)
         on conflict (bank_transaction_id) where bank_transaction_id is not null
         do nothing
         returning id`,
        [
          input.organizationId, categorized.kind, categorized.category,
          Math.abs(amountMinor), row.booking_date, title, row.id,
          categorySource, input.actorUserId,
        ],
      );
      imported += inserted.rowCount ?? 0;
    }
    await audit(client, input.organizationId, input.actorUserId,
      "household.bank_import", input.organizationId,
      { month: input.month, imported: String(imported) });
    return { month: input.month, imported };
  });
}

/** User correction: recategorize an entry and learn a rule from it. */
export async function correctEntryCategory(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    entryId: string;
    category: string;
  },
) {
  const category = assertCategory(input.category);
  if (category === "income") {
    throw new HouseholdError(400, "Korekta kategorii dotyczy wydatków.");
  }
  return inTransaction(pool, async (client) => {
    const existing = await client.query(
      `select * from household_entries where id = $1 and organization_id = $2`,
      [input.entryId, input.organizationId],
    );
    if (existing.rowCount === 0) {
      throw new HouseholdError(404, "Nie znaleziono wpisu budżetu w tej organizacji.");
    }
    const row = existing.rows[0] as Row;
    if (row.kind !== "expense") {
      throw new HouseholdError(400, "Korekta kategorii dotyczy wydatków.");
    }
    const { rows } = await client.query(
      `update household_entries
          set category = $3, category_source = 'user', updated_at = now()
        where id = $1 and organization_id = $2
        returning *`,
      [input.entryId, input.organizationId, category],
    );
    const matchValue = normalizeHouseholdKey(row.title as string);
    if (matchValue) {
      await client.query(
        `insert into household_category_rules
           (organization_id, match_value, category, created_by)
         values ($1,$2,$3,$4)
         on conflict (organization_id, match_value)
         do update set category = excluded.category,
                       evidence_count = household_category_rules.evidence_count + 1,
                       updated_at = now()`,
        [input.organizationId, matchValue, category, input.actorUserId],
      );
    }
    const entry = mapEntry(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.entry_recategorize", entry.id, { category });
    return entry;
  });
}

export async function addBill(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    title: string;
    payee: string | null;
    category: string;
    amountMinor: number;
    nextDueDate: string;
    recurrence: string;
  },
) {
  const category = assertCategory(input.category);
  if (category === "income") {
    throw new HouseholdError(400, "Rachunek nie może mieć kategorii dochodów.");
  }
  assertPositiveMinor(input.amountMinor, "Kwota rachunku");
  if (!input.title.trim()) throw new HouseholdError(400, "Tytuł rachunku jest wymagany.");
  if (!["monthly", "quarterly", "yearly"].includes(input.recurrence)) {
    throw new HouseholdError(400, "Nieznana cykliczność rachunku.");
  }
  const recurrence = input.recurrence as HouseholdRecurrence;
  return inTransaction(pool, async (client) => {
    const existing = await client.query(
      `select * from household_bills where organization_id = $1 and active`,
      [input.organizationId],
    );
    const duplicateId = findDuplicateBill(
      {
        title: input.title,
        payee: input.payee,
        amountMinor: input.amountMinor,
        nextDueDate: input.nextDueDate,
        recurrence,
      },
      (existing.rows as Row[]).map(mapBill),
    );
    if (duplicateId) {
      throw new HouseholdError(
        409,
        "Wykryto możliwy duplikat rachunku: aktywny rachunek o tym samym tytule/odbiorcy, kwocie i terminie już istnieje.",
      );
    }
    const { rows } = await client.query(
      `insert into household_bills
         (organization_id, title, payee, category, amount_minor,
          next_due_date, recurrence, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [
        input.organizationId, input.title.trim(), input.payee, category,
        input.amountMinor, input.nextDueDate, recurrence, input.actorUserId,
      ],
    );
    const bill = mapBill(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.bill_add", bill.id, { category });
    return bill;
  });
}

/** Mark a bill paid: creates the expense entry and rolls the due date. */
export async function payBill(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; billId: string; paidDate: string },
) {
  return inTransaction(pool, async (client) => {
    const existing = await client.query(
      `select * from household_bills where id = $1 and organization_id = $2`,
      [input.billId, input.organizationId],
    );
    if (existing.rowCount === 0) {
      throw new HouseholdError(404, "Nie znaleziono rachunku w tej organizacji.");
    }
    const bill = mapBill(existing.rows[0] as Row);
    if (!bill.active) throw new HouseholdError(400, "Rachunek jest nieaktywny.");
    const entryResult = await client.query(
      `insert into household_entries
         (organization_id, kind, category, amount_minor, entry_date, title,
          source, category_source, created_by)
       values ($1,'expense',$2,$3,$4,$5,'manual','manual',$6) returning *`,
      [
        input.organizationId, bill.category, bill.amountMinor,
        input.paidDate, bill.title, input.actorUserId,
      ],
    );
    const nextDueDate = rollDueDate(bill.nextDueDate, bill.recurrence);
    const { rows } = await client.query(
      `update household_bills
          set last_paid_date = $3, next_due_date = $4, updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [input.billId, input.organizationId, input.paidDate, nextDueDate],
    );
    await audit(client, input.organizationId, input.actorUserId,
      "household.bill_paid", bill.id, { nextDueDate });
    return { bill: mapBill(rows[0] as Row), entry: mapEntry(entryResult.rows[0] as Row) };
  });
}

export async function addSubscription(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    name: string;
    amountMinor: number;
    period: string;
    nextRenewalDate: string;
  },
) {
  assertPositiveMinor(input.amountMinor, "Kwota subskrypcji");
  if (!input.name.trim()) throw new HouseholdError(400, "Nazwa subskrypcji jest wymagana.");
  if (input.period !== "monthly" && input.period !== "yearly") {
    throw new HouseholdError(400, "Okres subskrypcji musi być monthly albo yearly.");
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into household_subscriptions
         (organization_id, name, amount_minor, period, next_renewal_date, created_by)
       values ($1,$2,$3,$4,$5,$6) returning *`,
      [
        input.organizationId, input.name.trim(), input.amountMinor,
        input.period, input.nextRenewalDate, input.actorUserId,
      ],
    );
    const subscription = mapSubscription(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.subscription_add", subscription.id, {});
    return subscription;
  });
}

/** Price change keeps the previous amount so the increase alert has evidence. */
export async function updateSubscriptionPrice(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    subscriptionId: string;
    amountMinor: number;
    nextRenewalDate: string | null;
  },
) {
  assertPositiveMinor(input.amountMinor, "Kwota subskrypcji");
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update household_subscriptions
          set previous_amount_minor = amount_minor,
              amount_minor = $3,
              next_renewal_date = coalesce($4::date, next_renewal_date),
              updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [
        input.subscriptionId, input.organizationId, input.amountMinor,
        input.nextRenewalDate,
      ],
    );
    if (rows.length === 0) {
      throw new HouseholdError(404, "Nie znaleziono subskrypcji w tej organizacji.");
    }
    const subscription = mapSubscription(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.subscription_price", subscription.id, {});
    return subscription;
  });
}

export async function cancelSubscription(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; subscriptionId: string },
) {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update household_subscriptions set status = 'cancelled', updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [input.subscriptionId, input.organizationId],
    );
    if (rows.length === 0) {
      throw new HouseholdError(404, "Nie znaleziono subskrypcji w tej organizacji.");
    }
    const subscription = mapSubscription(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.subscription_cancel", subscription.id, {});
    return subscription;
  });
}

export async function addGoal(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    name: string;
    kind: string;
    targetMinor: number;
    currentMinor: number;
    deadline: string | null;
  },
) {
  assertPositiveMinor(input.targetMinor, "Cel oszczędnościowy");
  if (!Number.isInteger(input.currentMinor) || input.currentMinor < 0) {
    throw new HouseholdError(400, "Stan celu musi być nieujemną kwotą w groszach.");
  }
  if (input.kind !== "savings" && input.kind !== "emergency") {
    throw new HouseholdError(400, "Rodzaj celu musi być savings albo emergency.");
  }
  if (!input.name.trim()) throw new HouseholdError(400, "Nazwa celu jest wymagana.");
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into household_goals
         (organization_id, name, kind, target_minor, current_minor, deadline, created_by)
       values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [
        input.organizationId, input.name.trim(), input.kind,
        input.targetMinor, input.currentMinor, input.deadline, input.actorUserId,
      ],
    );
    const goal = mapGoal(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.goal_add", goal.id, { kind: goal.kind });
    return goal;
  });
}

export async function contributeGoal(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    goalId: string;
    amountMinor: number;
  },
) {
  assertPositiveMinor(input.amountMinor, "Wpłata na cel");
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update household_goals
          set current_minor = current_minor + $3, updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [input.goalId, input.organizationId, input.amountMinor],
    );
    if (rows.length === 0) {
      throw new HouseholdError(404, "Nie znaleziono celu w tej organizacji.");
    }
    const goal = mapGoal(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.goal_contribute", goal.id, {});
    return goal;
  });
}

export async function addDebt(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    name: string;
    lender: string | null;
    balanceMinor: number;
    installmentMinor: number;
    dueDay: number;
    interestRateBps: number | null;
    endDate: string | null;
  },
) {
  if (!Number.isInteger(input.balanceMinor) || input.balanceMinor < 0) {
    throw new HouseholdError(400, "Saldo zobowiązania musi być nieujemną kwotą w groszach.");
  }
  assertPositiveMinor(input.installmentMinor, "Rata zobowiązania");
  if (!Number.isInteger(input.dueDay) || input.dueDay < 1 || input.dueDay > 28) {
    throw new HouseholdError(400, "Dzień raty musi być z zakresu 1–28.");
  }
  if (!input.name.trim()) throw new HouseholdError(400, "Nazwa zobowiązania jest wymagana.");
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into household_debts
         (organization_id, name, lender, balance_minor, installment_minor,
          due_day, interest_rate_bps, end_date, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [
        input.organizationId, input.name.trim(), input.lender,
        input.balanceMinor, input.installmentMinor, input.dueDay,
        input.interestRateBps, input.endDate, input.actorUserId,
      ],
    );
    const debt = mapDebt(rows[0] as Row);
    await audit(client, input.organizationId, input.actorUserId,
      "household.debt_add", debt.id, {});
    return debt;
  });
}

/** Paying an installment lowers the balance and records the expense. */
export async function payDebtInstallment(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; debtId: string; paidDate: string },
) {
  return inTransaction(pool, async (client) => {
    const existing = await client.query(
      `select * from household_debts where id = $1 and organization_id = $2`,
      [input.debtId, input.organizationId],
    );
    if (existing.rowCount === 0) {
      throw new HouseholdError(404, "Nie znaleziono zobowiązania w tej organizacji.");
    }
    const debt = mapDebt(existing.rows[0] as Row);
    if (debt.status !== "active") {
      throw new HouseholdError(400, "Zobowiązanie jest już spłacone.");
    }
    const paidMinor = Math.min(debt.installmentMinor, debt.balanceMinor);
    const newBalance = debt.balanceMinor - paidMinor;
    const { rows } = await client.query(
      `update household_debts
          set balance_minor = $3,
              status = case when $3 = 0 then 'paid' else 'active' end,
              updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [input.debtId, input.organizationId, newBalance],
    );
    if (paidMinor > 0) {
      await client.query(
        `insert into household_entries
           (organization_id, kind, category, amount_minor, entry_date, title,
            source, category_source, created_by)
         values ($1,'expense','installments',$2,$3,$4,'manual','manual',$5)`,
        [
          input.organizationId, paidMinor, input.paidDate,
          `Rata: ${debt.name}`, input.actorUserId,
        ],
      );
    }
    await audit(client, input.organizationId, input.actorUserId,
      "household.debt_installment", debt.id, { balanceMinor: String(newBalance) });
    return { debt: mapDebt(rows[0] as Row), paidMinor };
  });
}
