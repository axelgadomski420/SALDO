/**
 * SALDO REPORTS — Autonomous Reporting foundation.
 *
 * Deterministic financial reports over confirmed organization data:
 * simplified profit & loss, simplified balance sheet, cash flow, cost
 * structure, receivables/payables aging with DSO/DPO, period comparison
 * and a 12-month series. Pure functions: the server loads rows, this
 * module aggregates. Every section carries its source and completeness;
 * missing data is an explicit null plus a note, never a zero pretending
 * to be a result.
 *
 * This is a management report, NOT a financial statement under the Polish
 * Accounting Act (ustawa o rachunkowości). The balance sheet balances by
 * construction through an explicitly labelled equity/balancing line.
 *
 * Money is integer grosze. Dates are YYYY-MM-DD strings.
 */
import { agingBuckets, toCsv, groszeToZloty, type AgingBucket } from "./accounting.ts";
import {
  currencyExposure,
  normalizeCurrency,
  type CurrencyCode,
  type CurrencyExposureItem,
} from "./currencies.ts";
import { escapeHtml, zl } from "./briefing.ts";
import type { OrganizationKind, TaxRegime } from "./organizations.ts";
import { addDays, diffDays } from "./twin.ts";

export const REPORT_DISCLAIMER =
  "Raport zarządczy SALDO — nie jest sprawozdaniem finansowym w rozumieniu ustawy o rachunkowości. Pozycje pochodzą z danych organizacji wskazanych jako źródło każdej sekcji; kwoty podatkowe są szacunkami Tax Engine, nie deklaracjami.";

export interface ReportPeriod {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly days: number;
}

export interface ReportAccountInput {
  readonly code: string;
  readonly name: string;
  readonly kind: string;
}

export interface ReportJournalLineInput {
  readonly date: string;
  readonly accountCode: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
}

export interface ReportSalesInvoiceInput {
  readonly documentType?: string;
  readonly correctedNumber?: string | null;
  readonly number: string;
  readonly date: string;
  readonly dueDate: string;
  readonly buyerName: string;
  readonly buyerNip: string | null;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  readonly status: string;
  readonly paidMinor: number;
  readonly currency?: string;
  readonly openOriginalMinor?: number;
  /** Income revenue (advance 0, settlement full net); default netMinor. */
  readonly revenueMinor?: number;
}

export interface ReportPurchaseInvoiceInput {
  readonly documentType?: string;
  readonly originalEvidenceId?: string | null;
  readonly number: string | null;
  readonly date: string;
  readonly dueDate: string | null;
  readonly sellerName: string | null;
  readonly sellerNip: string | null;
  readonly netMinor: number | null;
  readonly vatMinor: number | null;
  readonly grossMinor: number | null;
  readonly paidMinor: number;
  readonly evidenceId: string | null;
  readonly currency?: string | null;
  readonly openOriginalMinor?: number;
  /** Income cost (advance paid 0, settlement full net); default netMinor. */
  readonly costMinor?: number | null;
}

export interface ReportBankAccountInput {
  readonly currency: string;
  readonly balanceMinor: number | null;
}

export interface ReportTransactionInput {
  readonly date: string;
  readonly amountMinor: number;
  readonly category: string;
  readonly counterpartyName: string | null;
}

export interface ReportTaxInput {
  /** Estimated VAT to pay for the report period; null = not a VAT payer / unknown. */
  readonly vatPayableMinor: number | null;
  readonly vatExcessMinor: number;
  readonly complete: boolean;
  readonly warnings: readonly string[];
  /** Estimated accrued public-law obligations (PIT/CIT/ZUS) at period end. */
  readonly obligationsEstimatedMinor: number | null;
}

export interface ReportInput {
  readonly organizationKind: OrganizationKind;
  readonly taxRegime: TaxRegime;
  readonly period: ReportPeriod;
  readonly generatedAt: string;
  readonly accounts: readonly ReportAccountInput[];
  /** Posted journal lines from the monthly-series start through period end. */
  readonly journalLines: readonly ReportJournalLineInput[];
  readonly salesInvoices: readonly ReportSalesInvoiceInput[];
  readonly purchaseInvoices: readonly ReportPurchaseInvoiceInput[];
  readonly bankAccounts: readonly ReportBankAccountInput[];
  readonly transactions: readonly ReportTransactionInput[];
  readonly tax: ReportTaxInput;
  readonly pendingProposals: number;
  readonly unpostedDocuments: number;
  /** Grant Firewall restricted cash (NGO); 0 for other kinds. */
  readonly grantRestrictedMinor: number;
  readonly baseCurrency?: CurrencyCode;
  readonly fxRates?: ReadonlyMap<
    CurrencyCode,
    { rateMicro: number; rateDate: string; tableNo: string | null }
  >;
  readonly unvaluedForeignCount?: number;
  /** Net book value of fixed assets from the register; null = no register data. */
  readonly fixedAssetsNetMinor?: number | null;
  /** Inventory register value (FIFO/average); null = no register data. */
  readonly inventoryMinor?: number | null;
  /** Labour cost from approved payroll runs in the period (informational;
   * the P&L itself comes from booked journal lines 404/405). */
  readonly payrollCost?: {
    readonly grossMinor: number;
    readonly employerCostMinor: number;
    readonly employees: number;
    readonly runsApproved: number;
  } | null;
}

export interface ReportLine {
  readonly key: string;
  readonly label: string;
  readonly amountMinor: number | null;
  readonly source: string;
}

export interface ProfitAndLoss {
  readonly source: "ledger" | "documents" | "none";
  readonly sourceLabel: string;
  readonly revenueLines: readonly ReportLine[];
  readonly costLines: readonly ReportLine[];
  readonly totalRevenueMinor: number | null;
  readonly totalCostsMinor: number | null;
  /** Revenue − direct costs (711/731) when the ledger separates them. */
  readonly grossProfitMinor: number | null;
  /** Operating result before income tax. */
  readonly operatingResultMinor: number | null;
  readonly marginPercent: number | null;
  readonly kpir: {
    readonly revenueMinor: number;
    readonly costsMinor: number;
    readonly incomeMinor: number;
    readonly sourceLabel: string;
  } | null;
  readonly completeness: readonly string[];
}

export interface BalanceSheet {
  readonly asOf: string;
  readonly assets: readonly ReportLine[];
  readonly liabilities: readonly ReportLine[];
  readonly totalAssetsMinor: number | null;
  readonly totalLiabilitiesMinor: number | null;
  /** Assets − liabilities; the explicit balancing line. */
  readonly equityBalancingMinor: number | null;
  readonly totalLiabilitiesAndEquityMinor: number | null;
  readonly balanced: boolean;
  readonly cash: {
    readonly totalMinor: number | null;
    readonly restrictedMinor: number;
    readonly freeMinor: number | null;
    readonly source: string;
  };
  readonly completeness: readonly string[];
}

