/**
 * SALDO PROJECTS & TIME — projekty, zadania, kamienie milowe,
 * czas pracy, stawki godzinowe, fakturowanie czasu i rentowność.
 *
 * Czysta, deterministyczna domena: kwoty to integer minor units
 * (grosze), czas to integer minuty, stawki to grosze za godzinę.
 * Kwota za czas liczona jest arytmetyką całkowitą z zaokrągleniem
 * połówkowym (half-up): floor((minuty * stawka + 30) / 60), więc
 * wynik odtwarza się co do grosza z (minuty, stawka). Brak danych
 * daje null, nigdy zgadywaną liczbę.
 */

export const PROJECT_STATUSES = [
  "planned", "active", "on_hold", "completed", "cancelled",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const TASK_STATUSES = [
  "todo", "in_progress", "done", "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const MILESTONE_STATUSES = ["pending", "done", "cancelled"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export const TIME_ENTRY_STATUSES = [
  "draft", "submitted", "approved", "rejected",
] as const;
export type TimeEntryStatus = (typeof TIME_ENTRY_STATUSES)[number];

export const PROJECT_STATUS_LABELS_PL: Record<ProjectStatus, string> = {
  planned: "Planowany",
  active: "Aktywny",
  on_hold: "Wstrzymany",
  completed: "Zakończony",
  cancelled: "Anulowany",
};

/** Procent z 1 miejscem po przecinku; null przy mianowniku 0. */
function percent1(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  const value = Math.round((numerator / denominator) * 1000) / 10;
  return value === 0 ? 0 : value;
}

/**
 * Kwota za czas pracy: minuty × stawka godzinowa / 60, zaokrąglenie
 * połówkowe w górę, arytmetyka całkowita (bez floatów w wyniku).
 */
export function timeAmountMinor(minutes: number, hourlyRateMinor: number): number {
  if (!Number.isInteger(minutes) || minutes < 0) {
    throw new RangeError(`minutes musi być nieujemną liczbą całkowitą, otrzymano ${minutes}`);
  }
  if (!Number.isInteger(hourlyRateMinor) || hourlyRateMinor < 0) {
    throw new RangeError(`hourlyRateMinor musi być nieujemną liczbą całkowitą, otrzymano ${hourlyRateMinor}`);
  }
  return Math.floor((minutes * hourlyRateMinor + 30) / 60);
}

/** Minuty z timera: od startu do stopu, zaokrąglenie w górę do pełnej minuty. */
export function timerMinutes(startedAtIso: string, stoppedAtIso: string): number {
  const start = Date.parse(startedAtIso);
  const stop = Date.parse(stoppedAtIso);
  if (!Number.isFinite(start) || !Number.isFinite(stop) || stop < start) {
    throw new RangeError("Nieprawidłowy przedział timera.");
  }
  return Math.ceil((stop - start) / 60000);
}

export interface RateResolution {
  readonly billableRateMinor: number | null;
  readonly costRateMinor: number | null;
  readonly source: "employee" | "project" | "default" | "none";
}

/**
 * Rozstrzygnięcie stawek wpisu czasu: stawka pracownika w projekcie
 * wygrywa ze stawką projektową (wiersz bez pracownika), a ta
 * z domyślnymi stawkami projektu. Null = brak stawki (wpis można
 * zapisać, ale nie da się go wycenić ani zafakturować).
 */
export function resolveRates(input: {
  employeeRate: { billableRateMinor: number; costRateMinor: number } | null;
  projectRate: { billableRateMinor: number; costRateMinor: number } | null;
  defaultBillableRateMinor: number | null;
  defaultCostRateMinor: number | null;
}): RateResolution {
  if (input.employeeRate) {
    return {
      billableRateMinor: input.employeeRate.billableRateMinor,
      costRateMinor: input.employeeRate.costRateMinor,
      source: "employee",
    };
  }
  if (input.projectRate) {
    return {
      billableRateMinor: input.projectRate.billableRateMinor,
      costRateMinor: input.projectRate.costRateMinor,
      source: "project",
    };
  }
  if (input.defaultBillableRateMinor !== null || input.defaultCostRateMinor !== null) {
    return {
      billableRateMinor: input.defaultBillableRateMinor,
      costRateMinor: input.defaultCostRateMinor,
      source: "default",
    };
  }
  return { billableRateMinor: null, costRateMinor: null, source: "none" };
}

// ---------------------------------------------------------------------------
// Budżet projektu i alerty
// ---------------------------------------------------------------------------

export type BudgetAlert = "over" | "threshold" | "none";

export interface ProjectBudgetUsage {
  readonly budgetMinutes: number | null;
  readonly usedMinutes: number;
  /** used / budget * 100; null bez budżetu godzin. */
  readonly usedMinutesPercent: number | null;
  readonly budgetCostMinor: number | null;
  readonly usedCostMinor: number;
  readonly usedCostPercent: number | null;
  /** Gorszy z alertów (godziny, koszty). */
  readonly alert: BudgetAlert;
  readonly minutesAlert: BudgetAlert;
  readonly costAlert: BudgetAlert;
}

function alertForUsage(
  used: number, budget: number | null, thresholdBps: number,
): BudgetAlert {
  if (budget === null || budget === 0) return used > 0 && budget === 0 ? "over" : "none";
  if (used > budget) return "over";
  if (used * 10000 >= budget * thresholdBps) return "threshold";
  return "none";
}

const ALERT_RANK: Record<BudgetAlert, number> = { none: 0, threshold: 1, over: 2 };

export function projectBudgetUsage(input: {
  budgetMinutes: number | null;
  budgetCostMinor: number | null;
  usedMinutes: number;
  usedCostMinor: number;
  thresholdBps?: number;
}): ProjectBudgetUsage {
  const thresholdBps = input.thresholdBps ?? 9000;
  const minutesAlert = alertForUsage(input.usedMinutes, input.budgetMinutes, thresholdBps);
  const costAlert = alertForUsage(input.usedCostMinor, input.budgetCostMinor, thresholdBps);
  return {
    budgetMinutes: input.budgetMinutes,
    usedMinutes: input.usedMinutes,
    usedMinutesPercent: input.budgetMinutes
      ? percent1(input.usedMinutes, input.budgetMinutes)
      : null,
    budgetCostMinor: input.budgetCostMinor,
    usedCostMinor: input.usedCostMinor,
    usedCostPercent: input.budgetCostMinor
      ? percent1(input.usedCostMinor, input.budgetCostMinor)
      : null,
    alert: ALERT_RANK[minutesAlert] >= ALERT_RANK[costAlert] ? minutesAlert : costAlert,
    minutesAlert,
    costAlert,
  };
}

// ---------------------------------------------------------------------------
// Rentowność projektu
// ---------------------------------------------------------------------------

export interface ProfitabilityEntry {
  readonly minutes: number;
  readonly billable: boolean;
  readonly hourlyRateMinor: number | null;
  readonly costRateMinor: number | null;
  readonly invoiced: boolean;
}

export interface ProjectProfitability {
  /** Przychód: faktury z czasu (netto) + jawne wpisy przychodu. */
  readonly revenueMinor: number;
  /** Wartość zatwierdzonego czasu fakturowalnego jeszcze bez faktury. */
  readonly unbilledMinor: number;
  /** Koszt czasu: wszystkie wpisy (fakturowalne i nie) po stawce kosztowej. */
  readonly timeCostMinor: number;
  /** Jawne koszty bezpośrednie. */
  readonly directCostMinor: number;
  readonly totalCostMinor: number;
  /** revenue - totalCost. */
  readonly marginMinor: number;
  /** margin / revenue * 100; null bez przychodu. */
  readonly marginPercent: number | null;
  readonly billableMinutes: number;
  readonly nonBillableMinutes: number;
  readonly totalMinutes: number;
  /** Udział czasu fakturowalnego w całości; null bez czasu. */
  readonly billableSharePercent: number | null;
}

/**
 * Rentowność z zatwierdzonych wpisów czasu. Przychód liczony jest
 * z faktur (invoiceRevenueMinor przekazuje warstwa aplikacji jako
 * sumę netto faktur wygenerowanych z czasu projektu) i jawnych
 * wpisów przychodu; wpisy bez stawki kosztowej kosztują 0 i są
 * liczone w minutach, ale nie zaniżają marży zgadywaną stawką.
 */
export function projectProfitability(input: {
  entries: readonly ProfitabilityEntry[];
  invoiceRevenueMinor: number;
  otherRevenueMinor: number;
  directCostMinor: number;
}): ProjectProfitability {
  let timeCostMinor = 0;
  let unbilledMinor = 0;
  let billableMinutes = 0;
  let nonBillableMinutes = 0;
  for (const entry of input.entries) {
    if (entry.costRateMinor !== null) {
      timeCostMinor += timeAmountMinor(entry.minutes, entry.costRateMinor);
    }
    if (entry.billable) {
      billableMinutes += entry.minutes;
      if (!entry.invoiced && entry.hourlyRateMinor !== null) {
        unbilledMinor += timeAmountMinor(entry.minutes, entry.hourlyRateMinor);
      }
    } else {
      nonBillableMinutes += entry.minutes;
    }
  }
  const revenueMinor = input.invoiceRevenueMinor + input.otherRevenueMinor;
  const totalCostMinor = timeCostMinor + input.directCostMinor;
  const marginMinor = revenueMinor - totalCostMinor;
  const totalMinutes = billableMinutes + nonBillableMinutes;
  return {
    revenueMinor,
    unbilledMinor,
    timeCostMinor,
    directCostMinor: input.directCostMinor,
    totalCostMinor,
    marginMinor,
    marginPercent: percent1(marginMinor, revenueMinor),
    billableMinutes,
    nonBillableMinutes,
    totalMinutes,
    billableSharePercent: totalMinutes > 0
      ? percent1(billableMinutes, totalMinutes)
      : null,
  };
}

// ---------------------------------------------------------------------------
// Fakturowanie czasu: grupowanie pozycji
// ---------------------------------------------------------------------------

export interface BillableEntry {
  readonly id: string;
  readonly minutes: number;
  readonly hourlyRateMinor: number | null;
}

export interface InvoiceLineDraft {
  /** Identyfikatory wpisów objętych pozycją (jedna stawka). */
  readonly entryIds: readonly string[];
  readonly minutes: number;
  /** Ilość w milli-jednostkach godzin (minuty * 1000 / 60). */
  readonly quantityMilli: number;
  readonly unitNetMinor: number;
  /**
   * Netto pozycji tą samą formułą co computeLine faktur:
   * round-half-up(quantityMilli * unitNet / 1000) na BigInt, więc
   * faktura utworzona z tych pozycji ma identyczne netto co do
   * grosza — bez rozjazdu między wyceną czasu a dokumentem.
   */
  readonly netMinor: number;
}

/** round-half-up dla nieujemnego dzielenia BigInt (jak w fakturach). */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export function invoiceLineNetMinor(quantityMilli: number, unitNetMinor: number): number {
  return Number(
    divRoundHalfUp(BigInt(quantityMilli) * BigInt(unitNetMinor), 1000n),
  );
}

/**
 * Grupuje zatwierdzony, niezafakturowany czas fakturowalny w pozycje
 * faktury per stawka. Wpisy bez stawki blokują fakturowanie (błąd).
 */
export function groupBillableEntries(
  entries: readonly BillableEntry[],
): InvoiceLineDraft[] {
  const missing = entries.filter((e) => e.hourlyRateMinor === null);
  if (missing.length > 0) {
    throw new Error(
      `Wpisy czasu bez stawki godzinowej nie mogą trafić na fakturę (${missing.length}). Ustaw stawkę projektu lub pracownika.`,
    );
  }
  const byRate = new Map<number, BillableEntry[]>();
  for (const entry of entries) {
    const rate = entry.hourlyRateMinor as number;
    const list = byRate.get(rate) ?? [];
    list.push(entry);
    byRate.set(rate, list);
  }
  return [...byRate.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, list]) => {
      const minutes = list.reduce((sum, e) => sum + e.minutes, 0);
      const quantityMilli = Math.round((minutes * 1000) / 60);
      return {
        entryIds: list.map((e) => e.id),
        minutes,
        quantityMilli,
        unitNetMinor: rate,
        netMinor: invoiceLineNetMinor(quantityMilli, rate),
      };
    });
}

// ---------------------------------------------------------------------------
// Ewidencja czasu pracy (KP): dzień i nadgodziny
// ---------------------------------------------------------------------------

export const STANDARD_WORKDAY_MINUTES = 480;

/** Dni robocze (pon–pt) w przedziale dat włącznie, format YYYY-MM-DD. */
export function workingDays(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  let days = 0;
  for (let t = start; t <= end; t += 86400000) {
    const dow = new Date(t).getUTCDay();
    if (dow >= 1 && dow <= 5) days += 1;
  }
  return days;
}

export interface WorkRegisterDay {
  readonly date: string;
  readonly workedMinutes: number;
  /** Minuty ponad normę dobową 8h (informacyjnie, nie rozliczenie płacowe). */
  readonly overtimeMinutes: number;
  readonly absenceKind: string | null;
}

export function workRegisterDay(
  date: string,
  workedMinutes: number,
  absenceKind: string | null,
): WorkRegisterDay {
  return {
    date,
    workedMinutes,
    overtimeMinutes: Math.max(0, workedMinutes - STANDARD_WORKDAY_MINUTES),
    absenceKind,
  };
}
