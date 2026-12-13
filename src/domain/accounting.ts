/**
 * SALDO ACCOUNTING — chart of accounts templates and deterministic
 * register aggregations (VAT registers, KPiR, trial balance, receivables
 * aging). Pure functions: every number here is computed from confirmed
 * source data passed in, never estimated by a model.
 *
 * Account codes are shared between the full chart (księgi rachunkowe,
 * zespoły 0–8) and the simplified JDG evidence set, so one posting-rule
 * set serves every organization kind; only the seeded chart differs.
 */
import type { OrganizationKind, TaxRegime } from "./organizations.ts";

export type AccountKind =
  | "asset"
  | "liability"
  | "equity"
  | "revenue"
  | "expense"
  | "settlement";

export interface AccountTemplate {
  readonly code: string;
  readonly name: string;
  readonly kind: AccountKind;
}

/** Core accounts every posting rule may reference. */
export const CORE_ACCOUNTS = {
  cash: "100",
  bank: "130",
  receivables: "200",
  payables: "201",
  publicLaw: "220",
  vatOutput: "221",
  vatInput: "222",
  incomeTax: "223",
  zus: "224",
  employees: "230",
  otherSettlements: "240",
  advancesReceived: "241",
  advancesPaid: "242",
  purchaseSettlement: "300",
  cogs: "731",
  goods: "330",
  materials: "401",
  externalServices: "402",
  taxesAndFees: "403",
  payroll: "404",
  socialInsurance: "405",
  bankFees: "406",
  otherCosts: "409",
  revenue: "700",
} as const;

const FULL_CHART: readonly AccountTemplate[] = [
  // Zespół 0 — majątek trwały
  { code: "010", name: "Środki trwałe", kind: "asset" },
  { code: "020", name: "Wartości niematerialne i prawne", kind: "asset" },
  { code: "070", name: "Umorzenie środków trwałych", kind: "asset" },
  { code: "080", name: "Środki trwałe w budowie", kind: "asset" },
  // Zespół 1 — środki pieniężne i rachunki bankowe
  { code: CORE_ACCOUNTS.cash, name: "Kasa", kind: "asset" },
  { code: CORE_ACCOUNTS.bank, name: "Rachunek bankowy", kind: "asset" },
  { code: "140", name: "Krótkoterminowe aktywa finansowe", kind: "asset" },
  { code: "149", name: "Środki pieniężne w drodze", kind: "asset" },
  // Zespół 2 — rozrachunki i roszczenia
  { code: CORE_ACCOUNTS.receivables, name: "Rozrachunki z odbiorcami", kind: "settlement" },
  { code: CORE_ACCOUNTS.payables, name: "Rozrachunki z dostawcami", kind: "settlement" },
  { code: CORE_ACCOUNTS.publicLaw, name: "Rozrachunki publicznoprawne", kind: "settlement" },
  { code: CORE_ACCOUNTS.vatOutput, name: "VAT należny", kind: "liability" },
  { code: CORE_ACCOUNTS.vatInput, name: "VAT naliczony", kind: "asset" },
  { code: CORE_ACCOUNTS.incomeTax, name: "Podatek dochodowy", kind: "settlement" },
  { code: CORE_ACCOUNTS.zus, name: "Rozrachunki z ZUS", kind: "settlement" },
  { code: "230", name: "Rozrachunki z pracownikami", kind: "settlement" },
  { code: "240", name: "Pozostałe rozrachunki", kind: "settlement" },
  { code: CORE_ACCOUNTS.advancesReceived, name: "Zaliczki otrzymane", kind: "settlement" },
  { code: CORE_ACCOUNTS.advancesPaid, name: "Zaliczki wpłacone", kind: "asset" },
  // Zespół 3 — materiały i towary
  { code: "300", name: "Rozliczenie zakupu", kind: "settlement" },
  { code: "310", name: "Materiały", kind: "asset" },
  { code: CORE_ACCOUNTS.goods, name: "Towary", kind: "asset" },
  // Zespół 4 — koszty według rodzajów
  { code: "400", name: "Amortyzacja", kind: "expense" },
  { code: CORE_ACCOUNTS.materials, name: "Zużycie materiałów i energii", kind: "expense" },
  { code: CORE_ACCOUNTS.externalServices, name: "Usługi obce", kind: "expense" },
  { code: CORE_ACCOUNTS.taxesAndFees, name: "Podatki i opłaty", kind: "expense" },
  { code: CORE_ACCOUNTS.payroll, name: "Wynagrodzenia", kind: "expense" },
  { code: CORE_ACCOUNTS.socialInsurance, name: "Ubezpieczenia społeczne i inne świadczenia", kind: "expense" },
  { code: CORE_ACCOUNTS.bankFees, name: "Usługi bankowe", kind: "expense" },
  { code: CORE_ACCOUNTS.otherCosts, name: "Pozostałe koszty rodzajowe", kind: "expense" },
  { code: "490", name: "Rozliczenie kosztów rodzajowych", kind: "settlement" },
  // Zespół 5 — koszty według typów działalności
  { code: "500", name: "Koszty działalności podstawowej", kind: "expense" },
  { code: "550", name: "Koszty ogólnego zarządu", kind: "expense" },
  // Zespół 6 — produkty i rozliczenia międzyokresowe
  { code: "600", name: "Produkty gotowe", kind: "asset" },
  { code: "640", name: "Rozliczenia międzyokresowe kosztów", kind: "asset" },
  // Zespół 7 — przychody i koszty związane z ich osiągnięciem
  { code: CORE_ACCOUNTS.revenue, name: "Przychody ze sprzedaży", kind: "revenue" },
  { code: "711", name: "Koszt własny sprzedanych produktów", kind: "expense" },
  { code: "730", name: "Sprzedaż towarów", kind: "revenue" },
  { code: "731", name: "Wartość sprzedanych towarów w cenie zakupu", kind: "expense" },
  { code: "750", name: "Przychody finansowe", kind: "revenue" },
  { code: "751", name: "Koszty finansowe", kind: "expense" },
  { code: "760", name: "Pozostałe przychody operacyjne", kind: "revenue" },
  { code: "761", name: "Pozostałe koszty operacyjne", kind: "expense" },
  // Zespół 8 — kapitały, fundusze i wynik finansowy
  { code: "800", name: "Kapitał podstawowy", kind: "equity" },
  { code: "820", name: "Rozliczenie wyniku finansowego", kind: "equity" },
  { code: "860", name: "Wynik finansowy", kind: "equity" },
];