export interface CashFlow {
  readonly source: "bank-transactions" | "none";
  readonly inflowMinor: number | null;
  readonly outflowMinor: number | null;
  readonly netMinor: number | null;
  readonly openingMinor: number | null;
  readonly closingMinor: number | null;
  readonly byCategory: readonly {
    readonly category: string;
    readonly inflowMinor: number;
    readonly outflowMinor: number;
    readonly netMinor: number;
  }[];
  readonly completeness: readonly string[];
}

export interface CostStructure {
  readonly byCostLine: readonly {
    readonly key: string;
    readonly label: string;
    readonly amountMinor: number;
    readonly sharePercent: number | null;
    readonly classification: "fixed" | "variable" | "unclassified";
  }[];
  readonly topCounterparties: readonly {
    readonly name: string;
    readonly amountMinor: number;
    readonly sharePercent: number | null;
  }[];
  readonly concentrationTop1Percent: number | null;
  readonly concentrationTop3Percent: number | null;
  readonly fixedMinor: number;
  readonly variableMinor: number;
  readonly unclassifiedMinor: number;
  readonly breakEven: {
    readonly revenueMinor: number | null;
    readonly assumptions: readonly string[];
  };
  readonly completeness: readonly string[];
}

export interface ReceivablesPayables {
  readonly receivables: {
    readonly totalOpenMinor: number;
    readonly overdueMinor: number;
    readonly aging: readonly AgingBucket[];
    readonly dsoDays: number | null;
  };
  readonly payables: {
    readonly totalOpenMinor: number;
    readonly overdueMinor: number;
    readonly aging: readonly AgingBucket[];
    readonly dpoDays: number | null;
  };
  readonly completeness: readonly string[];
}

export interface MonthlyPoint {
  readonly month: string;
  readonly revenueMinor: number;
  readonly costsMinor: number;
  readonly resultMinor: number;
}

export interface PeriodComparison {
  readonly previousPeriod: ReportPeriod;
  readonly revenueDeltaMinor: number | null;
  readonly revenueDeltaPercent: number | null;
  readonly costsDeltaMinor: number | null;
  readonly costsDeltaPercent: number | null;
  readonly resultDeltaMinor: number | null;
  readonly marginDeltaPp: number | null;
  readonly previous: {
    readonly totalRevenueMinor: number | null;
    readonly totalCostsMinor: number | null;
    readonly operatingResultMinor: number | null;
    readonly marginPercent: number | null;
  };
}

export interface FinancialReport {
  readonly kind: "summary" | "monthly";
  readonly period: ReportPeriod;
  readonly currency: CurrencyCode;
  readonly currencyExposure: readonly CurrencyExposureItem[];
  readonly unvaluedForeignCount: number;
  readonly generatedAt: string;
  readonly disclaimer: string;
  readonly completeness: {
    readonly complete: boolean;
    readonly notes: readonly string[];
    readonly pendingProposals: number;
    readonly unpostedDocuments: number;
  };
  readonly profitAndLoss: ProfitAndLoss;
  readonly balanceSheet: BalanceSheet;
  readonly cashFlow: CashFlow;
  readonly costStructure: CostStructure;
  readonly receivablesPayables: ReceivablesPayables;
  readonly payroll: {
    readonly grossMinor: number;
    readonly employerCostMinor: number;
    readonly employees: number;
    readonly runsApproved: number;
    readonly shareOfCostsPercent: number | null;
    readonly source: string;
  } | null;
  readonly monthlySeries: readonly MonthlyPoint[];
  readonly comparison: PeriodComparison;
}

/* ------------------------------- Periods ------------------------------- */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidReportDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function periodLabel(from: string, to: string): string {
  if (from.slice(0, 7) === to.slice(0, 7) && from.endsWith("-01")) {
    const [year, month] = from.split("-").map(Number) as [number, number];
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (to === `${from.slice(0, 7)}-${String(lastDay).padStart(2, "0")}`) {
      return from.slice(0, 7);
    }
  }
  return `${from} – ${to}`;
}

export function makePeriod(from: string, to: string): ReportPeriod {
  return { from, to, label: periodLabel(from, to), days: diffDays(from, to) + 1 };
}

/**
 * Validate a requested period. Bounds keep a single report computable and
 * honest: at most 366 days, from ≤ to, and the end at most 31 days ahead
 * (the current month may be reported before it closes; the future part
 * simply has no data yet).
 */
export function validateReportPeriod(
  from: unknown,
  to: unknown,
  today: string,
): { ok: true; period: ReportPeriod } | { ok: false; error: string } {
  if (typeof from !== "string" || typeof to !== "string" || !isValidReportDate(from) || !isValidReportDate(to)) {
    return { ok: false, error: "Podaj okres raportu jako daty RRRR-MM-DD (from, to)." };
  }
  if (from > to) return { ok: false, error: "Początek okresu nie może być po jego końcu." };
  if (diffDays(from, to) > 365) {
    return { ok: false, error: "Okres raportu może obejmować najwyżej 366 dni." };
  }
  if (to > addDays(today, 31)) {
    return {
      ok: false,
      error: "Okres raportu nie może kończyć się dalej niż miesiąc w przyszłości.",
    };
  }
  return { ok: true, period: makePeriod(from, to) };
}

/** The period of the same length immediately before the given one. */
export function previousPeriod(period: ReportPeriod): ReportPeriod {
  const to = addDays(period.from, -1);
  const from = addDays(to, -(period.days - 1));
  return makePeriod(from, to);
}

/** First day of the month `offset` months before the month containing date. */
export function monthStart(date: string, offset = 0): string {
  const [year, month] = date.split("-").map(Number) as [number, number];
  const shifted = new Date(Date.UTC(year, month - 1 - offset, 1));
  return shifted.toISOString().slice(0, 10);
}

