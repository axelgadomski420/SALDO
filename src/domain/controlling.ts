/**
 * SALDO CONTROLLING — budżety, centra kosztów, wariancja
 * plan/wykonanie, prognoza końca roku, KPI i miękka blokada
 * wydatków ponad budżet.
 *
 * Czysta, deterministyczna domena: kwoty to integer minor units
 * (grosze), procenty zaokrąglane do 1 miejsca po przecinku, brak
 * danych daje null + notatkę, nigdy zgadywaną liczbę. Wykonanie
 * (actuals) dostarcza warstwa aplikacji z zaksięgowanych zapisów
 * (journal_entries 'posted' przez budget_account_mappings) i/lub
 * jawnych wpisów budget_actual_entries.
 *
 * Konwencja wariancji: dodatnia = korzystna (favorable).
 * Przychody: actual - planned. Koszty i CAPEX: planned - actual.
 * Wynik (result) = revenue + other_income - operating_cost
 * - other_cost; CAPEX jest raportowany osobno i nie wchodzi
 * do wyniku.
 */

export const BUDGET_CATEGORIES = [
  "revenue",
  "operating_cost",
  "capex",
  "other_income",
  "other_cost",
] as const;
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];

export const BUDGET_CATEGORY_LABELS_PL: Record<BudgetCategory, string> = {
  revenue: "Przychody",
  operating_cost: "Koszty operacyjne",
  capex: "Nakłady inwestycyjne (CAPEX)",
  other_income: "Pozostałe przychody",
  other_cost: "Pozostałe koszty",
};

export const COST_BEHAVIORS = ["fixed", "variable", "na"] as const;
export type CostBehavior = (typeof COST_BEHAVIORS)[number];

export const COST_CENTER_KINDS = [
  "cost",
  "profit",
  "project",
  "department",
] as const;
export type CostCenterKind = (typeof COST_CENTER_KINDS)[number];

export function isIncomeCategory(category: BudgetCategory): boolean {
  return category === "revenue" || category === "other_income";
}

export interface BudgetLineInput {
  readonly costCenterId: string | null;
  readonly category: BudgetCategory;
  readonly accountCode: string | null;
  readonly month: number; // 1..12
  readonly plannedMinor: number; // grosze, >= 0
  readonly costBehavior: CostBehavior;
}

export interface ActualInput {
  readonly costCenterId: string | null;
  readonly category: BudgetCategory;
  readonly month: number; // 1..12
  /** Grosze; może być ujemne (korekta wykonania). */
  readonly amountMinor: number;
  readonly costBehavior?: CostBehavior;
}

function assertThroughMonth(throughMonth: number): void {
  if (!Number.isInteger(throughMonth) || throughMonth < 0 || throughMonth > 12) {
    throw new RangeError(
      `throughMonth musi być liczbą całkowitą 0..12, otrzymano ${throughMonth}`,
    );
  }
}

/** Procent z 1 miejscem po przecinku; null przy mianowniku 0. */
function percent1(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  const value = Math.round((numerator / denominator) * 1000) / 10;
  return value === 0 ? 0 : value; // unikaj -0
}

/** Zaokrąglenie do 1 miejsca po przecinku (dni, miesiące). */
function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

function favorableVariance(
  category: BudgetCategory,
  plannedMinor: number,
  actualMinor: number,
): number {
  return isIncomeCategory(category)
    ? actualMinor - plannedMinor
    : plannedMinor - actualMinor;
}

// ---------------------------------------------------------------------------
// Wariancja plan / wykonanie
// ---------------------------------------------------------------------------

export type VarianceAlert = "over" | "threshold" | "none";

export interface VarianceRow {
  readonly costCenterId: string | null;
  readonly category: BudgetCategory;
  readonly plannedYearMinor: number;
  readonly plannedYtdMinor: number;
  readonly actualYtdMinor: number;
  /** Dodatnia = korzystna (patrz konwencja na górze pliku). */
  readonly varianceMinor: number;
  /** variance / plannedYtd * 100; null gdy plannedYtd = 0. */
  readonly variancePercent: number | null;
  /** actual / plannedYtd * 100; null gdy plannedYtd = 0. */
  readonly usedPercent: number | null;
  readonly alert: VarianceAlert;
}

export interface CategoryVarianceTotals extends Omit<VarianceRow, "costCenterId"> {}