/**
 * Simplified evidence set for JDG on KPiR / ryczałt: the same core codes,
 * without the full-ledger zespoły a sole trader does not keep.
 */
const SIMPLIFIED_CHART: readonly AccountTemplate[] = [
  // Fixed-assets evidence codes shared with the full chart, so JDG
  // depreciation proposals (Wn 400 / Ma 070) book the same way.
  { code: "010", name: "Środki trwałe", kind: "asset" },
  { code: "020", name: "Wartości niematerialne i prawne", kind: "asset" },
  { code: "070", name: "Umorzenie środków trwałych", kind: "asset" },
  { code: "400", name: "Amortyzacja", kind: "expense" },
  { code: "760", name: "Pozostałe przychody operacyjne", kind: "revenue" },
  { code: "761", name: "Pozostałe koszty operacyjne", kind: "expense" },
  { code: CORE_ACCOUNTS.cash, name: "Kasa", kind: "asset" },
  { code: CORE_ACCOUNTS.bank, name: "Rachunek bankowy", kind: "asset" },
  { code: CORE_ACCOUNTS.receivables, name: "Rozrachunki z odbiorcami", kind: "settlement" },
  { code: CORE_ACCOUNTS.payables, name: "Rozrachunki z dostawcami", kind: "settlement" },
  { code: CORE_ACCOUNTS.publicLaw, name: "Rozrachunki publicznoprawne", kind: "settlement" },
  { code: CORE_ACCOUNTS.vatOutput, name: "VAT należny", kind: "liability" },
  { code: CORE_ACCOUNTS.vatInput, name: "VAT naliczony", kind: "asset" },
  { code: CORE_ACCOUNTS.incomeTax, name: "Podatek dochodowy", kind: "settlement" },
  { code: CORE_ACCOUNTS.zus, name: "Rozrachunki z ZUS", kind: "settlement" },
  { code: CORE_ACCOUNTS.employees, name: "Rozrachunki z pracownikami", kind: "settlement" },
  { code: CORE_ACCOUNTS.otherSettlements, name: "Pozostałe rozrachunki", kind: "settlement" },
  { code: CORE_ACCOUNTS.advancesReceived, name: "Zaliczki otrzymane", kind: "settlement" },
  { code: CORE_ACCOUNTS.advancesPaid, name: "Zaliczki wpłacone", kind: "asset" },
  { code: CORE_ACCOUNTS.purchaseSettlement, name: "Rozliczenie zakupu", kind: "settlement" },
  { code: CORE_ACCOUNTS.goods, name: "Towary handlowe i materiały", kind: "asset" },
  { code: CORE_ACCOUNTS.materials, name: "Zużycie materiałów i energii", kind: "expense" },
  { code: CORE_ACCOUNTS.externalServices, name: "Usługi obce", kind: "expense" },
  { code: CORE_ACCOUNTS.taxesAndFees, name: "Podatki i opłaty", kind: "expense" },
  { code: CORE_ACCOUNTS.payroll, name: "Wynagrodzenia", kind: "expense" },
  { code: CORE_ACCOUNTS.socialInsurance, name: "Ubezpieczenia społeczne", kind: "expense" },
  { code: CORE_ACCOUNTS.bankFees, name: "Usługi bankowe", kind: "expense" },
  { code: CORE_ACCOUNTS.otherCosts, name: "Pozostałe koszty", kind: "expense" },
  { code: CORE_ACCOUNTS.revenue, name: "Przychody ze sprzedaży", kind: "revenue" },
  { code: CORE_ACCOUNTS.cogs, name: "Wartość sprzedanych towarów w cenie zakupu", kind: "expense" },
];