export function monthEnd(date: string): string {
  const [year, month] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/**
 * The monthly autonomous report covers the previous calendar month
 * relative to a local date. Generation is idempotent per period, so a
 * cron poked late still produces exactly one report for that month.
 */
export function monthlyReportPeriod(localDate: string): ReportPeriod {
  const from = monthStart(localDate, 1);
  return makePeriod(from, monthEnd(from));
}

/* ------------------------------ P&L core ------------------------------- */

const DIRECT_COST_CODES = new Set(["711", "731"]);
const FIXED_COST_CODES = new Set(["403", "404", "405", "406", "550"]);
const VARIABLE_COST_CODES = new Set(["330", "401", "500", "711", "731"]);

export function classifyCostAccount(
  code: string,
): "fixed" | "variable" | "unclassified" {
  if (FIXED_COST_CODES.has(code)) return "fixed";
  if (VARIABLE_COST_CODES.has(code)) return "variable";
  return "unclassified";
}

interface PlTotals {
  source: ProfitAndLoss["source"];
  revenueLines: ReportLine[];
  costLines: ReportLine[];
  totalRevenueMinor: number | null;
  totalCostsMinor: number | null;
  grossProfitMinor: number | null;
  operatingResultMinor: number | null;
  marginPercent: number | null;
}

function percent(part: number, whole: number): number | null {
  if (whole === 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

function plForPeriod(input: ReportInput, period: ReportPeriod): PlTotals {
  const accountByCode = new Map(input.accounts.map((a) => [a.code, a]));
  const lines = input.journalLines.filter(
    (l) => l.date >= period.from && l.date <= period.to,
  );
  const revenueByAccount = new Map<string, number>();
  const costByAccount = new Map<string, number>();
  for (const line of lines) {
    const account = accountByCode.get(line.accountCode);
    if (!account) continue;
    if (account.kind === "revenue") {
      revenueByAccount.set(
        line.accountCode,
        (revenueByAccount.get(line.accountCode) ?? 0) +
          line.creditMinor -
          line.debitMinor,
      );
    } else if (account.kind === "expense") {
      costByAccount.set(
        line.accountCode,
        (costByAccount.get(line.accountCode) ?? 0) +
          line.debitMinor -
          line.creditMinor,
      );
    }
  }
  const hasLedger =
    revenueByAccount.size > 0 || costByAccount.size > 0;

  if (hasLedger) {
    const revenueLines: ReportLine[] = [...revenueByAccount.entries()]
      .filter(([, amount]) => amount !== 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, amountMinor]) => ({
        key: code,
        label: `${code} ${accountByCode.get(code)?.name ?? ""}`.trim(),
        amountMinor,
        source: "zaksięgowane wpisy księgowe",
      }));
    const costLines: ReportLine[] = [...costByAccount.entries()]
      .filter(([, amount]) => amount !== 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, amountMinor]) => ({
        key: code,
        label: `${code} ${accountByCode.get(code)?.name ?? ""}`.trim(),
        amountMinor,
        source: "zaksięgowane wpisy księgowe",
      }));
    const totalRevenueMinor = revenueLines.reduce(
      (s, l) => s + (l.amountMinor ?? 0),
      0,
    );
    const totalCostsMinor = costLines.reduce(
      (s, l) => s + (l.amountMinor ?? 0),
      0,
    );
    const directCosts = costLines
      .filter((l) => DIRECT_COST_CODES.has(l.key))
      .reduce((s, l) => s + (l.amountMinor ?? 0), 0);
    const operatingResultMinor = totalRevenueMinor - totalCostsMinor;
    return {
      source: "ledger",
      revenueLines,
      costLines,
      totalRevenueMinor,
      totalCostsMinor,
      grossProfitMinor:
        directCosts !== 0 ? totalRevenueMinor - directCosts : null,
      operatingResultMinor,
      marginPercent:
        totalRevenueMinor > 0
          ? percent(operatingResultMinor, totalRevenueMinor)
          : null,
    };
  }

  // Document fallback, explicitly labelled: issued sales invoices and
  // confirmed purchase invoices of the period. Never mixed silently with
  // the ledger.
  const sales = input.salesInvoices.filter(
    (i) =>
      i.date >= period.from &&
      i.date <= period.to &&
      ["sent", "accepted", "needs_reconciliation", "draft", "imported", "issued_offline"].includes(i.status),
  );
  const purchases = input.purchaseInvoices.filter(
    (p) => p.date >= period.from && p.date <= period.to && p.netMinor !== null,
  );
  if (sales.length === 0 && purchases.length === 0) {
    return {
      source: "none",
      revenueLines: [],
      costLines: [],
      totalRevenueMinor: null,
      totalCostsMinor: null,
      grossProfitMinor: null,
      operatingResultMinor: null,
      marginPercent: null,
    };
  }
  const totalRevenueMinor = sales.reduce(
    (s, i) => s + (i.revenueMinor ?? i.netMinor), 0,
  );
  const totalCostsMinor = purchases.reduce(
    (s, p) => s + (p.costMinor ?? p.netMinor ?? 0), 0,
  );
  const operatingResultMinor = totalRevenueMinor - totalCostsMinor;
  return {
    source: "documents",
    revenueLines:
      sales.length > 0
        ? [
            {
              key: "sales-invoices",
              label: `Przychody z faktur sprzedażowych (${sales.length})`,
              amountMinor: totalRevenueMinor,
              source: "faktury sprzedażowe (niezaksięgowane) — fallback",
            },
          ]
        : [],
    costLines:
      purchases.length > 0
        ? [
            {
              key: "purchase-invoices",
              label: `Koszty z faktur zakupowych (${purchases.length})`,
              amountMinor: totalCostsMinor,
              source: "potwierdzone faktury zakupowe (niezaksięgowane) — fallback",
            },
          ]
        : [],
    totalRevenueMinor,
    totalCostsMinor,
    grossProfitMinor: null,
    operatingResultMinor,
    marginPercent:
      totalRevenueMinor > 0 ? percent(operatingResultMinor, totalRevenueMinor) : null,
  };
}

/* ------------------------------ Balance -------------------------------- */

function ledgerBalances(
  input: ReportInput,
  asOf: string,
): Map<string, number> {
  const balances = new Map<string, number>();
  for (const line of input.journalLines) {
    if (line.date > asOf) continue;
    balances.set(
      line.accountCode,
      (balances.get(line.accountCode) ?? 0) +
        line.debitMinor -
        line.creditMinor,
    );
  }
  return balances;
}

function openReceivableItems(input: ReportInput, asOf: string) {
  const correctionByRoot = new Map<string, number>();
  for (const i of input.salesInvoices) {
    if (i.documentType !== "correction" || !i.correctedNumber) continue;
    if (!["accepted", "issued_offline", "imported"].includes(i.status)) continue;
    if (i.date > asOf) continue;
    correctionByRoot.set(
      i.correctedNumber,
      (correctionByRoot.get(i.correctedNumber) ?? 0) + i.grossMinor,
    );
  }
  return input.salesInvoices
    .filter(
      (i) =>
        i.documentType !== "correction" &&
        i.documentType !== "advance" &&
        i.date <= asOf &&
        ["sent", "accepted", "needs_reconciliation", "imported"].includes(i.status),
    )
    .map((i) => ({
      counterpartyName: i.buyerName,
      counterpartyNip: i.buyerNip,
      number: i.number,
      dueDate: i.dueDate,
      openMinor: i.grossMinor + (correctionByRoot.get(i.number) ?? 0) - i.paidMinor,
    }))
    .filter((i) => i.openMinor > 0);
}

function openPayableItems(input: ReportInput, asOf: string) {
  const correctionByOriginal = new Map<string, number>();
  for (const p of input.purchaseInvoices) {
    if (p.documentType !== "correction" || !p.originalEvidenceId) continue;
    if (p.date > asOf) continue;
    correctionByOriginal.set(
      p.originalEvidenceId,
      (correctionByOriginal.get(p.originalEvidenceId) ?? 0) + (p.grossMinor ?? 0),
    );
  }
  return input.purchaseInvoices
    .filter((p) => p.documentType !== "correction" && p.documentType !== "advance" && p.date <= asOf && p.grossMinor !== null)
    .map((p) => ({
      counterpartyName: p.sellerName ?? "Dostawca",
      counterpartyNip: p.sellerNip,
      number: p.number ?? p.evidenceId ?? "—",
      dueDate: p.dueDate ?? p.date,
      openMinor:
        (p.grossMinor ?? 0) +
        (p.evidenceId ? (correctionByOriginal.get(p.evidenceId) ?? 0) : 0) -
        p.paidMinor,
    }))
    .filter((i) => i.openMinor > 0);
}

