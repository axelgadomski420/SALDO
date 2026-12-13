/**
 * SALDO FINANCIAL STATEMENTS — deterministic statutory statement builder.
 *
 * Positions follow the Accounting Act annexes at the level SALDO's chart
 * of accounts can evidence: annex 1 (other), annex 4 (micro), annex 5
 * (small), annex 6 (NGO/OPP). Every amount is integer grosze computed
 * from posted journal balances; nothing is estimated by a model.
 * See docs/FINANCIAL_STATEMENTS.md for sources and explicit limitations
 * (XML is structural, not XSD-validated; signing/filing stays outside).
 */

export type StatementVariant = "micro" | "small" | "other" | "ngo";
export type PnlVariant = "comparative" | "calculation";
export type StatementStatus = "draft" | "approved" | "filed";

export interface AccountBalance {
  readonly code: string;
  readonly name: string;
  readonly kind: string;
  /** Signed: positive = debit (Wn), negative = credit (Ma). */
  readonly balanceMinor: number;
}

export interface StatementPosition {
  readonly code: string;
  readonly label: string;
  readonly section: "assets" | "liabilities" | "pnl" | "equity" | "cashflow";
  readonly level: number;
  readonly currentMinor: number;
  readonly priorMinor: number;
  readonly accounts: readonly string[];
}

export interface StatementControl {
  readonly code: string;
  readonly label: string;
  readonly ok: boolean;
  readonly severity: "blocker" | "warning";
  readonly detail: string;
  readonly differenceMinor: number | null;
}

export interface StatementNotes {
  readonly accountingPolicy: string;
  readonly postBalanceSheetEvents: string;
  readonly contingentLiabilities: string;
  readonly loansToBodies: string;
  readonly ownShares: string;
  readonly other: string;
  /** Manual income-tax charge for the year (grosze); null = not entered. */
  readonly incomeTaxMinor: number | null;
  readonly averageEmploymentFte: number | null;
}

export const EMPTY_NOTES: StatementNotes = {
  accountingPolicy: "",
  postBalanceSheetEvents: "",
  contingentLiabilities: "",
  loansToBodies: "",
  ownShares: "",
  other: "",
  incomeTaxMinor: null,
  averageEmploymentFte: null,
};

interface PositionDef {
  readonly code: string;
  readonly label: string;
  readonly section: StatementPosition["section"];
  readonly level: number;
  /** Default account codes/prefixes; sign split for settlements. */
  readonly accounts: readonly string[];
  /** asset: amount=balance; liability/revenue: amount=-balance; expense: amount=balance. */
  readonly sign: "asset" | "liability" | "revenue" | "expense";
  /** Settlement accounts contribute only the side matching the position. */
  readonly settlementSide?: "debit" | "credit";
}

const BALANCE_DEFS: readonly PositionDef[] = [
  { code: "A", label: "Aktywa trwałe", section: "assets", level: 0, accounts: [], sign: "asset" },
  { code: "A.I", label: "Wartości niematerialne i prawne", section: "assets", level: 1, accounts: ["020"], sign: "asset" },
  { code: "A.II", label: "Rzeczowe aktywa trwałe (środki trwałe netto, w budowie)", section: "assets", level: 1, accounts: ["010", "070", "080"], sign: "asset" },
  { code: "B", label: "Aktywa obrotowe", section: "assets", level: 0, accounts: [], sign: "asset" },
  { code: "B.I", label: "Zapasy", section: "assets", level: 1, accounts: ["300", "310", "330", "600"], sign: "asset", settlementSide: "debit" },
  { code: "B.II", label: "Należności krótkoterminowe", section: "assets", level: 1, accounts: ["200", "222", "220", "223", "224", "230", "240"], sign: "asset", settlementSide: "debit" },
  { code: "B.III", label: "Inwestycje krótkoterminowe (środki pieniężne i inne aktywa finansowe)", section: "assets", level: 1, accounts: ["100", "130", "140", "149"], sign: "asset" },
  { code: "B.IV", label: "Krótkoterminowe rozliczenia międzyokresowe", section: "assets", level: 1, accounts: ["640"], sign: "asset", settlementSide: "debit" },
  { code: "AKTYWA", label: "Aktywa razem", section: "assets", level: 0, accounts: [], sign: "asset" },
  { code: "P.A", label: "Kapitał (fundusz) własny", section: "liabilities", level: 0, accounts: [], sign: "liability" },
  { code: "P.A.I", label: "Kapitał podstawowy", section: "liabilities", level: 1, accounts: ["800"], sign: "liability" },
  { code: "P.A.II", label: "Zysk (strata) z lat ubiegłych / rozliczenie wyniku", section: "liabilities", level: 1, accounts: ["820", "860"], sign: "liability" },
  { code: "P.A.III", label: "Zysk (strata) netto roku obrotowego", section: "liabilities", level: 1, accounts: [], sign: "liability" },
  { code: "P.B", label: "Zobowiązania i rezerwy na zobowiązania", section: "liabilities", level: 0, accounts: [], sign: "liability" },
  { code: "P.B.I", label: "Zobowiązania krótkoterminowe", section: "liabilities", level: 1, accounts: ["201", "220", "221", "223", "224", "230", "240", "300"], sign: "liability", settlementSide: "credit" },
  { code: "P.B.II", label: "Rozliczenia międzyokresowe (przychody przyszłych okresów)", section: "liabilities", level: 1, accounts: ["640"], sign: "liability", settlementSide: "credit" },
  { code: "PASYWA", label: "Pasywa razem", section: "liabilities", level: 0, accounts: [], sign: "liability" },
];