export function chartTemplate(
  kind: OrganizationKind,
  taxRegime: TaxRegime,
): readonly AccountTemplate[] {
  return taxRegime === "full-accounting" ? FULL_CHART : SIMPLIFIED_CHART;
}

export function isValidAccountCode(code: string): boolean {
  return /^[0-9][0-9A-Za-z-]{1,11}$/.test(code.trim());
}

/* --------------------------- Trial balance --------------------------- */

export interface LedgerLineInput {
  readonly accountCode: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
}

export interface TrialBalanceRow {
  readonly accountCode: string;
  readonly accountName: string;
  readonly kind: string;
  readonly debitTurnoverMinor: number;
  readonly creditTurnoverMinor: number;
  /** Signed: positive = debit balance (Wn), negative = credit balance (Ma). */
  readonly balanceMinor: number;
}

export interface TrialBalance {
  readonly rows: readonly TrialBalanceRow[];
  readonly totalDebitTurnoverMinor: number;
  readonly totalCreditTurnoverMinor: number;
  readonly totalDebitBalanceMinor: number;
  readonly totalCreditBalanceMinor: number;
  readonly balanced: boolean;
}

/**
 * Zestawienie obrotów i sald. Includes every posted line handed in
 * (reversals included — a reversal plus its original net to zero, which
 * is exactly what the trial balance must show).
 */