function buildBalanceSheet(input: ReportInput): BalanceSheet {
  const asOf = input.period.to;
  const balances = ledgerBalances(input, asOf);
  const completeness: string[] = [];

  const plnAccounts = input.bankAccounts.filter((a) => a.currency === "PLN");
  const knownBalances = input.bankAccounts.filter((a) => {
    if (a.balanceMinor === null) return false;
    if (a.currency === "PLN") return true;
    const code = normalizeCurrency(a.currency);
    return Boolean(code && input.fxRates?.get(code));
  });
  const unvaluedAccounts = input.bankAccounts.filter(
    (a) => a.balanceMinor !== null && a.currency !== "PLN" && !knownBalances.includes(a),
  );
  if (unvaluedAccounts.length > 0) {
    completeness.push(
      `${unvaluedAccounts.length} rachunków walutowych bez kursu NBP — gotówka PLN bez ich wyceny (jawny brak wyceny).`,
    );
  }
  let cashTotal: number | null = null;
  let cashSource = "brak danych o saldzie rachunku";
  if (knownBalances.length > 0) {
    cashTotal = knownBalances.reduce((sum, a) => {
      const balance = a.balanceMinor ?? 0;
      if (a.currency === "PLN") return sum + balance;
      const code = normalizeCurrency(a.currency);
      const rate = code ? input.fxRates?.get(code) : undefined;
      return sum + (rate ? Math.round((balance * rate.rateMicro) / 1_000_000) : 0);
    }, 0);
    cashSource = `salda rachunków bankowych (${knownBalances.length} z ${input.bankAccounts.length}); waluty obce po ostatnim kursie NBP`;
    const knownPln = knownBalances.filter((a) => a.currency === "PLN").length;
    if (knownPln < plnAccounts.length) {
      completeness.push(
        `Saldo znane dla ${knownPln} z ${plnAccounts.length} rachunków PLN — gotówka może być zaniżona.`,
      );
    }
  } else {
    const ledgerCash =
      (balances.get("130") ?? 0) + (balances.get("100") ?? 0);
    const hasLedgerCash =
      balances.has("130") || balances.has("100");
    if (hasLedgerCash) {
      cashTotal = ledgerCash;
      cashSource = "saldo kont 130/100 z zaksięgowanych wpisów (brak salda z banku)";
      completeness.push(
        "Gotówka z ksiąg, nie z banku — wpłaty/wypłaty niezaksięgowane nie są uwzględnione.",
      );
    } else {
      completeness.push("Brak salda rachunku i wpisów gotówkowych — gotówka nieznana.");
    }
  }
  const restricted = Math.max(0, input.grantRestrictedMinor);
  const freeCash = cashTotal === null ? null : cashTotal - restricted;

  const receivables = openReceivableItems(input, asOf);
  const receivablesMinor = receivables.reduce((s, i) => s + i.openMinor, 0);
  const payables = openPayableItems(input, asOf);
  const payablesMinor = payables.reduce((s, i) => s + i.openMinor, 0);

  // Other ledger assets/liabilities, excluding the components already
  // represented operationally above (cash 100/130, receivables 200,
  // payables 201, VAT 221/222) to avoid double counting.
  const accountByCode = new Map(input.accounts.map((a) => [a.code, a]));
  let otherAssets = 0;
  let otherLiabilities = 0;
  for (const [code, balance] of balances) {
    if (["100", "130", "200", "201", "221", "222", "010", "020", "070", "300", "310", "330", "600"].includes(code)) continue;
    const account = accountByCode.get(code);
    if (!account) continue;
    if (account.kind === "asset" && balance > 0) otherAssets += balance;
    if (
      (account.kind === "liability" || account.kind === "equity") &&
      balance < 0
    ) {
      otherLiabilities += -balance;
    }
    if (account.kind === "settlement" && balance > 0) otherAssets += balance;
    if (account.kind === "settlement" && balance < 0) {
      otherLiabilities += -balance;
    }
  }

  const assets: ReportLine[] = [
    {
      key: "cash",
      label:
        restricted > 0
          ? `Gotówka (w tym zastrzeżona projektowo ${zl(restricted)})`
          : "Gotówka",
      amountMinor: cashTotal,
      source: cashSource,
    },
    {
      key: "receivables",
      label: "Należności od odbiorców (otwarte)",
      amountMinor: receivablesMinor,
      source: "faktury sprzedażowe minus potwierdzone wpływy",
    },
    {
      key: "vat-receivable",
      label: "VAT naliczony do odliczenia / nadwyżka VAT",
      amountMinor: input.tax.vatExcessMinor,
      source: "szacunek Tax Engine za okres raportu",
    },
    {
      key: "inventory",
      label: "Zapasy (towary i materiały)",
      amountMinor: input.inventoryMinor ?? 0,
      source: "ewidencja magazynowa SALDO, wycena FIFO albo średnia ważona",
    },
    {
      key: "fixed-assets",
      label: "Środki trwałe i wartości niematerialne (netto)",
      amountMinor: input.fixedAssetsNetMinor ?? 0,
      source: "ewidencja środków trwałych SALDO, wartość bilansowa netto",
    },
    {
      key: "other-assets",
      label: "Pozostałe aktywa z ksiąg",
      amountMinor: otherAssets,
      source: "salda kont aktywnych i rozrachunkowych (Wn), poza pozycjami powyżej",
    },
  ];
  const liabilities: ReportLine[] = [
    {
      key: "payables",
      label: "Zobowiązania wobec dostawców (otwarte)",
      amountMinor: payablesMinor,
      source: "potwierdzone faktury zakupowe minus potwierdzone płatności",
    },
    {
      key: "vat-payable",
      label: "VAT do zapłaty (szacunek)",
      amountMinor: input.tax.vatPayableMinor,
      source: "szacunek Tax Engine za okres raportu",
    },
    {
      key: "public-law",
      label: "Zobowiązania publicznoprawne PIT/CIT/ZUS (szacunek)",
      amountMinor: input.tax.obligationsEstimatedMinor,
      source: "niewykonane obowiązki Tax Engine do końca okresu (szacunki)",
    },
    {
      key: "other-liabilities",
      label: "Pozostałe pasywa z ksiąg",
      amountMinor: otherLiabilities,
      source: "salda kont pasywnych i rozrachunkowych (Ma), poza pozycjami powyżej",
    },
  ];

  if (!input.tax.complete) {
    completeness.push(
      "Szacunki podatkowe niekompletne — zobowiązania podatkowe mogą być zaniżone.",
    );
  }
  if (input.tax.obligationsEstimatedMinor === null) {
    completeness.push(
      "Brak szacunków zobowiązań PIT/CIT/ZUS (nie wygenerowano obowiązków lub brak kwot).",
    );
  }

  const sumKnown = (lines: readonly ReportLine[]): number | null =>
    lines.some((l) => l.amountMinor === null)
      ? null
      : lines.reduce((s, l) => s + (l.amountMinor ?? 0), 0);
  const totalAssetsMinor = sumKnown(assets);
  const totalLiabilitiesMinor = sumKnown(liabilities);
  const equityBalancingMinor =
    totalAssetsMinor === null || totalLiabilitiesMinor === null
      ? null
      : totalAssetsMinor - totalLiabilitiesMinor;
  const totalLiabilitiesAndEquityMinor =
    totalLiabilitiesMinor === null || equityBalancingMinor === null
      ? null
      : totalLiabilitiesMinor + equityBalancingMinor;

  return {
    asOf,
    assets,
    liabilities,
    totalAssetsMinor,
    totalLiabilitiesMinor,
    equityBalancingMinor,
    totalLiabilitiesAndEquityMinor,
    balanced:
      totalAssetsMinor !== null &&
      totalAssetsMinor === totalLiabilitiesAndEquityMinor,
    cash: {
      totalMinor: cashTotal,
      restrictedMinor: restricted,
      freeMinor: freeCash,
      source: cashSource,
    },
    completeness,
  };
}