export interface VarianceResult {
  readonly throughMonth: number;
  readonly thresholdBps: number;
  /** Wiersze per (centrum, kategoria) obecne w planie lub wykonaniu YTD. */
  readonly rows: VarianceRow[];
  /** Sumy dla wszystkich pięciu kategorii (także zerowe). */
  readonly totals: CategoryVarianceTotals[];
  /** Wynik bez CAPEX: revenue + other_income - operating - other_cost. */
  readonly result: {
    readonly plannedYearMinor: number;
    readonly plannedYtdMinor: number;
    readonly actualYtdMinor: number;
    readonly varianceMinor: number;
    readonly variancePercent: number | null;
  };
  /** CAPEX osobno (te same liczby co w totals). */
  readonly capex: CategoryVarianceTotals;
}

function alertFor(
  category: BudgetCategory,
  plannedYtdMinor: number,
  actualYtdMinor: number,
  thresholdBps: number,
): VarianceAlert {
  if (isIncomeCategory(category)) {
    // Przekroczenie planu przychodów jest korzystne, nie alarmuje.
    // Alarm: realizacja poniżej progu planu YTD (np. < 90%).
    if (plannedYtdMinor > 0 && actualYtdMinor * 10000 < plannedYtdMinor * thresholdBps) {
      return "threshold";
    }
    return "none";
  }
  if (actualYtdMinor > plannedYtdMinor) return "over";
  if (
    plannedYtdMinor > 0 &&
    actualYtdMinor * 10000 >= plannedYtdMinor * thresholdBps
  ) {
    return "threshold";
  }
  return "none";
}

function varianceFields(
  category: BudgetCategory,
  plannedYearMinor: number,
  plannedYtdMinor: number,
  actualYtdMinor: number,
  thresholdBps: number,
): CategoryVarianceTotals {
  const varianceMinor = favorableVariance(category, plannedYtdMinor, actualYtdMinor);
  return {
    category,
    plannedYearMinor,
    plannedYtdMinor,
    actualYtdMinor,
    varianceMinor,
    variancePercent: percent1(varianceMinor, plannedYtdMinor),
    usedPercent: percent1(actualYtdMinor, plannedYtdMinor),
    alert: alertFor(category, plannedYtdMinor, actualYtdMinor, thresholdBps),
  };
}

/**
 * Wariancja plan/wykonanie do miesiąca `throughMonth` włącznie
 * (0 = przed startem roku, 12 = cały rok). Wykonanie z miesięcy
 * późniejszych niż throughMonth jest ignorowane. `thresholdBps`
 * to próg alertu (domyślnie 9000 = 90% planu YTD): koszty —
 * zużycie >= progu to 'threshold', powyżej planu 'over';
 * przychody — realizacja poniżej progu to 'threshold'.
 */