export function trialBalance(
  accounts: readonly { code: string; name: string; kind: string }[],
  lines: readonly LedgerLineInput[],
): TrialBalance {
  const byCode = new Map<string, { debit: number; credit: number }>();
  for (const line of lines) {
    const entry = byCode.get(line.accountCode) ?? { debit: 0, credit: 0 };
    entry.debit += line.debitMinor;
    entry.credit += line.creditMinor;
    byCode.set(line.accountCode, entry);
  }
  const nameByCode = new Map(accounts.map((a) => [a.code, a]));
  const codes = new Set([...nameByCode.keys(), ...byCode.keys()]);
  const rows: TrialBalanceRow[] = [...codes]
    .sort()
    .map((code) => {
      const turnover = byCode.get(code) ?? { debit: 0, credit: 0 };
      const account = nameByCode.get(code);
      return {
        accountCode: code,
        accountName: account?.name ?? "(konto spoza planu)",
        kind: account?.kind ?? "settlement",
        debitTurnoverMinor: turnover.debit,
        creditTurnoverMinor: turnover.credit,
        balanceMinor: turnover.debit - turnover.credit,
      };
    })
    .filter((row) => row.debitTurnoverMinor !== 0 || row.creditTurnoverMinor !== 0);

  const totalDebitTurnoverMinor = rows.reduce((s, r) => s + r.debitTurnoverMinor, 0);
  const totalCreditTurnoverMinor = rows.reduce((s, r) => s + r.creditTurnoverMinor, 0);
  const totalDebitBalanceMinor = rows.reduce(
    (s, r) => s + Math.max(0, r.balanceMinor),
    0,
  );
  const totalCreditBalanceMinor = rows.reduce(
    (s, r) => s + Math.max(0, -r.balanceMinor),
    0,
  );
  return {
    rows,
    totalDebitTurnoverMinor,
    totalCreditTurnoverMinor,
    totalDebitBalanceMinor,
    totalCreditBalanceMinor,
    balanced:
      totalDebitTurnoverMinor === totalCreditTurnoverMinor &&
      totalDebitBalanceMinor === totalCreditBalanceMinor,
  };
}

/** Period result from posted lines: revenue (Ma−Wn) − expenses (Wn−Ma). */
export function periodResult(
  accounts: readonly { code: string; kind: string }[],
  lines: readonly LedgerLineInput[],
): { revenueMinor: number; costsMinor: number; resultMinor: number } {
  const kindByCode = new Map(accounts.map((a) => [a.code, a.kind]));
  let revenueMinor = 0;
  let costsMinor = 0;
  for (const line of lines) {
    const kind = kindByCode.get(line.accountCode);
    if (kind === "revenue") revenueMinor += line.creditMinor - line.debitMinor;
    else if (kind === "expense") costsMinor += line.debitMinor - line.creditMinor;
  }
  return { revenueMinor, costsMinor, resultMinor: revenueMinor - costsMinor };
}

/* ---------------------------- VAT registers --------------------------- */

export interface VatRegisterRow {
  readonly date: string;
  readonly number: string;
  readonly counterpartyName: string | null;
  readonly counterpartyNip: string | null;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  readonly source: string;
  readonly evidenceId: string | null;
  /** Income-tax revenue/cost of the row (advances: 0; settlement: full
   * net). KPiR fallback uses this instead of the VAT-register net. */
  readonly revenueMinor?: number;
  readonly costMinor?: number;
}

export interface VatRateTotal {
  readonly rate: string;
  readonly netMinor: number;
  readonly vatMinor: number;
}

export interface VatRegister {
  readonly rows: readonly VatRegisterRow[];
  readonly byRate: readonly VatRateTotal[];
  readonly totalNetMinor: number;
  readonly totalVatMinor: number;
  readonly totalGrossMinor: number;
}

/**
 * Aggregate a VAT register from rows plus per-rate breakdowns. Rows whose
 * breakdown is unknown (single-rate extraction) contribute under their
 * implied rate when net and VAT are both present; otherwise under "inna".
 */
export function aggregateVatRegister(
  rows: readonly VatRegisterRow[],
  breakdowns: readonly {
    readonly rate: string;
    readonly netMinor: number;
    readonly vatMinor: number;
  }[],
): VatRegister {
  const byRateMap = new Map<string, VatRateTotal>();
  for (const item of breakdowns) {
    const current = byRateMap.get(item.rate) ?? {
      rate: item.rate,
      netMinor: 0,
      vatMinor: 0,
    };
    byRateMap.set(item.rate, {
      rate: item.rate,
      netMinor: current.netMinor + item.netMinor,
      vatMinor: current.vatMinor + item.vatMinor,
    });
  }
  const rateOrder = ["23", "8", "5", "0", "zw", "inna"];
  return {
    rows,
    byRate: [...byRateMap.values()].sort(
      (a, b) => rateOrder.indexOf(a.rate) - rateOrder.indexOf(b.rate),
    ),
    totalNetMinor: rows.reduce((s, r) => s + r.netMinor, 0),
    totalVatMinor: rows.reduce((s, r) => s + r.vatMinor, 0),
    totalGrossMinor: rows.reduce((s, r) => s + r.grossMinor, 0),
  };
}