/* ------------------------------ Cash flow ------------------------------ */

function buildCashFlow(input: ReportInput, closingMinor: number | null): CashFlow {
  const period = input.period;
  const txs = input.transactions.filter(
    (t) => t.date >= period.from && t.date <= period.to,
  );
  if (txs.length === 0) {
    return {
      source: "none",
      inflowMinor: null,
      outflowMinor: null,
      netMinor: null,
      openingMinor: null,
      closingMinor,
      byCategory: [],
      completeness: [
        "Brak transakcji bankowych w okresie — przepływ nieznany (nie zero).",
      ],
    };
  }
  let inflow = 0;
  let outflow = 0;
  const byCategoryMap = new Map<
    string,
    { inflowMinor: number; outflowMinor: number }
  >();
  for (const tx of txs) {
    const entry = byCategoryMap.get(tx.category) ?? {
      inflowMinor: 0,
      outflowMinor: 0,
    };
    if (tx.amountMinor > 0) {
      inflow += tx.amountMinor;
      entry.inflowMinor += tx.amountMinor;
    } else {
      outflow += -tx.amountMinor;
      entry.outflowMinor += -tx.amountMinor;
    }
    byCategoryMap.set(tx.category, entry);
  }
  return {
    source: "bank-transactions",
    inflowMinor: inflow,
    outflowMinor: outflow,
    netMinor: inflow - outflow,
    // Opening balance is only known with balance history, which SALDO
    // does not store yet — report it as unknown instead of deriving it
    // from a possibly incomplete transaction set.
    openingMinor: null,
    closingMinor,
    byCategory: [...byCategoryMap.entries()]
      .map(([category, v]) => ({
        category,
        inflowMinor: v.inflowMinor,
        outflowMinor: v.outflowMinor,
        netMinor: v.inflowMinor - v.outflowMinor,
      }))
      .sort((a, b) => b.outflowMinor - a.outflowMinor),
    completeness: [
      "Przepływ z transakcji bankowych okresu; saldo początkowe nieznane (brak historii sald), saldo końcowe to bieżąca gotówka z bilansu.",
    ],
  };
}

/* --------------------------- Cost structure ---------------------------- */

function buildCostStructure(
  input: ReportInput,
  pl: PlTotals,
): CostStructure {
  const completeness: string[] = [];
  const totalCosts = pl.totalCostsMinor ?? 0;
  const byCostLine = pl.costLines.map((line) => ({
    key: line.key,
    label: line.label,
    amountMinor: line.amountMinor ?? 0,
    sharePercent:
      totalCosts > 0 ? percent(line.amountMinor ?? 0, totalCosts) : null,
    classification:
      pl.source === "ledger"
        ? classifyCostAccount(line.key)
        : ("unclassified" as const),
  }));
  if (pl.source === "documents") {
    completeness.push(
      "Koszty z dokumentów bez podziału na konta — klasyfikacja stałe/zmienne niedostępna do czasu dekretacji.",
    );
  }

  // Top counterparties by purchase cost in the period.
  const byCounterparty = new Map<string, number>();
  for (const purchase of input.purchaseInvoices) {
    if (
      purchase.date < input.period.from ||
      purchase.date > input.period.to ||
      purchase.netMinor === null
    ) {
      continue;
    }
    const name = purchase.sellerName ?? "Dostawca (brak nazwy)";
    byCounterparty.set(name, (byCounterparty.get(name) ?? 0) + purchase.netMinor);
  }
  const purchaseTotal = [...byCounterparty.values()].reduce((s, v) => s + v, 0);
  const topCounterparties = [...byCounterparty.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, amountMinor]) => ({
      name,
      amountMinor,
      sharePercent: purchaseTotal > 0 ? percent(amountMinor, purchaseTotal) : null,
    }));
  const sortedShares = [...byCounterparty.values()].sort((a, b) => b - a);
  const concentration = (count: number): number | null =>
    purchaseTotal > 0 && sortedShares.length > 0
      ? percent(
          sortedShares.slice(0, count).reduce((s, v) => s + v, 0),
          purchaseTotal,
        )
      : null;

  const fixedMinor = byCostLine
    .filter((l) => l.classification === "fixed")
    .reduce((s, l) => s + l.amountMinor, 0);
  const variableMinor = byCostLine
    .filter((l) => l.classification === "variable")
    .reduce((s, l) => s + l.amountMinor, 0);
  const unclassifiedMinor = byCostLine
    .filter((l) => l.classification === "unclassified")
    .reduce((s, l) => s + l.amountMinor, 0);

  // Break-even: fixed costs divided by the contribution margin ratio
  // (revenue − variable costs) / revenue. Explicit assumptions; null
  // when the margin ratio is not positive or data is missing.
  const assumptions = [
    "Koszty stałe wg klasyfikacji kont (403/404/405/406/550), zmienne (330/401/500/711/731); pozostałe poza obliczeniem.",
    "Marża kontrybucji = (przychody − koszty zmienne) / przychody z tego samego okresu.",
    "Szacunek zarządczy — nie uwzględnia sezonowości ani kosztów nieklasyfikowanych.",
  ];
  let breakEvenRevenue: number | null = null;
  if (
    pl.totalRevenueMinor !== null &&
    pl.totalRevenueMinor > 0 &&
    fixedMinor > 0
  ) {
    const contributionRatio =
      (pl.totalRevenueMinor - variableMinor) / pl.totalRevenueMinor;
    if (contributionRatio > 0) {
      breakEvenRevenue = Math.round(fixedMinor / contributionRatio);
    }
  }
  if (breakEvenRevenue === null) {
    completeness.push(
      "Próg rentowności niedostępny: brak kosztów stałych z ksiąg albo niedodatnia marża kontrybucji.",
    );
  }

  return {
    byCostLine: [...byCostLine].sort((a, b) => b.amountMinor - a.amountMinor),
    topCounterparties,
    concentrationTop1Percent: concentration(1),
    concentrationTop3Percent: concentration(3),
    fixedMinor,
    variableMinor,
    unclassifiedMinor,
    breakEven: { revenueMinor: breakEvenRevenue, assumptions },
    completeness,
  };
}