export function computeVariance(
  lines: readonly BudgetLineInput[],
  actuals: readonly ActualInput[],
  throughMonth: number,
  thresholdBps = 9000,
): VarianceResult {
  assertThroughMonth(throughMonth);

  interface Bucket {
    plannedYear: number;
    plannedYtd: number;
    actualYtd: number;
  }
  const empty = (): Bucket => ({ plannedYear: 0, plannedYtd: 0, actualYtd: 0 });
  const byKey = new Map<string, Bucket & { costCenterId: string | null; category: BudgetCategory }>();
  const byCategory = new Map<BudgetCategory, Bucket>(
    BUDGET_CATEGORIES.map((category) => [category, empty()]),
  );

  const bucketFor = (costCenterId: string | null, category: BudgetCategory) => {
    const key = `${costCenterId ?? ""}\u0000${category}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = { ...empty(), costCenterId, category };
      byKey.set(key, bucket);
    }
    return bucket;
  };

  for (const line of lines) {
    const bucket = bucketFor(line.costCenterId, line.category);
    bucket.plannedYear += line.plannedMinor;
    if (line.month <= throughMonth) bucket.plannedYtd += line.plannedMinor;
    const total = byCategory.get(line.category)!;
    total.plannedYear += line.plannedMinor;
    if (line.month <= throughMonth) total.plannedYtd += line.plannedMinor;
  }
  for (const actual of actuals) {
    if (actual.month > throughMonth) continue;
    bucketFor(actual.costCenterId, actual.category).actualYtd += actual.amountMinor;
    byCategory.get(actual.category)!.actualYtd += actual.amountMinor;
  }

  const categoryOrder = new Map(BUDGET_CATEGORIES.map((c, i) => [c, i]));
  const rows: VarianceRow[] = [...byKey.values()]
    .sort((a, b) => {
      const byCat = categoryOrder.get(a.category)! - categoryOrder.get(b.category)!;
      if (byCat !== 0) return byCat;
      if (a.costCenterId === b.costCenterId) return 0;
      if (a.costCenterId === null) return 1; // nieprzypisane na końcu
      if (b.costCenterId === null) return -1;
      return a.costCenterId < b.costCenterId ? -1 : 1;
    })
    .map((bucket) => ({
      costCenterId: bucket.costCenterId,
      ...varianceFields(
        bucket.category,
        bucket.plannedYear,
        bucket.plannedYtd,
        bucket.actualYtd,
        thresholdBps,
      ),
    }));

  const totals = BUDGET_CATEGORIES.map((category) => {
    const bucket = byCategory.get(category)!;
    return varianceFields(
      category,
      bucket.plannedYear,
      bucket.plannedYtd,
      bucket.actualYtd,
      thresholdBps,
    );
  });
  const totalOf = (category: BudgetCategory) =>
    totals.find((t) => t.category === category)!;

  const resultPlannedYear =
    totalOf("revenue").plannedYearMinor +
    totalOf("other_income").plannedYearMinor -
    totalOf("operating_cost").plannedYearMinor -
    totalOf("other_cost").plannedYearMinor;
  const resultPlannedYtd =
    totalOf("revenue").plannedYtdMinor +
    totalOf("other_income").plannedYtdMinor -
    totalOf("operating_cost").plannedYtdMinor -
    totalOf("other_cost").plannedYtdMinor;
  const resultActualYtd =
    totalOf("revenue").actualYtdMinor +
    totalOf("other_income").actualYtdMinor -
    totalOf("operating_cost").actualYtdMinor -
    totalOf("other_cost").actualYtdMinor;
  const resultVariance = resultActualYtd - resultPlannedYtd;

  return {
    throughMonth,
    thresholdBps,
    rows,
    totals,
    result: {
      plannedYearMinor: resultPlannedYear,
      plannedYtdMinor: resultPlannedYtd,
      actualYtdMinor: resultActualYtd,
      varianceMinor: resultVariance,
      variancePercent:
        resultPlannedYtd === 0
          ? null
          : percent1(resultVariance, Math.abs(resultPlannedYtd)),
    },
    capex: totalOf("capex"),
  };
}

// ---------------------------------------------------------------------------
// Prognoza końca roku
// ---------------------------------------------------------------------------

export interface CategoryForecast {
  readonly category: BudgetCategory;
  readonly plannedYearMinor: number;
  readonly plannedYtdMinor: number;
  readonly actualYtdMinor: number;
  /** Plan miesięcy po throughMonth. */
  readonly planRemainingMinor: number;
  /**
   * Średnie miesięczne wykonanie YTD * pozostałe miesiące,
   * zaokrąglone do grosza; null gdy throughMonth = 0.
   */
  readonly runRateRemainingMinor: number | null;
  /** actualYtd + runRateRemaining; null gdy throughMonth = 0. */
  readonly runRateForecastMinor: number | null;
  /** Zobowiązania na pozostałą część roku (wejście, >= 0). */
  readonly commitmentsMinor: number;
  readonly forecastMinor: number;
  /** Prognoza vs plan roczny, dodatnia = korzystna. */
  readonly forecastVarianceMinor: number;
}

export interface ForecastResult {
  readonly throughMonth: number;
  readonly categories: CategoryForecast[];
  /** Wynik bez CAPEX. */
  readonly result: {
    readonly plannedYearMinor: number;
    readonly actualYtdMinor: number;
    readonly forecastMinor: number;
    readonly varianceMinor: number;
  };
  readonly capex: CategoryForecast;
}

/**
 * Prognoza końca roku per kategoria:
 * - koszty/CAPEX: actualYtd + max(planRemaining, runRateRemaining,
 *   commitments) — zobowiązania i bieżące tempo nie znikają tylko
 *   dlatego, że plan na resztę roku jest niższy;
 * - przychody: actualYtd + planRemaining, a od 3 zamkniętych
 *   miesięcy konserwatywnie actualYtd + min(planRemaining,
 *   max(0, runRateRemaining)) — wolniejsze tempo obniża prognozę,
 *   szybsze jej nie podnosi.
 * `commitmentsMinorByCategory` to już zaciągnięte zobowiązania na
 * pozostałą część roku (np. umowy, zamówienia), w groszach.
 */
export function forecastYearEnd(
  lines: readonly BudgetLineInput[],
  actuals: readonly ActualInput[],
  throughMonth: number,
  commitmentsMinorByCategory: Partial<Record<BudgetCategory, number>> = {},
): ForecastResult {
  assertThroughMonth(throughMonth);
  const remainingMonths = 12 - throughMonth;

  const categories = BUDGET_CATEGORIES.map((category) => {
    let plannedYear = 0;
    let plannedYtd = 0;
    let planRemaining = 0;
    for (const line of lines) {
      if (line.category !== category) continue;
      plannedYear += line.plannedMinor;
      if (line.month <= throughMonth) plannedYtd += line.plannedMinor;
      else planRemaining += line.plannedMinor;
    }
    let actualYtd = 0;
    for (const actual of actuals) {
      if (actual.category === category && actual.month <= throughMonth) {
        actualYtd += actual.amountMinor;
      }
    }
    const runRateRemaining =
      throughMonth > 0
        ? Math.round((actualYtd / throughMonth) * remainingMonths)
        : null;
    const commitments = Math.max(0, commitmentsMinorByCategory[category] ?? 0);

    let forecast: number;
    if (isIncomeCategory(category)) {
      const remaining =
        throughMonth >= 3 && runRateRemaining !== null
          ? Math.min(planRemaining, Math.max(0, runRateRemaining))
          : planRemaining;
      forecast = actualYtd + remaining;
    } else {
      forecast =
        actualYtd +
        Math.max(planRemaining, runRateRemaining ?? 0, commitments);
    }

    return {
      category,
      plannedYearMinor: plannedYear,
      plannedYtdMinor: plannedYtd,
      actualYtdMinor: actualYtd,
      planRemainingMinor: planRemaining,
      runRateRemainingMinor: runRateRemaining,
      runRateForecastMinor:
        runRateRemaining === null ? null : actualYtd + runRateRemaining,
      commitmentsMinor: commitments,
      forecastMinor: forecast,
      forecastVarianceMinor: favorableVariance(category, plannedYear, forecast),
    } satisfies CategoryForecast;
  });

  const of = (category: BudgetCategory) =>
    categories.find((c) => c.category === category)!;
  const resultPlannedYear =
    of("revenue").plannedYearMinor +
    of("other_income").plannedYearMinor -
    of("operating_cost").plannedYearMinor -
    of("other_cost").plannedYearMinor;
  const resultActualYtd =
    of("revenue").actualYtdMinor +
    of("other_income").actualYtdMinor -
    of("operating_cost").actualYtdMinor -
    of("other_cost").actualYtdMinor;
  const resultForecast =
    of("revenue").forecastMinor +
    of("other_income").forecastMinor -
    of("operating_cost").forecastMinor -
    of("other_cost").forecastMinor;

  return {
    throughMonth,
    categories,
    result: {
      plannedYearMinor: resultPlannedYear,
      actualYtdMinor: resultActualYtd,
      forecastMinor: resultForecast,
      varianceMinor: resultForecast - resultPlannedYear,
    },
    capex: of("capex"),
  };
}

// ---------------------------------------------------------------------------
// KPI controllingowe
// ---------------------------------------------------------------------------

export interface ControllingKpiInput {
  readonly revenueMinor: number;
  readonly operatingCostMinor: number;
  readonly fixedCostMinor: number;
  readonly variableCostMinor: number;
  /** Amortyzacja zawarta w kosztach operacyjnych; null = brak danych. */
  readonly depreciationMinor: number | null;
  readonly receivablesMinor: number | null;
  readonly payablesMinor: number | null;
  /** Koszt zakupów w okresie (mianownik DPO); null = brak danych. */
  readonly purchaseCostMinor: number | null;
  readonly cashMinor: number | null;
  readonly periodDays: number;
}

export interface ControllingKpis {
  /** revenue - operatingCost. */
  readonly resultMinor: number;
  readonly marginPercent: number | null;
  /** result + depreciation; null gdy brak amortyzacji. */
  readonly ebitdaMinor: number | null;
  readonly ebitdaMarginPercent: number | null;
  /** fixed / (fixed + variable) * 100. */
  readonly fixedSharePercent: number | null;
  /**
   * Próg rentowności: fixed / ((revenue - variable) / revenue),
   * zaokrąglony do grosza; null gdy marża kontrybucyjna niedodatnia.
   */
  readonly breakEvenRevenueMinor: number | null;
  /** receivables / revenue * periodDays, 1 miejsce po przecinku. */
  readonly dsoDays: number | null;
  /** payables / purchaseCost * periodDays, 1 miejsce po przecinku. */
  readonly dpoDays: number | null;
  /**
   * cash / średni miesięczny koszt operacyjny, gdzie średni miesiąc
   * to operatingCost / periodDays * (365/12); 1 miejsce po przecinku.
   */
  readonly liquidityMonths: number | null;
  /** Polskie notatki o brakach danych i niedostępnych wskaźnikach. */
  readonly notesPl: string[];
}

export function controllingKpis(input: ControllingKpiInput): ControllingKpis {
  const notesPl: string[] = [];
  const resultMinor = input.revenueMinor - input.operatingCostMinor;
  const hasRevenue = input.revenueMinor > 0;
  const hasPeriod = input.periodDays > 0;

  if (!hasRevenue) {
    notesPl.push(
      "Brak dodatnich przychodów w okresie — marże i próg rentowności niedostępne.",
    );
  }
  if (!hasPeriod) {
    notesPl.push(
      "Nieprawidłowa długość okresu — DSO, DPO i płynność niedostępne.",
    );
  }
  if (input.fixedCostMinor + input.variableCostMinor !== input.operatingCostMinor) {
    notesPl.push(
      "Suma kosztów stałych i zmiennych różni się od kosztów operacyjnych — część kosztów nie ma klasyfikacji fixed/variable.",
    );
  }

  let ebitdaMinor: number | null = null;
  if (input.depreciationMinor === null) {
    notesPl.push("Brak danych o amortyzacji — EBITDA niedostępna.");
  } else {
    ebitdaMinor = resultMinor + input.depreciationMinor;
  }

  let breakEvenRevenueMinor: number | null = null;
  if (hasRevenue) {
    const contributionMinor = input.revenueMinor - input.variableCostMinor;
    if (contributionMinor <= 0) {
      notesPl.push(
        "Koszty zmienne pochłaniają całość przychodów — próg rentowności nie istnieje przy bieżącej strukturze.",
      );
    } else {
      breakEvenRevenueMinor = Math.round(
        (input.fixedCostMinor * input.revenueMinor) / contributionMinor,
      );
    }
  }

  let dsoDays: number | null = null;
  if (input.receivablesMinor === null) {
    notesPl.push("Brak salda należności — DSO niedostępne.");
  } else if (hasRevenue && hasPeriod) {
    dsoDays = round1(
      (input.receivablesMinor / input.revenueMinor) * input.periodDays,
    );
  }

  let dpoDays: number | null = null;
  if (input.payablesMinor === null || input.purchaseCostMinor === null) {
    notesPl.push("Brak salda zobowiązań lub kosztu zakupów — DPO niedostępne.");
  } else if (input.purchaseCostMinor > 0 && hasPeriod) {
    dpoDays = round1(
      (input.payablesMinor / input.purchaseCostMinor) * input.periodDays,
    );
  } else if (input.purchaseCostMinor <= 0) {
    notesPl.push("Brak kosztu zakupów w okresie — DPO niedostępne.");
  }

  let liquidityMonths: number | null = null;
  if (input.cashMinor === null) {
    notesPl.push("Brak salda gotówki — płynność w miesiącach niedostępna.");
  } else if (input.operatingCostMinor > 0 && hasPeriod) {
    const avgMonthlyOperatingMinor =
      (input.operatingCostMinor / input.periodDays) * (365 / 12);
    liquidityMonths = round1(input.cashMinor / avgMonthlyOperatingMinor);
  } else if (input.operatingCostMinor <= 0) {
    notesPl.push(
      "Brak kosztów operacyjnych w okresie — płynność w miesiącach niedostępna.",
    );
  }

  return {
    resultMinor,
    marginPercent: hasRevenue ? percent1(resultMinor, input.revenueMinor) : null,
    ebitdaMinor,
    ebitdaMarginPercent:
      ebitdaMinor !== null && hasRevenue
        ? percent1(ebitdaMinor, input.revenueMinor)
        : null,
    fixedSharePercent: percent1(
      input.fixedCostMinor,
      input.fixedCostMinor + input.variableCostMinor,
    ),
    breakEvenRevenueMinor,
    dsoDays,
    dpoDays,
    liquidityMonths,
    notesPl,
  };
}

// ---------------------------------------------------------------------------
// Rentowność centrów
// ---------------------------------------------------------------------------

export interface CenterProfitability {
  readonly costCenterId: string | null;
  /** revenue + other_income, wykonanie YTD. */
  readonly revenueMinor: number;
  readonly plannedRevenueMinor: number;
  /** operating_cost + other_cost (bez CAPEX), wykonanie YTD. */
  readonly costMinor: number;
  readonly plannedCostMinor: number;
  /** CAPEX osobno, wykonanie YTD. */
  readonly capexMinor: number;
  readonly plannedCapexMinor: number;
  readonly resultMinor: number;
  readonly plannedResultMinor: number;
  /** result / revenue * 100; null gdy revenue <= 0. */
  readonly marginPercent: number | null;
}

/**
 * Rentowność per centrum do throughMonth włącznie. Centrum null
 * (nieprzypisane) pojawia się tylko, gdy ma plan lub wykonanie YTD,
 * i jest zawsze ostatnie.
 */
export function centerProfitability(
  lines: readonly BudgetLineInput[],
  actuals: readonly ActualInput[],
  throughMonth: number,
): CenterProfitability[] {
  assertThroughMonth(throughMonth);

  interface Bucket {
    revenue: number;
    plannedRevenue: number;
    cost: number;
    plannedCost: number;
    capex: number;
    plannedCapex: number;
  }
  const buckets = new Map<string, Bucket & { costCenterId: string | null }>();
  const bucketFor = (costCenterId: string | null) => {
    const key = costCenterId ?? "";
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        costCenterId,
        revenue: 0,
        plannedRevenue: 0,
        cost: 0,
        plannedCost: 0,
        capex: 0,
        plannedCapex: 0,
      };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  for (const line of lines) {
    if (line.month > throughMonth) continue;
    const bucket = bucketFor(line.costCenterId);
    if (isIncomeCategory(line.category)) bucket.plannedRevenue += line.plannedMinor;
    else if (line.category === "capex") bucket.plannedCapex += line.plannedMinor;
    else bucket.plannedCost += line.plannedMinor;
  }
  for (const actual of actuals) {
    if (actual.month > throughMonth) continue;
    const bucket = bucketFor(actual.costCenterId);
    if (isIncomeCategory(actual.category)) bucket.revenue += actual.amountMinor;
    else if (actual.category === "capex") bucket.capex += actual.amountMinor;
    else bucket.cost += actual.amountMinor;
  }

  return [...buckets.values()]
    .sort((a, b) => {
      if (a.costCenterId === b.costCenterId) return 0;
      if (a.costCenterId === null) return 1;
      if (b.costCenterId === null) return -1;
      return a.costCenterId < b.costCenterId ? -1 : 1;
    })
    .map((bucket) => {
      const resultMinor = bucket.revenue - bucket.cost;
      return {
        costCenterId: bucket.costCenterId,
        revenueMinor: bucket.revenue,
        plannedRevenueMinor: bucket.plannedRevenue,
        costMinor: bucket.cost,
        plannedCostMinor: bucket.plannedCost,
        capexMinor: bucket.capex,
        plannedCapexMinor: bucket.plannedCapex,
        resultMinor,
        plannedResultMinor: bucket.plannedRevenue - bucket.plannedCost,
        marginPercent:
          bucket.revenue > 0 ? percent1(resultMinor, bucket.revenue) : null,
      };
    });
}

// ---------------------------------------------------------------------------
// Import CSV budżetu
// ---------------------------------------------------------------------------

export interface BudgetCsvRow {
  readonly centerCode: string | null;
  readonly category: BudgetCategory;
  readonly accountCode: string | null;
  readonly month: number;
  readonly plannedMinor: number;
  readonly costBehavior: CostBehavior;
}

export interface BudgetCsvParseResult {
  readonly rows: BudgetCsvRow[];
  /** Błędy per linia (polskie komunikaty z numerem linii). */
  readonly errors: string[];
}

const CSV_COLUMNS = [
  "center_code",
  "category",
  "account_code",
  "month",
  "amount",
  "cost_behavior",
] as const;

/** Dzieli linię CSV z obsługą pól w cudzysłowach ("..." i "" = "). */
function splitCsvLine(line: string, separator: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"' && current.trim() === "") {
      inQuotes = true;
      current = "";
    } else if (ch === separator) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * Polska kwota -> grosze, arytmetyka na stringach (bez floatów).
 * Akceptuje m.in. "1 000,50", "1.000,50", "1000,5", "1000.50",
 * spacje nierozdzielające i sufiks zł/PLN. Zwraca null przy błędzie;
 * więcej niż 2 miejsca po przecinku to błąd (bez cichego
 * zaokrąglania), kwoty ujemne odrzucane przez wywołującego.
 */
function parsePolishAmountMinor(raw: string): number | null {
  let text = raw.trim().replace(/(zł|pln)$/i, "").trim();
  text = text.replace(/[\s\u00a0\u202f]/g, "");
  if (text === "") return null;

  const negative = text.startsWith("-");
  if (negative || text.startsWith("+")) text = text.slice(1);
  if (!/^[\d.,]+$/.test(text)) return null;

  let integerPart: string;
  let fractionPart = "";
  const hasComma = text.includes(",");
  const hasDot = text.includes(".");
  if (hasComma && hasDot) {
    // Kropki = tysiące, przecinek = część dziesiętna.
    const parts = text.replace(/\./g, "").split(",");
    if (parts.length !== 2) return null;
    [integerPart, fractionPart] = parts;
  } else if (hasComma) {
    const parts = text.split(",");
    if (parts.length !== 2) return null;
    [integerPart, fractionPart] = parts;
  } else if (hasDot) {
    if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
      integerPart = text.replace(/\./g, ""); // same tysiące, bez groszy
    } else {
      const parts = text.split(".");
      if (parts.length !== 2) return null;
      [integerPart, fractionPart] = parts;
    }
  } else {
    integerPart = text;
  }

  if (!/^\d+$/.test(integerPart)) return null;
  if (fractionPart !== "" && !/^\d{1,2}$/.test(fractionPart)) return null;
  const minor =
    Number(integerPart) * 100 + Number(fractionPart.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(minor)) return null;
  return negative ? -minor : minor;
}

function parseCostBehavior(raw: string): CostBehavior | null {
  const value = raw.trim().toLowerCase();
  if (value === "" || value === "na" || value === "n/d" || value === "brak") {
    return "na";
  }
  if (value === "fixed" || value === "stały" || value === "staly") return "fixed";
  if (value === "variable" || value === "zmienny") return "variable";
  return null;
}

/**
 * Parsuje CSV budżetu. Nagłówek (wymagany):
 * center_code;category;account_code;month;amount;cost_behavior
 * Separator ';' albo ',' wykrywany z nagłówka; kolejność kolumn
 * dowolna, account_code i cost_behavior opcjonalne. Pusty
 * center_code/account_code = null. Kwoty w formacie polskim
 * ("1 000,50"). Błędne linie trafiają do errors z numerem linii
 * i są pomijane; funkcja nigdy nie rzuca.
 */
export function parseBudgetCsv(text: string): BudgetCsvParseResult {
  const rows: BudgetCsvRow[] = [];
  const errors: string[] = [];
  try {
    const lines = text.replace(/^\ufeff/, "").split(/\r\n|\r|\n/);
    const headerIndex = lines.findIndex((line) => line.trim() !== "");
    if (headerIndex === -1) {
      return { rows, errors: ["Pusty plik CSV — brak nagłówka."] };
    }
    const headerLine = lines[headerIndex];
    const separator =
      (headerLine.match(/;/g)?.length ?? 0) >=
      (headerLine.match(/,/g)?.length ?? 0)
        ? ";"
        : ",";
    const header = splitCsvLine(headerLine, separator).map((field) =>
      field.trim().toLowerCase(),
    );
    const columnIndex = new Map<string, number>();
    header.forEach((name, index) => {
      if ((CSV_COLUMNS as readonly string[]).includes(name)) {
        columnIndex.set(name, index);
      } else if (name !== "") {
        errors.push(
          `Linia ${headerIndex + 1}: nieznana kolumna „${name}” — pominięta.`,
        );
      }
    });
    const required = ["center_code", "category", "month", "amount"];
    const missing = required.filter((name) => !columnIndex.has(name));
    if (missing.length > 0) {
      errors.push(
        `Linia ${headerIndex + 1}: brak wymaganych kolumn: ${missing.join(", ")}. Oczekiwany nagłówek: ${CSV_COLUMNS.join(separator)}.`,
      );
      return { rows, errors };
    }

    const field = (fields: string[], name: string): string => {
      const index = columnIndex.get(name);
      return index === undefined ? "" : (fields[index] ?? "");
    };

    for (let i = headerIndex + 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim() === "") continue;
      const lineNo = i + 1;
      const fields = splitCsvLine(line, separator);
      if (fields.length > header.length) {
        errors.push(
          `Linia ${lineNo}: za dużo pól (${fields.length} zamiast ${header.length}).`,
        );
        continue;
      }

      const categoryRaw = field(fields, "category").trim();
      if (!(BUDGET_CATEGORIES as readonly string[]).includes(categoryRaw)) {
        errors.push(
          `Linia ${lineNo}: nieprawidłowa kategoria „${categoryRaw}” (dozwolone: ${BUDGET_CATEGORIES.join(", ")}).`,
        );
        continue;
      }
      const monthRaw = field(fields, "month").trim();
      const month = /^\d{1,2}$/.test(monthRaw) ? Number(monthRaw) : NaN;
      if (!Number.isInteger(month) || month < 1 || month > 12) {
        errors.push(
          `Linia ${lineNo}: nieprawidłowy miesiąc „${monthRaw}” (dozwolone 1–12).`,
        );
        continue;
      }
      const amountRaw = field(fields, "amount");
      const plannedMinor = parsePolishAmountMinor(amountRaw);
      if (plannedMinor === null) {
        errors.push(
          `Linia ${lineNo}: nieprawidłowa kwota „${amountRaw.trim()}” (oczekiwany format np. 1 000,50).`,
        );
        continue;
      }
      if (plannedMinor < 0) {
        errors.push(
          `Linia ${lineNo}: kwota planu nie może być ujemna („${amountRaw.trim()}”).`,
        );
        continue;
      }
      const costBehavior = parseCostBehavior(field(fields, "cost_behavior"));
      if (costBehavior === null) {
        errors.push(
          `Linia ${lineNo}: nieprawidłowe cost_behavior „${field(fields, "cost_behavior").trim()}” (dozwolone: fixed, variable, na).`,
        );
        continue;
      }

      const centerCode = field(fields, "center_code").trim();
      const accountCode = field(fields, "account_code").trim();
      rows.push({
        centerCode: centerCode === "" ? null : centerCode,
        category: categoryRaw as BudgetCategory,
        accountCode: accountCode === "" ? null : accountCode,
        month,
        plannedMinor,
        costBehavior,
      });
    }
  } catch {
    errors.push("Nie udało się przetworzyć pliku CSV.");
  }
  return { rows, errors };
}

// ---------------------------------------------------------------------------
// Miękka blokada wydatku ponad budżet
// ---------------------------------------------------------------------------

export type ExpenseCheckStatus =
  | "within_budget"
  | "soft_block"
  | "soft_block_justified";

export interface ExpenseCheckResult {
  readonly status: ExpenseCheckStatus;
  /** planned - actual - amount; ujemne = przekroczenie planu YTD. */
  readonly remainingMinor: number;
  /** O ile wydatek przekracza plan YTD (0 w ramach budżetu). */
  readonly overByMinor: number;
  readonly justificationAccepted: boolean;
}

/**
 * Kontrola wydatku względem planu YTD. W ramach planu (także
 * dokładnie na granicy) — 'within_budget'. Ponad plan wymagane
 * jest uzasadnienie min. 10 znaków po przycięciu: z nim
 * 'soft_block_justified' (wydatek może przejść, ślad w
 * budget_expense_checks), bez niego 'soft_block'.
 */
export function evaluateExpenseCheck(input: {
  readonly plannedYtdMinor: number;
  readonly actualYtdMinor: number;
  readonly amountMinor: number;
  readonly justification?: string | null;
}): ExpenseCheckResult {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new RangeError(
      `amountMinor musi być dodatnią liczbą całkowitą groszy, otrzymano ${input.amountMinor}`,
    );
  }
  const remainingMinor =
    input.plannedYtdMinor - input.actualYtdMinor - input.amountMinor;
  const overByMinor = Math.max(0, -remainingMinor);
  const justificationAccepted =
    (input.justification ?? "").trim().length >= 10;
  const status: ExpenseCheckStatus =
    overByMinor === 0
      ? "within_budget"
      : justificationAccepted
        ? "soft_block_justified"
        : "soft_block";
  return { status, remainingMinor, overByMinor, justificationAccepted };
}