const PNL_COMPARATIVE: readonly PositionDef[] = [
  { code: "R.A", label: "Przychody netto ze sprzedaży i zrównane z nimi", section: "pnl", level: 0, accounts: ["700", "730"], sign: "revenue" },
  { code: "R.B", label: "Koszty działalności operacyjnej", section: "pnl", level: 0, accounts: [], sign: "expense" },
  { code: "R.B.I", label: "Amortyzacja", section: "pnl", level: 1, accounts: ["400"], sign: "expense" },
  { code: "R.B.II", label: "Zużycie materiałów i energii", section: "pnl", level: 1, accounts: ["401"], sign: "expense" },
  { code: "R.B.III", label: "Usługi obce", section: "pnl", level: 1, accounts: ["402"], sign: "expense" },
  { code: "R.B.IV", label: "Podatki i opłaty", section: "pnl", level: 1, accounts: ["403"], sign: "expense" },
  { code: "R.B.V", label: "Wynagrodzenia", section: "pnl", level: 1, accounts: ["404"], sign: "expense" },
  { code: "R.B.VI", label: "Ubezpieczenia społeczne i inne świadczenia", section: "pnl", level: 1, accounts: ["405"], sign: "expense" },
  { code: "R.B.VII", label: "Pozostałe koszty rodzajowe i usługi bankowe", section: "pnl", level: 1, accounts: ["406", "409"], sign: "expense" },
  { code: "R.B.VIII", label: "Wartość sprzedanych towarów i materiałów", section: "pnl", level: 1, accounts: ["731"], sign: "expense" },
  { code: "R.C", label: "Zysk (strata) ze sprzedaży", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.D", label: "Pozostałe przychody operacyjne", section: "pnl", level: 0, accounts: ["760"], sign: "revenue" },
  { code: "R.E", label: "Pozostałe koszty operacyjne", section: "pnl", level: 0, accounts: ["761"], sign: "expense" },
  { code: "R.F", label: "Zysk (strata) z działalności operacyjnej", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.G", label: "Przychody finansowe", section: "pnl", level: 0, accounts: ["750"], sign: "revenue" },
  { code: "R.H", label: "Koszty finansowe", section: "pnl", level: 0, accounts: ["751"], sign: "expense" },
  { code: "R.I", label: "Zysk (strata) brutto", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.J", label: "Podatek dochodowy", section: "pnl", level: 0, accounts: [], sign: "expense" },
  { code: "R.K", label: "Zysk (strata) netto", section: "pnl", level: 0, accounts: [], sign: "revenue" },
];

const PNL_CALCULATION: readonly PositionDef[] = [
  { code: "R.A", label: "Przychody netto ze sprzedaży produktów, towarów i materiałów", section: "pnl", level: 0, accounts: ["700", "730"], sign: "revenue" },
  { code: "R.B", label: "Koszty sprzedanych produktów, towarów i materiałów", section: "pnl", level: 0, accounts: ["500", "711", "731"], sign: "expense" },
  { code: "R.C", label: "Zysk (strata) brutto ze sprzedaży", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.D", label: "Koszty sprzedaży i ogólnego zarządu", section: "pnl", level: 0, accounts: ["400", "401", "402", "403", "404", "405", "406", "409", "550"], sign: "expense" },
  { code: "R.E", label: "Zysk (strata) ze sprzedaży", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.F", label: "Pozostałe przychody operacyjne", section: "pnl", level: 0, accounts: ["760"], sign: "revenue" },
  { code: "R.G", label: "Pozostałe koszty operacyjne", section: "pnl", level: 0, accounts: ["761"], sign: "expense" },
  { code: "R.H", label: "Zysk (strata) z działalności operacyjnej", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.I", label: "Przychody finansowe", section: "pnl", level: 0, accounts: ["750"], sign: "revenue" },
  { code: "R.J", label: "Koszty finansowe", section: "pnl", level: 0, accounts: ["751"], sign: "expense" },
  { code: "R.K", label: "Zysk (strata) brutto", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.L", label: "Podatek dochodowy", section: "pnl", level: 0, accounts: [], sign: "expense" },
  { code: "R.M", label: "Zysk (strata) netto", section: "pnl", level: 0, accounts: [], sign: "revenue" },
];

const PNL_NGO: readonly PositionDef[] = [
  { code: "R.A", label: "Przychody z działalności statutowej (w tym dotacje i darowizny)", section: "pnl", level: 0, accounts: ["700", "760"], sign: "revenue" },
  { code: "R.B", label: "Koszty działalności statutowej", section: "pnl", level: 0, accounts: ["500", "711", "731"], sign: "expense" },
  { code: "R.C", label: "Zysk (strata) z działalności statutowej", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.D", label: "Koszty ogólnego zarządu", section: "pnl", level: 0, accounts: ["400", "401", "402", "403", "404", "405", "406", "409", "550"], sign: "expense" },
  { code: "R.E", label: "Pozostałe przychody i koszty operacyjne (netto)", section: "pnl", level: 0, accounts: ["730", "761"], sign: "revenue" },
  { code: "R.F", label: "Przychody finansowe", section: "pnl", level: 0, accounts: ["750"], sign: "revenue" },
  { code: "R.G", label: "Koszty finansowe", section: "pnl", level: 0, accounts: ["751"], sign: "expense" },
  { code: "R.H", label: "Zysk (strata) brutto", section: "pnl", level: 0, accounts: [], sign: "revenue" },
  { code: "R.I", label: "Podatek dochodowy", section: "pnl", level: 0, accounts: [], sign: "expense" },
  { code: "R.J", label: "Zysk (strata) netto", section: "pnl", level: 0, accounts: [], sign: "revenue" },
];

export const STATEMENT_POSITION_CODES: readonly string[] = [
  ...new Set(
    [...BALANCE_DEFS, ...PNL_COMPARATIVE, ...PNL_CALCULATION, ...PNL_NGO].map(
      (d) => d.code,
    ),
  ),
  "ignore",
];

/** Default position for an account code/kind, or null when unmapped. */
export function defaultPositionForAccount(
  code: string,
  kind: string,
): string | null {
  const defs = [...BALANCE_DEFS, ...PNL_COMPARATIVE];
  for (const def of defs) {
    if (def.accounts.includes(code)) return def.code;
  }
  if (kind === "revenue") return "R.A";
  if (kind === "expense") return "R.B.VII";
  if (kind === "equity") return "P.A.II";
  if (kind === "asset") return "B.II";
  if (kind === "liability") return "P.B.I";
  return null;
}

function amountFor(
  def: PositionDef,
  balanceMinor: number,
): number {
  if (def.settlementSide === "debit") return Math.max(0, balanceMinor);
  if (def.settlementSide === "credit") return Math.max(0, -balanceMinor);
  return def.sign === "liability" || def.sign === "revenue"
    ? -balanceMinor
    : balanceMinor;
}

export interface BuiltStatement {
  readonly variant: StatementVariant;
  readonly pnlVariant: PnlVariant;
  readonly balance: readonly StatementPosition[];
  readonly pnl: readonly StatementPosition[];
  readonly equityChanges: readonly StatementPosition[];
  readonly cashflow: readonly StatementPosition[];
  readonly controls: readonly StatementControl[];
  readonly netResultMinor: number;
  readonly priorNetResultMinor: number;
  readonly totalAssetsMinor: number;
  readonly totalLiabilitiesMinor: number;
  readonly salesRevenueMinor: number;
  readonly unmappedAccounts: readonly string[];
  readonly mapping: readonly {
    accountCode: string;
    accountName: string;
    kind: string;
    positionCode: string | null;
    overridden: boolean;
    balanceMinor: number;
  }[];
}

export interface BuildStatementInput {
  readonly variant: StatementVariant;
  readonly pnlVariant: PnlVariant;
  /** Cumulative balances at balance-sheet date (current year). */
  readonly current: readonly AccountBalance[];
  /** Cumulative balances at prior balance-sheet date. */
  readonly prior: readonly AccountBalance[];
  /** P&L account balances for the current year only (turnover). */
  readonly currentPnl: readonly AccountBalance[];
  readonly priorPnl: readonly AccountBalance[];
  /** Per-account position override; "ignore" excludes explicitly. */
  readonly overrides?: Readonly<Record<string, string>>;
  readonly notes?: StatementNotes;
  readonly closedPeriods?: readonly string[];
  readonly expectedPeriods?: readonly string[];
  readonly proposedCount?: number;
}

function computePositions(
  defs: readonly PositionDef[],
  current: readonly AccountBalance[],
  prior: readonly AccountBalance[],
  overrides: Readonly<Record<string, string>>,
  totals: (
    get: (code: string, which: "current" | "prior") => number,
    which: "current" | "prior",
  ) => Record<string, number>,
  manual?: Record<string, { current: number; prior: number }>,
): StatementPosition[] {
  const byCode = (rows: readonly AccountBalance[]) =>
    new Map(rows.map((r) => [r.code, r.balanceMinor]));
  const cur = byCode(current);
  const pri = byCode(prior);
  const values = new Map<string, { current: number; prior: number; accounts: string[] }>();
  for (const def of defs) {
    let currentMinor = 0;
    let priorMinor = 0;
    const accounts: string[] = [];
    const codes = new Set<string>([
      ...def.accounts,
      ...Object.entries(overrides)
        .filter(([, pos]) => pos === def.code)
        .map(([code]) => code),
    ]);
    for (const code of codes) {
      if (overrides[code] && overrides[code] !== def.code) continue;
      accounts.push(code);
      currentMinor += amountFor(def, cur.get(code) ?? 0);
      priorMinor += amountFor(def, pri.get(code) ?? 0);
    }
    if (manual?.[def.code]) {
      currentMinor = manual[def.code].current;
      priorMinor = manual[def.code].prior;
    }
    values.set(def.code, { current: currentMinor, prior: priorMinor, accounts });
  }
  for (const which of ["current", "prior"] as const) {
    const computed = totals(
      (code, w) => values.get(code)?.[w] ?? 0,
      which,
    );
    for (const [code, value] of Object.entries(computed)) {
      const entry = values.get(code);
      if (entry) entry[which] = value;
    }
  }
  return defs.map((def) => ({
    code: def.code,
    label: def.label,
    section: def.section,
    level: def.level,
    currentMinor: values.get(def.code)?.current ?? 0,
    priorMinor: values.get(def.code)?.prior ?? 0,
    accounts: values.get(def.code)?.accounts ?? [],
  }));
}

export function buildStatement(input: BuildStatementInput): BuiltStatement {
  const overrides = input.overrides ?? {};
  const notes = input.notes ?? EMPTY_NOTES;
  const pnlDefs =
    input.variant === "ngo"
      ? PNL_NGO
      : input.pnlVariant === "calculation"
        ? PNL_CALCULATION
        : PNL_COMPARATIVE;

  const taxCurrent = notes.incomeTaxMinor ?? 0;
  const pnl = computePositions(
    pnlDefs,
    input.currentPnl,
    input.priorPnl,
    overrides,
    (get, which): Record<string, number> => {
      if (input.variant === "ngo") {
        const c = get("R.A", which) - get("R.B", which);
        const gross =
          c - get("R.D", which) + get("R.E", which) +
          get("R.F", which) - get("R.G", which);
        return {
          "R.C": c,
          "R.H": gross,
          "R.J": gross - get("R.I", which),
        };
      }
      if (input.pnlVariant === "calculation") {
        const grossSales = get("R.A", which) - get("R.B", which);
        const sales = grossSales - get("R.D", which);
        const operating = sales + get("R.F", which) - get("R.G", which);
        const gross = operating + get("R.I", which) - get("R.J", which);
        return {
          "R.C": grossSales,
          "R.E": sales,
          "R.H": operating,
          "R.K": gross,
          "R.M": gross - get("R.L", which),
        };
      }
      const costs =
        get("R.B.I", which) + get("R.B.II", which) + get("R.B.III", which) +
        get("R.B.IV", which) + get("R.B.V", which) + get("R.B.VI", which) +
        get("R.B.VII", which) + get("R.B.VIII", which);
      const sales = get("R.A", which) - costs;
      const operating = sales + get("R.D", which) - get("R.E", which);
      const gross = operating + get("R.G", which) - get("R.H", which);
      return {
        "R.B": costs,
        "R.C": sales,
        "R.F": operating,
        "R.I": gross,
        "R.K": gross - get("R.J", which),
      };
    },
    {
      [input.variant === "ngo" ? "R.I" : input.pnlVariant === "calculation" ? "R.L" : "R.J"]:
        { current: taxCurrent, prior: 0 },
    },
  );
  const netCode =
    input.variant === "ngo" ? "R.J" : input.pnlVariant === "calculation" ? "R.M" : "R.K";
  const net = pnl.find((p) => p.code === netCode);
  const netResultMinor = net?.currentMinor ?? 0;
  const priorNetResultMinor = net?.priorMinor ?? 0;

  const balance = computePositions(
    BALANCE_DEFS,
    input.current,
    input.prior,
    overrides,
    (get, which) => {
      const fixed = get("A.I", which) + get("A.II", which);
      const currentAssets =
        get("B.I", which) + get("B.II", which) + get("B.III", which) +
        get("B.IV", which);
      const equity =
        get("P.A.I", which) + get("P.A.II", which) + get("P.A.III", which);
      const liabilities = get("P.B.I", which) + get("P.B.II", which);
      return {
        A: fixed,
        B: currentAssets,
        AKTYWA: fixed + currentAssets,
        "P.A": equity,
        "P.B": liabilities,
        PASYWA: equity + liabilities,
      };
    },
    { "P.A.III": { current: netResultMinor, prior: priorNetResultMinor } },
  );
  const totalAssetsMinor =
    balance.find((p) => p.code === "AKTYWA")?.currentMinor ?? 0;
  const totalLiabilitiesMinor =
    balance.find((p) => p.code === "PASYWA")?.currentMinor ?? 0;

  // Equity changes + indirect cash flow from book balances (mechanism for
  // entities obliged to prepare them; micro/small/NGO may omit by law).
  const pos = (code: string) => balance.find((p) => p.code === code);
  const equityOpening = pos("P.A")?.priorMinor ?? 0;
  const equityClosing = pos("P.A")?.currentMinor ?? 0;
  const otherEquityMovement =
    equityClosing - equityOpening - netResultMinor;
  const equityChanges: StatementPosition[] = [
    { code: "K.I", label: "Kapitał własny na początek okresu", section: "equity", level: 0, currentMinor: equityOpening, priorMinor: 0, accounts: [] },
    { code: "K.II", label: "Zysk (strata) netto", section: "equity", level: 0, currentMinor: netResultMinor, priorMinor: priorNetResultMinor, accounts: [] },
    { code: "K.III", label: "Pozostałe zmiany kapitału (z ksiąg: wpłaty, podział wyniku lat ubiegłych)", section: "equity", level: 0, currentMinor: otherEquityMovement, priorMinor: 0, accounts: [] },
    { code: "K.IV", label: "Kapitał własny na koniec okresu", section: "equity", level: 0, currentMinor: equityClosing, priorMinor: equityOpening, accounts: [] },
  ];
  const delta = (code: string) =>
    (pos(code)?.currentMinor ?? 0) - (pos(code)?.priorMinor ?? 0);
  const depreciation =
    input.currentPnl.find((a) => a.code === "400")?.balanceMinor ?? 0;
  const operatingCf =
    netResultMinor + depreciation - delta("B.I") - delta("B.II") +
    delta("P.B.I") + delta("P.B.II") - delta("B.IV");
  const investingCf = -delta("A");
  const financingCf = otherEquityMovement;
  const cashChange = delta("B.III");
  const cashflow: StatementPosition[] = [
    { code: "CF.A", label: "Przepływy z działalności operacyjnej (metoda pośrednia)", section: "cashflow", level: 0, currentMinor: operatingCf, priorMinor: 0, accounts: [] },
    { code: "CF.B", label: "Przepływy z działalności inwestycyjnej (zmiana aktywów trwałych)", section: "cashflow", level: 0, currentMinor: investingCf, priorMinor: 0, accounts: [] },
    { code: "CF.C", label: "Przepływy z działalności finansowej (pozostałe zmiany kapitału)", section: "cashflow", level: 0, currentMinor: financingCf, priorMinor: 0, accounts: [] },
    { code: "CF.D", label: "Zmiana środków pieniężnych wg rachunku przepływów", section: "cashflow", level: 0, currentMinor: operatingCf + investingCf + financingCf, priorMinor: 0, accounts: [] },
    { code: "CF.E", label: "Zmiana środków pieniężnych wg bilansu", section: "cashflow", level: 0, currentMinor: cashChange, priorMinor: 0, accounts: [] },
  ];

  const allAccounts = new Map<string, AccountBalance>();
  for (const row of [...input.current, ...input.currentPnl]) {
    if (!allAccounts.has(row.code)) allAccounts.set(row.code, row);
  }
  const mapping = [...allAccounts.values()]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((account) => ({
      accountCode: account.code,
      accountName: account.name,
      kind: account.kind,
      positionCode:
        overrides[account.code] ??
        defaultPositionForAccount(account.code, account.kind),
      overridden: Boolean(overrides[account.code]),
      balanceMinor: account.balanceMinor,
    }));
  const unmappedAccounts = mapping
    .filter((m) => m.positionCode === null && m.balanceMinor !== 0)
    .map((m) => m.accountCode);

  const ledgerResult =
    input.currentPnl
      .filter((a) => a.kind === "revenue")
      .reduce((s, a) => s - a.balanceMinor, 0) -
    input.currentPnl
      .filter((a) => a.kind === "expense")
      .reduce((s, a) => s + a.balanceMinor, 0);
  const expected = input.expectedPeriods ?? [];
  const closed = new Set(input.closedPeriods ?? []);
  const openExpected = expected.filter((p) => !closed.has(p));
  const balanceDiff = totalAssetsMinor - totalLiabilitiesMinor;
  const resultDiff = ledgerResult - taxCurrent - netResultMinor;
  const cfDiff =
    (operatingCf + investingCf + financingCf) - cashChange;

  const controls: StatementControl[] = [
    {
      code: "balance",
      label: "Aktywa = pasywa",
      ok: balanceDiff === 0,
      severity: "blocker",
      detail:
        balanceDiff === 0
          ? "Bilans się równoważy."
          : "Bilans się nie równoważy — sprawdź mapowanie kont i kompletność księgowań (np. kapitał początkowy, podatek dochodowy).",
      differenceMinor: balanceDiff,
    },
    {
      code: "result-equity",
      label: "Wynik RZiS zgodny z kapitałem własnym",
      ok: resultDiff === 0,
      severity: "blocker",
      detail:
        resultDiff === 0
          ? "Wynik netto z RZiS jest zgodny z wynikiem kont wynikowych i pozycją kapitału."
          : "Wynik RZiS różni się od wyniku kont przychodów/kosztów — część kont wynikowych jest zmapowana poza RZiS albo pominięta.",
      differenceMinor: resultDiff,
    },
    {
      code: "periods-closed",
      label: "Kompletność okresów zamkniętych",
      ok: openExpected.length === 0,
      severity: "warning",
      detail:
        openExpected.length === 0
          ? "Wszystkie okresy roku są zamknięte albo rok nie wymaga zamknięcia w SALDO."
          : `Otwarte okresy roku: ${openExpected.join(", ")}. Zamknij je przed zatwierdzeniem sprawozdania.`,
      differenceMinor: null,
    },
    {
      code: "proposals",
      label: "Brak niezatwierdzonych propozycji dekretacji",
      ok: (input.proposedCount ?? 0) === 0,
      severity: "warning",
      detail:
        (input.proposedCount ?? 0) === 0
          ? "Brak oczekujących propozycji."
          : `${input.proposedCount} propozycji dekretacji czeka na decyzję — księgi mogą być niekompletne.`,
      differenceMinor: null,
    },
    {
      code: "mapping",
      label: "Mapowanie kont kompletne",
      ok: unmappedAccounts.length === 0,
      severity: "blocker",
      detail:
        unmappedAccounts.length === 0
          ? "Każde konto z saldem ma pozycję sprawozdania."
          : `Konta bez pozycji: ${unmappedAccounts.join(", ")}.`,
      differenceMinor: null,
    },
    {
      code: "income-tax",
      label: "Podatek dochodowy w RZiS",
      ok: notes.incomeTaxMinor !== null,
      severity: "warning",
      detail:
        notes.incomeTaxMinor !== null
          ? "Obciążenie podatkowe wpisane ręcznie w informacji dodatkowej."
          : "Nie wpisano obciążenia podatkiem dochodowym — RZiS pokazuje wynik przed podatkiem jako netto. Uzupełnij z rozliczenia CIT/PIT.",
      differenceMinor: null,
    },
    {
      code: "cashflow",
      label: "Przepływy zgodne ze zmianą środków pieniężnych",
      ok: cfDiff === 0,
      severity: "warning",
      detail:
        cfDiff === 0
          ? "Rachunek przepływów uzgadnia się z bilansem."
          : "Przepływy nie uzgadniają się z bilansem (np. niegotówkowe zmiany kapitału lub aktywów trwałych) — wymaga korekty w informacji dodatkowej.",
      differenceMinor: cfDiff,
    },
  ];

  return {
    variant: input.variant,
    pnlVariant: input.pnlVariant,
    balance,
    pnl,
    equityChanges,
    cashflow,
    controls,
    netResultMinor,
    priorNetResultMinor,
    totalAssetsMinor,
    totalLiabilitiesMinor,
    salesRevenueMinor:
      pnl.find((p) => p.code === "R.A")?.currentMinor ?? 0,
    unmappedAccounts,
    mapping,
  };
}

/* ------------------------- Thresholds (art. 3) ------------------------ */

export interface SizeMetrics {
  readonly assetsMinor: number;
  readonly salesRevenueMinor: number;
  readonly averageEmploymentFte: number | null;
}

export const MICRO_LIMITS = {
  assetsMinor: 200_000_000,
  salesRevenueMinor: 400_000_000,
  employmentFte: 10,
} as const;
export const SMALL_LIMITS = {
  assetsMinor: 3_300_000_000,
  salesRevenueMinor: 6_600_000_000,
  employmentFte: 50,
} as const;

function withinTwoOfThree(
  metrics: SizeMetrics,
  limits: typeof MICRO_LIMITS | typeof SMALL_LIMITS,
): { within: boolean; exceeded: string[]; unknownEmployment: boolean } {
  const exceeded: string[] = [];
  if (metrics.assetsMinor > limits.assetsMinor) exceeded.push("suma aktywów");
  if (metrics.salesRevenueMinor > limits.salesRevenueMinor)
    exceeded.push("przychody netto ze sprzedaży");
  const unknownEmployment = metrics.averageEmploymentFte === null;
  if (!unknownEmployment && (metrics.averageEmploymentFte as number) > limits.employmentFte)
    exceeded.push("średnioroczne zatrudnienie");
  return { within: exceeded.length <= 1, exceeded, unknownEmployment };
}

export function classifySize(input: {
  current: SizeMetrics;
  prior: SizeMetrics | null;
  kind: "jdg" | "company" | "ngo";
  oppStatus?: boolean;
}): {
  suggested: StatementVariant;
  warning: string;
  microExceeded: string[];
  smallExceeded: string[];
} {
  if (input.kind === "ngo") {
    return {
      suggested: "ngo",
      warning:
        "Organizacja pozarządowa: wariant wg załącznika nr 6 do ustawy o rachunkowości. Status OPP dodaje obowiązki sprawozdawcze poza samym sprawozdaniem finansowym.",
      microExceeded: [],
      smallExceeded: [],
    };
  }
  const microCur = withinTwoOfThree(input.current, MICRO_LIMITS);
  const microPri = input.prior
    ? withinTwoOfThree(input.prior, MICRO_LIMITS)
    : microCur;
  const smallCur = withinTwoOfThree(input.current, SMALL_LIMITS);
  const smallPri = input.prior
    ? withinTwoOfThree(input.prior, SMALL_LIMITS)
    : smallCur;
  const unknown =
    microCur.unknownEmployment || microPri.unknownEmployment;
  const suggested: StatementVariant =
    microCur.within && microPri.within
      ? "micro"
      : smallCur.within && smallPri.within
        ? "small"
        : "other";
  return {
    suggested,
    warning:
      `Klasyfikacja wg progów art. 3 ust. 1 pkt 1a–1b ustawy o rachunkowości (mikro: aktywa 2 mln zł, przychody 4 mln zł, zatrudnienie 10; mała: 33 mln zł, 66 mln zł, 50; zasada dwóch z trzech w roku bieżącym i poprzednim). ` +
      (unknown
        ? "Brak średniorocznego zatrudnienia — klasyfikacja niepełna, uzupełnij w informacji dodatkowej. "
        : "") +
      "O zastosowaniu uproszczeń decyduje organ zatwierdzający (art. 49c); SALDO tylko podpowiada wariant.",
    microExceeded: [...new Set([...microCur.exceeded, ...microPri.exceeded])],
    smallExceeded: [...new Set([...smallCur.exceeded, ...smallPri.exceeded])],
  };
}

/* --------------------------- Year closing ----------------------------- */

export interface ClosingLine {
  readonly accountCode: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
}

/**
 * Closing entry: revenue/expense balances move to 860 Wynik finansowy,
 * then the result moves to 820 Rozliczenie wyniku finansowego.
 * Opening balance: balance-sheet accounts carried into the new year.
 */
export function yearClosingPlan(input: {
  pnlBalances: readonly AccountBalance[];
  balanceBalances: readonly AccountBalance[];
}): {
  closingLines: ClosingLine[];
  resultMinor: number;
  openingBalance: { accountCode: string; debitMinor: number; creditMinor: number }[];
} {
  const lines: ClosingLine[] = [];
  let resultMinor = 0;
  for (const account of input.pnlBalances) {
    if (account.balanceMinor === 0) continue;
    if (account.kind === "revenue") {
      // Credit balance -> debit revenue, credit result.
      const amount = -account.balanceMinor;
      resultMinor += amount;
      lines.push(
        amount >= 0
          ? { accountCode: account.code, debitMinor: amount, creditMinor: 0 }
          : { accountCode: account.code, debitMinor: 0, creditMinor: -amount },
      );
    } else if (account.kind === "expense") {
      const amount = account.balanceMinor;
      resultMinor -= amount;
      lines.push(
        amount >= 0
          ? { accountCode: account.code, debitMinor: 0, creditMinor: amount }
          : { accountCode: account.code, debitMinor: -amount, creditMinor: 0 },
      );
    }
  }
  if (resultMinor !== 0) {
    lines.push(
      resultMinor > 0
        ? { accountCode: "860", debitMinor: 0, creditMinor: resultMinor }
        : { accountCode: "860", debitMinor: -resultMinor, creditMinor: 0 },
    );
    // Transfer result to settlement of financial result (820).
    lines.push(
      resultMinor > 0
        ? { accountCode: "860", debitMinor: resultMinor, creditMinor: 0 }
        : { accountCode: "860", debitMinor: 0, creditMinor: -resultMinor },
      resultMinor > 0
        ? { accountCode: "820", debitMinor: 0, creditMinor: resultMinor }
        : { accountCode: "820", debitMinor: -resultMinor, creditMinor: 0 },
    );
  }
  const openingBalance = input.balanceBalances
    .filter((a) => a.balanceMinor !== 0 && a.kind !== "revenue" && a.kind !== "expense")
    .map((a) => ({
      accountCode: a.code,
      debitMinor: Math.max(0, a.balanceMinor),
      creditMinor: Math.max(0, -a.balanceMinor),
    }));
  return { closingLines: lines, resultMinor, openingBalance };
}

/* ------------------------------ Exports ------------------------------- */

export const MF_STRUCTURES: Record<
  StatementVariant,
  { root: string; systemCode: string; template: string; annex: string }
> = {
  micro: { root: "JednostkaMikro", systemCode: "SFJMIZ (2)", template: "2025/08/12/13821", annex: "załącznik nr 4" },
  small: { root: "JednostkaMala", systemCode: "SFJMAZ (2)", template: "2025/08/07/13818", annex: "załącznik nr 5" },
  other: { root: "JednostkaInna", systemCode: "SFJINZ (2)", template: "2025/08/07/13817", annex: "załącznik nr 1" },
  ngo: { root: "JednostkaOPP", systemCode: "SFJOPZ (2)", template: "2025/08/12/13822", annex: "załącznik nr 6" },
};

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function zl(minor: number): string {
  return (minor / 100).toFixed(2);
}

export interface StatementHeader {
  readonly legalName: string;
  readonly nip: string | null;
  readonly krs: string | null;
  readonly address: string | null;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly preparedDate: string;
  readonly notes: StatementNotes;
  readonly notesData?: Readonly<Record<string, unknown>>;
}

/**
 * Structural e-statement XML following the MF logical-structure layout
 * (header, general information, balance, P&L, notes) for the chosen
 * variant. NOT XSD-validated in SALDO and not signed: fields SALDO
 * cannot evidence are omitted and listed in docs/FINANCIAL_STATEMENTS.md.
 * Validate against the current CRWDE schema before filing.
 */
export function renderStatementXml(
  statement: BuiltStatement,
  header: StatementHeader,
): string {
  const structure = MF_STRUCTURES[statement.variant];
  const positionXml = (p: StatementPosition) =>
    `      <Pozycja kod="${xmlEscape(p.code)}"><Nazwa>${xmlEscape(p.label)}</Nazwa><KwotaA>${zl(p.currentMinor)}</KwotaA><KwotaB>${zl(p.priorMinor)}</KwotaB></Pozycja>`;
  const notesText = [
    header.notes.accountingPolicy,
    header.notes.postBalanceSheetEvents
      ? `Zdarzenia po dniu bilansowym: ${header.notes.postBalanceSheetEvents}`
      : "",
    header.notes.contingentLiabilities
      ? `Zobowiązania warunkowe: ${header.notes.contingentLiabilities}`
      : "",
    header.notes.loansToBodies
      ? `Pożyczki organom: ${header.notes.loansToBodies}`
      : "",
    header.notes.ownShares ? `Udziały własne: ${header.notes.ownShares}` : "",
    header.notes.other,
  ]
    .filter(Boolean)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- SALDO: struktura logiczna MF ${structure.systemCode}, wzor CRWDE ${structure.template} (${structure.annex}). Plik strukturalny, NIE walidowany wzgledem XSD i niepodpisany; przed zlozeniem zweryfikuj w aplikacji e-Sprawozdania Finansowe MF. -->
<${structure.root}>
  <Naglowek>
    <OkresOd>${header.periodFrom}</OkresOd>
    <OkresDo>${header.periodTo}</OkresDo>
    <DataSporzadzenia>${header.preparedDate}</DataSporzadzenia>
    <KodSprawozdania kodSystemowy="${structure.systemCode}" wersjaSchemy="1-0E"/>
    <WariantSprawozdania>2</WariantSprawozdania>
  </Naglowek>
  <InformacjeOgolne>
    <P_1>${xmlEscape(header.legalName)}</P_1>${header.address ? `\n    <P_1A>${xmlEscape(header.address)}</P_1A>` : ""}${header.nip ? `\n    <P_1C>${xmlEscape(header.nip)}</P_1C>` : ""}${header.krs ? `\n    <P_1D>${xmlEscape(header.krs)}</P_1D>` : ""}
    <P_3>${header.periodFrom} - ${header.periodTo}</P_3>
    <P_4>${xmlEscape(header.notes.accountingPolicy || "Zasady rachunkowości wg ustawy o rachunkowości; szczegóły w informacji dodatkowej.")}</P_4>${header.notes.averageEmploymentFte !== null ? `\n    <P_5>${header.notes.averageEmploymentFte}</P_5>` : ""}
  </InformacjeOgolne>
  <Bilans>
${statement.balance.map(positionXml).join("\n")}
  </Bilans>
  <RachunekZyskowIStrat wariant="${statement.pnlVariant}">
${statement.pnl.map(positionXml).join("\n")}
  </RachunekZyskowIStrat>
  <InformacjaDodatkowa>${xmlEscape(notesText)}</InformacjaDodatkowa>
</${structure.root}>
`;
}

export function renderStatementCsv(statement: BuiltStatement): string {
  const escape = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const rows = [
    "sekcja;kod;pozycja;rok_biezacy_zl;rok_poprzedni_zl;konta",
    ...[...statement.balance, ...statement.pnl, ...statement.equityChanges, ...statement.cashflow].map(
      (p) =>
        [
          p.section,
          p.code,
          escape(p.label),
          zl(p.currentMinor),
          zl(p.priorMinor),
          escape(p.accounts.join(",")),
        ].join(";"),
    ),
  ];
  return `﻿${rows.join("\n")}\n`;
}

export function renderStatementHtml(
  statement: BuiltStatement,
  header: StatementHeader,
  status: StatementStatus,
): string {
  const money = (minor: number) =>
    new Intl.NumberFormat("pl-PL", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minor / 100);
  const table = (title: string, positions: readonly StatementPosition[]) => `
    <h2>${xmlEscape(title)}</h2>
    <table><thead><tr><th>Kod</th><th>Pozycja</th><th>Rok bieżący (zł)</th><th>Rok poprzedni (zł)</th></tr></thead>
    <tbody>${positions
      .map(
        (p) =>
          `<tr class="level-${p.level}"><td>${xmlEscape(p.code)}</td><td>${xmlEscape(p.label)}</td><td class="num">${money(p.currentMinor)}</td><td class="num">${money(p.priorMinor)}</td></tr>`,
      )
      .join("")}</tbody></table>`;
  const controls = statement.controls
    .map(
      (c) =>
        `<li>${c.ok ? "✓" : "✗"} ${xmlEscape(c.label)} — ${xmlEscape(c.detail)}</li>`,
    )
    .join("");
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8">
<title>Sprawozdanie finansowe ${xmlEscape(header.periodFrom)} – ${xmlEscape(header.periodTo)}</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111}table{border-collapse:collapse;width:100%;margin-bottom:2rem}th,td{border-bottom:1px solid #ccc;padding:.35rem .5rem;text-align:left}.num{text-align:right;font-variant-numeric:tabular-nums}.level-0{font-weight:600}@media print{body{margin:1cm}}</style>
</head><body>
<h1>Sprawozdanie finansowe</h1>
<p><strong>${xmlEscape(header.legalName)}</strong>${header.nip ? ` · NIP ${xmlEscape(header.nip)}` : ""}${header.krs ? ` · KRS ${xmlEscape(header.krs)}` : ""}<br>
Okres: ${header.periodFrom} – ${header.periodTo} · sporządzono ${header.preparedDate} · wariant: ${statement.variant} (${MF_STRUCTURES[statement.variant].annex}) · status w SALDO: ${status}</p>
<p>Podpis kwalifikowany / profil zaufany oraz złożenie do KRS (RDF) odbywają się poza SALDO. Plik XML SALDO wymaga walidacji względem aktualnej struktury MF przed złożeniem.</p>
${table("Bilans", statement.balance)}
${table("Rachunek zysków i strat", statement.pnl)}
${table("Zestawienie zmian w kapitale własnym", statement.equityChanges)}
${table("Rachunek przepływów pieniężnych (metoda pośrednia)", statement.cashflow)}
<h2>Informacja dodatkowa</h2>
<p>${xmlEscape(header.notes.accountingPolicy || "—")}</p>
<p><strong>Zdarzenia po dniu bilansowym:</strong> ${xmlEscape(header.notes.postBalanceSheetEvents || "brak / nie wpisano")}</p>
<p><strong>Zobowiązania warunkowe:</strong> ${xmlEscape(header.notes.contingentLiabilities || "brak / nie wpisano")}</p>
<h2>Kontrole SALDO</h2><ul>${controls}</ul>
</body></html>`;
}