/* ------------------------- Receivables/payables ------------------------ */

function buildReceivablesPayables(
  input: ReportInput,
  pl: PlTotals,
): ReceivablesPayables {
  const asOf = input.period.to;
  const receivables = openReceivableItems(input, asOf);
  const payables = openPayableItems(input, asOf);
  const receivablesTotal = receivables.reduce((s, i) => s + i.openMinor, 0);
  const payablesTotal = payables.reduce((s, i) => s + i.openMinor, 0);
  const overdue = (items: readonly { dueDate: string; openMinor: number }[]) =>
    items
      .filter((i) => i.dueDate < asOf)
      .reduce((s, i) => s + i.openMinor, 0);

  const purchaseCosts = input.purchaseInvoices
    .filter(
      (p) =>
        p.date >= input.period.from &&
        p.date <= input.period.to &&
        p.netMinor !== null,
    )
    .reduce((s, p) => s + (p.netMinor ?? 0), 0);

  const dsoDays =
    pl.totalRevenueMinor !== null && pl.totalRevenueMinor > 0
      ? Math.round((receivablesTotal / pl.totalRevenueMinor) * input.period.days)
      : null;
  const dpoDays =
    purchaseCosts > 0
      ? Math.round((payablesTotal / purchaseCosts) * input.period.days)
      : null;

  const completeness: string[] = [];
  if (dsoDays === null) {
    completeness.push("DSO niedostępne: brak przychodów w okresie.");
  }
  if (dpoDays === null) {
    completeness.push("DPO niedostępne: brak kosztów zakupowych w okresie.");
  }
  completeness.push(
    "Termin zobowiązań dostawców z ekstrakcji faktury; gdy go brak, data faktury (przybliżenie).",
  );

  return {
    receivables: {
      totalOpenMinor: receivablesTotal,
      overdueMinor: overdue(receivables),
      aging: agingBuckets(receivables, asOf),
      dsoDays,
    },
    payables: {
      totalOpenMinor: payablesTotal,
      overdueMinor: overdue(payables),
      aging: agingBuckets(payables, asOf),
      dpoDays,
    },
    completeness,
  };
}

/* ------------------------------ Monthly -------------------------------- */

function buildMonthlySeries(input: ReportInput): MonthlyPoint[] {
  const points: MonthlyPoint[] = [];
  for (let offset = 11; offset >= 0; offset -= 1) {
    const from = monthStart(input.period.to, offset);
    const to = monthEnd(from);
    const pl = plForPeriod(input, makePeriod(from, to));
    points.push({
      month: from.slice(0, 7),
      revenueMinor: pl.totalRevenueMinor ?? 0,
      costsMinor: pl.totalCostsMinor ?? 0,
      resultMinor: pl.operatingResultMinor ?? 0,
    });
  }
  return points;
}

/* ------------------------------ Assembly ------------------------------- */

export function buildFinancialReport(
  input: ReportInput,
  kind: "summary" | "monthly" = "summary",
): FinancialReport {
  const pl = plForPeriod(input, input.period);
  const prevPeriod = previousPeriod(input.period);
  const prevPl = plForPeriod(input, prevPeriod);
  const balanceSheet = buildBalanceSheet(input);
  const cashFlow = buildCashFlow(input, balanceSheet.cash.totalMinor);
  const costStructure = buildCostStructure(input, pl);
  const receivablesPayables = buildReceivablesPayables(input, pl);

  const plCompleteness: string[] = [];
  if (pl.source === "ledger") {
    plCompleteness.push(
      "Przychody i koszty wyłącznie z zaksięgowanych wpisów okresu.",
    );
  } else if (pl.source === "documents") {
    plCompleteness.push(
      "Brak zaksięgowanych wpisów w okresie — rachunek wyników z dokumentów źródłowych (fallback), zaksięguj propozycje dekretacji, aby raport opierał się na księgach.",
    );
  } else {
    plCompleteness.push(
      "Brak zaksięgowanych wpisów i dokumentów w okresie — wynik nieznany.",
    );
  }
  if (input.pendingProposals > 0) {
    plCompleteness.push(
      `${input.pendingProposals} propozycji dekretacji oczekuje na zatwierdzenie — koszty/przychody mogą być niepełne.`,
    );
  }
  if (input.unpostedDocuments > 0) {
    plCompleteness.push(
      `${input.unpostedDocuments} potwierdzonych dokumentów zakupowych bez dekretacji.`,
    );
  }

  const delta = (current: number | null, previous: number | null) =>
    current === null || previous === null ? null : current - previous;
  const deltaPercent = (current: number | null, previous: number | null) =>
    current === null || previous === null || previous === 0
      ? null
      : percent(current - previous, Math.abs(previous));

  const notes = [
    ...plCompleteness,
    ...balanceSheet.completeness,
    ...cashFlow.completeness,
    ...input.tax.warnings,
  ];

  const exposureItems: {
    currency: CurrencyCode;
    receivableMinor?: number;
    payableMinor?: number;
    cashMinor?: number;
  }[] = [];
  for (const account of input.bankAccounts) {
    const code = normalizeCurrency(account.currency);
    if (code && account.balanceMinor !== null) {
      exposureItems.push({ currency: code, cashMinor: account.balanceMinor });
    }
  }
  for (const invoice of input.salesInvoices) {
    const code = normalizeCurrency(invoice.currency ?? "PLN");
    if (code && (invoice.openOriginalMinor ?? 0) > 0) {
      exposureItems.push({
        currency: code,
        receivableMinor: invoice.openOriginalMinor ?? 0,
      });
    }
  }
  for (const invoice of input.purchaseInvoices) {
    const code = normalizeCurrency(invoice.currency ?? "PLN");
    if (code && (invoice.openOriginalMinor ?? 0) > 0) {
      exposureItems.push({
        currency: code,
        payableMinor: invoice.openOriginalMinor ?? 0,
      });
    }
  }
  const exposure = currencyExposure(exposureItems, input.fxRates ?? new Map());
  if ((input.unvaluedForeignCount ?? 0) > 0) {
    notes.push(
      `${input.unvaluedForeignCount} faktur walutowych bez kursu NBP pominięto w kwotach PLN — jawny brak wyceny.`,
    );
  }
  return {
    kind,
    period: input.period,
    currency: input.baseCurrency ?? "PLN",
    currencyExposure: exposure,
    unvaluedForeignCount: input.unvaluedForeignCount ?? 0,
    generatedAt: input.generatedAt,
    disclaimer: REPORT_DISCLAIMER,
    completeness: {
      complete:
        pl.source === "ledger" &&
        input.pendingProposals === 0 &&
        input.unpostedDocuments === 0 &&
        input.tax.complete &&
        balanceSheet.totalAssetsMinor !== null,
      notes,
      pendingProposals: input.pendingProposals,
      unpostedDocuments: input.unpostedDocuments,
    },
    profitAndLoss: {
      source: pl.source,
      sourceLabel:
        pl.source === "ledger"
          ? "zaksięgowane wpisy księgowe"
          : pl.source === "documents"
            ? "dokumenty źródłowe (fallback — brak zaksięgowanych wpisów)"
            : "brak danych",
      revenueLines: pl.revenueLines,
      costLines: pl.costLines,
      totalRevenueMinor: pl.totalRevenueMinor,
      totalCostsMinor: pl.totalCostsMinor,
      grossProfitMinor: pl.grossProfitMinor,
      operatingResultMinor: pl.operatingResultMinor,
      marginPercent: pl.marginPercent,
      kpir:
        input.organizationKind === "jdg" &&
        pl.totalRevenueMinor !== null &&
        pl.totalCostsMinor !== null
          ? {
              revenueMinor: pl.totalRevenueMinor,
              costsMinor: pl.totalCostsMinor,
              incomeMinor: pl.totalRevenueMinor - pl.totalCostsMinor,
              sourceLabel:
                pl.source === "ledger"
                  ? "KPiR z zaksięgowanych wpisów"
                  : "KPiR z dokumentów źródłowych (fallback)",
            }
          : null,
      completeness: plCompleteness,
    },
    balanceSheet,
    payroll: input.payrollCost
      ? {
          ...input.payrollCost,
          shareOfCostsPercent:
            pl.totalCostsMinor && pl.totalCostsMinor > 0
              ? percent(input.payrollCost.employerCostMinor, pl.totalCostsMinor)
              : null,
          source:
            "zatwierdzone listy płac okresu; rachunek wyników ujmuje koszt pracy z zaksięgowanych wpisów 404/405 (bez podwójnego liczenia)",
        }
      : null,
    cashFlow,
    costStructure,
    receivablesPayables,
    monthlySeries: buildMonthlySeries(input),
    comparison: {
      previousPeriod: prevPeriod,
      revenueDeltaMinor: delta(pl.totalRevenueMinor, prevPl.totalRevenueMinor),
      revenueDeltaPercent: deltaPercent(
        pl.totalRevenueMinor,
        prevPl.totalRevenueMinor,
      ),
      costsDeltaMinor: delta(pl.totalCostsMinor, prevPl.totalCostsMinor),
      costsDeltaPercent: deltaPercent(pl.totalCostsMinor, prevPl.totalCostsMinor),
      resultDeltaMinor: delta(
        pl.operatingResultMinor,
        prevPl.operatingResultMinor,
      ),
      marginDeltaPp:
        pl.marginPercent === null || prevPl.marginPercent === null
          ? null
          : Math.round((pl.marginPercent - prevPl.marginPercent) * 10) / 10,
      previous: {
        totalRevenueMinor: prevPl.totalRevenueMinor,
        totalCostsMinor: prevPl.totalCostsMinor,
        operatingResultMinor: prevPl.operatingResultMinor,
        marginPercent: prevPl.marginPercent,
      },
    },
  };
}