/** Implied VAT rate label from net/VAT when no breakdown is stored. */
export function impliedVatRate(netMinor: number, vatMinor: number): string {
  if (netMinor <= 0) return "inna";
  if (vatMinor === 0) return "0";
  const ratio = vatMinor / netMinor;
  for (const [rate, value] of [
    ["23", 0.23],
    ["8", 0.08],
    ["5", 0.05],
  ] as const) {
    if (Math.abs(ratio - value) < 0.005) return rate;
  }
  return "inna";
}

/* -------------------------------- KPiR -------------------------------- */

export interface KpirRow {
  readonly date: string;
  readonly description: string;
  readonly revenueMinor: number;
  readonly costMinor: number;
  readonly source: string;
}

export interface KpirSummary {
  readonly rows: readonly KpirRow[];
  readonly totalRevenueMinor: number;
  readonly totalCostMinor: number;
  readonly incomeMinor: number;
  /** Where the numbers came from — KPiR must never hide its sources. */
  readonly sources: readonly string[];
}

export function aggregateKpir(
  rows: readonly KpirRow[],
  sources: readonly string[],
): KpirSummary {
  const totalRevenueMinor = rows.reduce((s, r) => s + r.revenueMinor, 0);
  const totalCostMinor = rows.reduce((s, r) => s + r.costMinor, 0);
  return {
    rows: [...rows].sort((a, b) => a.date.localeCompare(b.date)),
    totalRevenueMinor,
    totalCostMinor,
    incomeMinor: totalRevenueMinor - totalCostMinor,
    sources,
  };
}

/* ------------------------- Receivables aging -------------------------- */

export interface OpenItem {
  readonly counterpartyName: string;
  readonly counterpartyNip: string | null;
  readonly number: string;
  readonly dueDate: string;
  readonly openMinor: number;
}

export interface AgingBucket {
  readonly label: string;
  readonly totalMinor: number;
  readonly count: number;
}

export function agingBuckets(
  items: readonly OpenItem[],
  asOf: string,
): readonly AgingBucket[] {
  const buckets: AgingBucket[] = [
    { label: "bieżące", totalMinor: 0, count: 0 },
    { label: "1–30 dni po terminie", totalMinor: 0, count: 0 },
    { label: "31–60 dni po terminie", totalMinor: 0, count: 0 },
    { label: "61–90 dni po terminie", totalMinor: 0, count: 0 },
    { label: "powyżej 90 dni po terminie", totalMinor: 0, count: 0 },
  ];
  const asOfMs = Date.parse(asOf);
  for (const item of items) {
    if (item.openMinor <= 0) continue;
    const overdueDays = Math.floor((asOfMs - Date.parse(item.dueDate)) / 86_400_000);
    const index =
      overdueDays <= 0 ? 0 : overdueDays <= 30 ? 1 : overdueDays <= 60 ? 2 : overdueDays <= 90 ? 3 : 4;
    const bucket = buckets[index] as { label: string; totalMinor: number; count: number };
    bucket.totalMinor += item.openMinor;
    bucket.count += 1;
  }
  return buckets;
}

/** CSV with Polish Excel conventions: semicolon separator, comma decimals. */
export function toCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | null)[])[],
): string {
  const escape = (value: string | number | null): string => {
    if (value === null) return "";
    const text =
      typeof value === "number"
        ? value.toFixed(2).replace(".", ",")
        : value;
    return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [headers, ...rows].map((row) => row.map(escape).join(";")).join("\r\n");
}

export function groszeToZloty(minor: number): number {
  return minor / 100;
}