/* ------------------------------ Exports -------------------------------- */

function amountCell(minor: number | null): number | string {
  return minor === null ? "brak danych" : groszeToZloty(minor);
}

export function renderReportCsv(
  report: FinancialReport,
  organizationName: string,
): string {
  const rows: (string | number | null)[][] = [
    ["SALDO — raport finansowy (zarządczy)", organizationName],
    ["Okres", report.period.label],
    ["Od", report.period.from],
    ["Do", report.period.to],
    ["Waluta", report.currency],
    ["Wygenerowano", report.generatedAt],
    ["Źródło rachunku wyników", report.profitAndLoss.sourceLabel],
    ["Kompletność", report.completeness.complete ? "pełna" : "niepełna"],
    [],
    ["RACHUNEK WYNIKÓW (uproszczony)", "Kwota (zł)", "Źródło"],
    ...report.profitAndLoss.revenueLines.map((l) => [
      l.label,
      amountCell(l.amountMinor),
      l.source,
    ]),
    ["Przychody razem", amountCell(report.profitAndLoss.totalRevenueMinor), ""],
    ...report.profitAndLoss.costLines.map((l) => [
      l.label,
      amountCell(l.amountMinor),
      l.source,
    ]),
    ["Koszty razem", amountCell(report.profitAndLoss.totalCostsMinor), ""],
    [
      "Wynik operacyjny (przed podatkiem dochodowym)",
      amountCell(report.profitAndLoss.operatingResultMinor),
      "",
    ],
    [
      "Marża operacyjna (%)",
      report.profitAndLoss.marginPercent === null
        ? "brak danych"
        : report.profitAndLoss.marginPercent,
      "",
    ],
    [],
    ["BILANS UPROSZCZONY na dzień", report.balanceSheet.asOf, "Źródło"],
    ...report.balanceSheet.assets.map((l) => [
      `Aktywa: ${l.label}`,
      amountCell(l.amountMinor),
      l.source,
    ]),
    ["Aktywa razem", amountCell(report.balanceSheet.totalAssetsMinor), ""],
    ...report.balanceSheet.liabilities.map((l) => [
      `Pasywa: ${l.label}`,
      amountCell(l.amountMinor),
      l.source,
    ]),
    [
      "Kapitał / wynik skumulowany (pozycja wyrównująca — nie sprawozdanie finansowe)",
      amountCell(report.balanceSheet.equityBalancingMinor),
      "różnica aktywów i zobowiązań",
    ],
    [
      "Pasywa razem",
      amountCell(report.balanceSheet.totalLiabilitiesAndEquityMinor),
      "",
    ],
    [],
    ["PRZEPŁYWY PIENIĘŻNE", "Kwota (zł)", ""],
    ["Wpływy", amountCell(report.cashFlow.inflowMinor), report.cashFlow.source],
    ["Obciążenia", amountCell(report.cashFlow.outflowMinor), ""],
    ["Przepływ netto", amountCell(report.cashFlow.netMinor), ""],
    ["Saldo początkowe", amountCell(report.cashFlow.openingMinor), ""],
    ["Saldo końcowe (gotówka)", amountCell(report.cashFlow.closingMinor), ""],
    ...report.cashFlow.byCategory.map((c) => [
      `Kategoria: ${c.category}`,
      groszeToZloty(c.netMinor),
      `wpływy ${groszeToZloty(c.inflowMinor)} / obciążenia ${groszeToZloty(c.outflowMinor)}`,
    ]),
    [],
    ["NALEŻNOŚCI I ZOBOWIĄZANIA", "Kwota (zł)", ""],
    [
      "Należności otwarte",
      groszeToZloty(report.receivablesPayables.receivables.totalOpenMinor),
      `DSO: ${report.receivablesPayables.receivables.dsoDays ?? "brak danych"} dni`,
    ],
    [
      "Zobowiązania otwarte",
      groszeToZloty(report.receivablesPayables.payables.totalOpenMinor),
      `DPO: ${report.receivablesPayables.payables.dpoDays ?? "brak danych"} dni`,
    ],
    [],
    ["SERIA MIESIĘCZNA (12 mies.)", "Przychody (zł)", "Koszty (zł)", "Wynik (zł)"],
    ...report.monthlySeries.map((p) => [
      p.month,
      groszeToZloty(p.revenueMinor),
      groszeToZloty(p.costsMinor),
      groszeToZloty(p.resultMinor),
    ]),
    [],
    ["Uwagi o kompletności", ""],
    ...report.completeness.notes.map((note) => [note, ""]),
    [report.disclaimer, ""],
  ];
  return toCsv(["Pozycja", "Wartość", "Źródło / uwaga"], rows);
}

export function renderReportHtml(
  report: FinancialReport,
  organizationName: string,
): string {
  const money = (minor: number | null) =>
    minor === null ? "brak danych" : escapeHtml(zl(minor));
  const sectionRows = (lines: readonly ReportLine[]) =>
    lines
      .map(
        (l) =>
          `<tr><td>${escapeHtml(l.label)}</td><td class="num">${money(l.amountMinor)}</td><td>${escapeHtml(l.source)}</td></tr>`,
      )
      .join("");
  const monthlyRows = report.monthlySeries
    .map(
      (p) =>
        `<tr><td>${escapeHtml(p.month)}</td><td class="num">${money(p.revenueMinor)}</td><td class="num">${money(p.costsMinor)}</td><td class="num">${money(p.resultMinor)}</td></tr>`,
    )
    .join("");
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8">
<title>Raport finansowy SALDO — ${escapeHtml(organizationName)} (${escapeHtml(report.period.label)})</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:40px;color:#14181f}
h1{font-size:22px} h2{font-size:16px;margin-top:28px}
table{border-collapse:collapse;width:100%;margin:8px 0}
th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;font-size:13px}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.total{font-weight:700}.note{color:#555;font-size:12px}
@media print{body{margin:16px}}
</style></head><body>
<h1>Raport finansowy SALDO — ${escapeHtml(organizationName)}</h1>
<p>Okres: <strong>${escapeHtml(report.period.label)}</strong> (${escapeHtml(report.period.from)} – ${escapeHtml(report.period.to)}), waluta ${escapeHtml(report.currency)}. Wygenerowano ${escapeHtml(report.generatedAt)}.</p>
<p class="note">Źródło rachunku wyników: ${escapeHtml(report.profitAndLoss.sourceLabel)}. Kompletność: ${report.completeness.complete ? "pełna" : "niepełna — patrz uwagi na końcu"}.</p>
<h2>Rachunek wyników (uproszczony)</h2>
<table><tr><th>Pozycja</th><th class="num">Kwota</th><th>Źródło</th></tr>
${sectionRows(report.profitAndLoss.revenueLines)}
<tr class="total"><td>Przychody razem</td><td class="num">${money(report.profitAndLoss.totalRevenueMinor)}</td><td></td></tr>
${sectionRows(report.profitAndLoss.costLines)}
<tr class="total"><td>Koszty razem</td><td class="num">${money(report.profitAndLoss.totalCostsMinor)}</td><td></td></tr>
<tr class="total"><td>Wynik operacyjny (przed podatkiem dochodowym)</td><td class="num">${money(report.profitAndLoss.operatingResultMinor)}</td><td>marża ${report.profitAndLoss.marginPercent === null ? "brak danych" : `${report.profitAndLoss.marginPercent}%`}</td></tr>
</table>
<h2>Bilans uproszczony na ${escapeHtml(report.balanceSheet.asOf)}</h2>
<table><tr><th>Pozycja</th><th class="num">Kwota</th><th>Źródło</th></tr>
${sectionRows(report.balanceSheet.assets)}
<tr class="total"><td>Aktywa razem</td><td class="num">${money(report.balanceSheet.totalAssetsMinor)}</td><td></td></tr>
${sectionRows(report.balanceSheet.liabilities)}
<tr><td>Kapitał / wynik skumulowany (pozycja wyrównująca — nie sprawozdanie finansowe)</td><td class="num">${money(report.balanceSheet.equityBalancingMinor)}</td><td>różnica aktywów i zobowiązań</td></tr>
<tr class="total"><td>Pasywa razem</td><td class="num">${money(report.balanceSheet.totalLiabilitiesAndEquityMinor)}</td><td></td></tr>
</table>
<h2>Przepływy pieniężne</h2>
<table><tr><th>Pozycja</th><th class="num">Kwota</th><th></th></tr>
<tr><td>Wpływy</td><td class="num">${money(report.cashFlow.inflowMinor)}</td><td></td></tr>
<tr><td>Obciążenia</td><td class="num">${money(report.cashFlow.outflowMinor)}</td><td></td></tr>
<tr class="total"><td>Przepływ netto</td><td class="num">${money(report.cashFlow.netMinor)}</td><td></td></tr>
<tr><td>Saldo końcowe (gotówka)</td><td class="num">${money(report.cashFlow.closingMinor)}</td><td></td></tr>
</table>
<h2>Należności i zobowiązania</h2>
<p>Należności otwarte: ${money(report.receivablesPayables.receivables.totalOpenMinor)} (DSO ${report.receivablesPayables.receivables.dsoDays ?? "brak danych"} dni). Zobowiązania otwarte: ${money(report.receivablesPayables.payables.totalOpenMinor)} (DPO ${report.receivablesPayables.payables.dpoDays ?? "brak danych"} dni).</p>
<h2>Ekspozycja walutowa</h2>
<table><tr><th>Waluta</th><th class="num">Gotówka</th><th class="num">Należności</th><th class="num">Zobowiązania</th><th class="num">Netto</th><th>Kurs NBP / data</th><th class="num">Netto PLN</th></tr>
${report.currencyExposure.map((row) => `<tr><td>${escapeHtml(row.currency)}</td><td class="num">${groszeToZloty(row.cashMinor)}</td><td class="num">${groszeToZloty(row.receivableMinor)}</td><td class="num">${groszeToZloty(row.payableMinor)}</td><td class="num">${groszeToZloty(row.netMinor)}</td><td>${row.rateMicro === null ? "brak kursu — brak wyceny" : `${(row.rateMicro / 1_000_000).toFixed(6)} / ${escapeHtml(row.rateDate ?? "")}`}</td><td class="num">${row.netPlnMinor === null ? "brak wyceny" : money(row.netPlnMinor)}</td></tr>`).join("")}
</table>
<h2>Seria miesięczna (12 miesięcy)</h2>
<table><tr><th>Miesiąc</th><th class="num">Przychody</th><th class="num">Koszty</th><th class="num">Wynik</th></tr>
${monthlyRows}
</table>
<h2>Uwagi o kompletności</h2>
<ul>${report.completeness.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>
<p class="note">${escapeHtml(report.disclaimer)} Eksport PDF: wydrukuj tę stronę do PDF z przeglądarki.</p>
</body></html>`;
}
