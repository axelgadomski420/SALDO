/**
 * SALDO FIXED ASSETS — deterministic depreciation engine.
 *
 * Tax depreciation follows art. 22a–22o PIT / art. 16a–16o CIT and the
 * Wykaz rocznych stawek amortyzacyjnych (załącznik nr 1 to both acts).
 * Book depreciation (ustawa o rachunkowości art. 32) is a separate track:
 * the unit sets the period/rate itself, may use a residual value, and the
 * two tracks may legitimately differ. Money is integer grosze; monthly
 * write-offs are rounded half-up to the grosz and the final write-off
 * equalises the total to the depreciable base exactly.
 *
 * Sources: docs/FIXED_ASSETS.md (ISAP/MF, verified 2026-12-13).
 */

export type DepreciationMethod =
  | "linear"
  | "degressive"
  | "individual"
  | "one-off"
  | "none";

export type AssetKind = "fixed-asset" | "intangible";

export type AssetStatus = "active" | "disposed" | "liquidated";

export interface KstRate {
  readonly symbol: string;
  readonly name: string;
  /** Annual rate in basis points (30% = 3000). */
  readonly rateBps: number;
  readonly basis: string;
}

const WYKAZ = "Wykaz rocznych stawek amortyzacyjnych, załącznik nr 1 do ustawy o PIT i CIT";

/**
 * Verified seed of the most common Wykaz positions. This is NOT the whole
 * Wykaz: an asset outside the seed takes a manual rate with a written
 * justification, never a guessed one.
 */
export const KST_RATES: readonly KstRate[] = [
  { symbol: "11", name: "Budynki mieszkalne", rateBps: 150, basis: WYKAZ },
  { symbol: "10", name: "Budynki niemieszkalne", rateBps: 250, basis: WYKAZ },
  { symbol: "2", name: "Obiekty inżynierii lądowej i wodnej", rateBps: 450, basis: WYKAZ },
  { symbol: "3", name: "Kotły i maszyny energetyczne", rateBps: 700, basis: WYKAZ },
  { symbol: "4", name: "Maszyny, urządzenia i aparaty ogólnego zastosowania", rateBps: 1000, basis: WYKAZ },
  { symbol: "487", name: "Zespoły komputerowe", rateBps: 3000, basis: WYKAZ },
  { symbol: "5", name: "Maszyny i urządzenia specjalistyczne", rateBps: 1400, basis: WYKAZ },
  { symbol: "6", name: "Urządzenia techniczne", rateBps: 1000, basis: WYKAZ },
  { symbol: "741", name: "Samochody osobowe", rateBps: 2000, basis: WYKAZ },
  { symbol: "742", name: "Samochody ciężarowe", rateBps: 2000, basis: WYKAZ },
  { symbol: "743", name: "Ciągniki", rateBps: 1400, basis: WYKAZ },
  { symbol: "8", name: "Narzędzia, przyrządy, ruchomości i wyposażenie", rateBps: 2000, basis: WYKAZ },
];

export function kstRate(symbol: string): KstRate | null {
  const clean = symbol.trim();
  return (
    KST_RATES.find((r) => r.symbol === clean) ??
    // A detailed symbol (e.g. 487) falls back to its group seed only when
    // the group itself is seeded; the UI labels this as a suggestion.
    KST_RATES.find((r) => r.symbol === clean.slice(0, 1) && clean.length > 1) ??
    null
  );
}

/** Art. 22d/16d: initial value not exceeding 10 000 zł. */
export const LOW_VALUE_LIMIT_MINOR = 1_000_000;
/** Art. 22k ust. 14/16k ust. 14: factory-new assets, 100 000 zł/year. */
export const FACTORY_NEW_LIMIT_MINOR = 10_000_000;
/**
 * Art. 22k ust. 7/16k ust. 7: one-off write-off for small taxpayers and
 * businesses starting activity — równowartość 50 000 euro per year
 * (de minimis aid), converted at the NBP rate of the first working day
 * of October of the previous year, rounded to 1 000 zł. For 2026 the
 * limit is 213 000 zł. Only verified years are listed.
 */
export const DE_MINIMIS_ONE_OFF_LIMIT_MINOR: Readonly<Record<number, number>> = {
  2026: 21_300_000,
};

export interface DepreciationTrackInput {
  readonly method: DepreciationMethod;
  /** Annual rate bps for linear/degressive; ignored otherwise. */
  readonly rateBps: number;
  /** Degressive coefficient ×100 (200 = 2.0), statutory max 2.0. */
  readonly coefficientX100?: number;
  /** Individual method: total period in months. */
  readonly periodMonths?: number | null;
  /** Book track only: residual value not depreciated. */
  readonly residualMinor?: number;
}

export interface AssetEventInput {
  readonly kind: "improvement" | "suspension" | "disposal" | "liquidation";
  /** YYYY-MM-DD the event takes effect (improvement completed, etc.). */
  readonly date: string;
  /** Improvement: amount increasing the initial value. */
  readonly amountMinor?: number;
  /** Suspension: last suspended month YYYY-MM (inclusive). */
  readonly untilPeriod?: string | null;
}

export interface ScheduleEntry {
  readonly period: string; // YYYY-MM
  readonly amountMinor: number;
  readonly accumulatedMinor: number;
  readonly netBookValueMinor: number;
}

export interface AssetScheduleInput {
  readonly initialValueMinor: number;
  /** Commissioning / entry into the register, YYYY-MM-DD. */
  readonly commissionedDate: string;
  readonly track: DepreciationTrackInput;
  readonly events?: readonly AssetEventInput[];
  /** Generate at most this many monthly entries (default 600 = 50 years). */
  readonly maxMonths?: number;
}

function periodOf(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(period: string, months: number): string {
  const [y, m] = period.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

/** Half-up division for non-negative integers, exact via BigInt. */
function divRound(numerator: number, denominator: number): number {
  const n = BigInt(Math.round(numerator));
  const d = BigInt(denominator);
  return Number((n * 2n + d) / (d * 2n));
}

/**
 * Monthly depreciation schedule for one track.
 *
 * Rules encoded (tax track; the book track reuses the arithmetic):
 * - linear/degressive/individual start in the month AFTER commissioning
 *   (art. 22h ust. 1 pkt 1 PIT / 16h CIT);
 * - one-off write-off lands in the commissioning month (art. 22f ust. 3
 *   for ≤10 000 zł; art. 22k ust. 7/14 in the month of entry into the
 *   register or later in the same tax year — SALDO books it at entry);
 * - degressive: first tax year rate×coefficient on the initial value,
 *   later years on the opening net value; switches to linear in the
 *   year the linear annual write-off (initial × rate) reaches the
 *   degressive one (art. 22k ust. 1–2);
 * - an improvement raises the initial value; write-offs from the month
 *   after completion use the raised base (art. 22g ust. 17);
 * - suspended months produce no write-off and extend the schedule;
 * - disposal/liquidation: write-offs run through the disposal month
 *   inclusive (art. 22h ust. 1 pkt 1), then stop.
 */
export function depreciationSchedule(
  input: AssetScheduleInput,
): ScheduleEntry[] {
  const { track } = input;
  if (track.method === "none" || input.initialValueMinor <= 0) return [];
  const residual = Math.max(0, track.residualMinor ?? 0);
  const events = [...(input.events ?? [])].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const disposal = events.find(
    (e) => e.kind === "disposal" || e.kind === "liquidation",
  );
  const disposalPeriod = disposal ? periodOf(disposal.date) : null;
  const suspended = new Set<string>();
  for (const event of events) {
    if (event.kind !== "suspension") continue;
    const from = periodOf(event.date);
    const until = event.untilPeriod ?? from;
    for (let p = from; p <= until; p = addMonths(p, 1)) suspended.add(p);
  }
  const improvements = events.filter((e) => e.kind === "improvement");

  const commissionedPeriod = periodOf(input.commissionedDate);
  if (track.method === "one-off") {
    const amount = Math.max(0, input.initialValueMinor - residual);
    return amount > 0
      ? [
          {
            period: commissionedPeriod,
            amountMinor: amount,
            accumulatedMinor: amount,
            netBookValueMinor: input.initialValueMinor - amount,
          },
        ]
      : [];
  }

  const rateBps =
    track.method === "individual"
      ? Math.round(120_000 / Math.max(1, track.periodMonths ?? 60))
      : track.rateBps;
  if (rateBps <= 0) return [];
  const coefficient = Math.min(200, Math.max(100, track.coefficientX100 ?? 200));

  const entries: ScheduleEntry[] = [];
  let base = input.initialValueMinor; // current initial value (with improvements)
  let accumulated = 0;
  let period = addMonths(commissionedPeriod, 1);
  const maxMonths = input.maxMonths ?? 600;
  // Degressive state, recomputed each January (tax year).
  let degressiveAnnual: number | null = null;
  let switchedToLinear = track.method !== "degressive";
  let firstYear = true;

  for (let i = 0; i < maxMonths; i += 1) {
    if (disposalPeriod && period > disposalPeriod) break;
    // Improvements completed in an earlier month raise the base now.
    for (const improvement of improvements) {
      const effective = addMonths(periodOf(improvement.date), 1);
      if (effective === period) base += improvement.amountMinor ?? 0;
    }
    const remaining = base - residual - accumulated;
    if (remaining <= 0) break;
    if (suspended.has(period)) {
      period = addMonths(period, 1);
      continue;
    }

    const linearAnnual = divRound(base * rateBps, 10_000);
    let monthly: number;
    if (track.method === "degressive" && !switchedToLinear) {
      const isJanuary = period.endsWith("-01");
      if (degressiveAnnual === null || isJanuary) {
        const openingNet = base - accumulated;
        degressiveAnnual = firstYear
          ? divRound(base * rateBps * coefficient, 10_000 * 100)
          : divRound(openingNet * rateBps * coefficient, 10_000 * 100);
        if (!firstYear && linearAnnual >= degressiveAnnual) {
          switchedToLinear = true;
        }
        if (isJanuary) firstYear = false;
      }
      monthly = switchedToLinear
        ? divRound(linearAnnual, 12)
        : divRound(degressiveAnnual ?? linearAnnual, 12);
    } else {
      monthly = divRound(linearAnnual, 12);
    }
    if (monthly <= 0) monthly = remaining; // tiny base: finish, never stall
    const amount = Math.min(monthly, remaining);
    accumulated += amount;
    entries.push({
      period,
      amountMinor: amount,
      accumulatedMinor: accumulated,
      netBookValueMinor: base - accumulated,
    });
    period = addMonths(period, 1);
  }
  return entries;
}

export interface AssetValuation {
  readonly initialValueMinor: number;
  readonly accumulatedMinor: number;
  readonly netBookValueMinor: number;
  readonly fullyDepreciated: boolean;
}

/** Value of one track as of a period (inclusive), from the schedule. */
export function valueAsOf(
  input: AssetScheduleInput,
  asOfPeriod: string,
): AssetValuation {
  const improvements = (input.events ?? [])
    .filter(
      (e) => e.kind === "improvement" && periodOf(e.date) <= asOfPeriod,
    )
    .reduce((sum, e) => sum + (e.amountMinor ?? 0), 0);
  const initial = input.initialValueMinor + improvements;
  const schedule = depreciationSchedule(input);
  const accumulated = schedule
    .filter((e) => e.period <= asOfPeriod)
    .reduce((sum, e) => sum + e.amountMinor, 0);
  const residual = Math.max(0, input.track.residualMinor ?? 0);
  return {
    initialValueMinor: initial,
    accumulatedMinor: accumulated,
    netBookValueMinor: initial - accumulated,
    fullyDepreciated: initial - accumulated <= residual,
  };
}

/** Result on disposal: proceeds minus net book value (can be a loss). */
export function disposalResultMinor(
  proceedsMinor: number,
  netBookValueMinor: number,
): number {
  return proceedsMinor - netBookValueMinor;
}

export interface OneOffEligibility {
  readonly eligible: boolean;
  readonly route: "low-value" | "factory-new" | "de-minimis" | null;
  readonly reason: string;
}

/**
 * Whether a one-off tax write-off is available and under which route.
 * Annual limit consumption is checked by the service against the
 * register; this is the per-asset statutory gate.
 */
export function oneOffEligibility(input: {
  initialValueMinor: number;
  kstSymbol: string;
  factoryNew: boolean;
  smallTaxpayerOrStarting: boolean;
  passengerCar: boolean;
}): OneOffEligibility {
  if (input.initialValueMinor <= LOW_VALUE_LIMIT_MINOR) {
    return {
      eligible: true,
      route: "low-value",
      reason:
        "Wartość początkowa nie przekracza 10 000 zł (art. 22d ust. 1 / 16d ust. 1) — odpis jednorazowy albo koszt w miesiącu oddania do używania.",
    };
  }
  const group = Number(input.kstSymbol.trim().charAt(0));
  if (
    input.factoryNew &&
    ((group >= 3 && group <= 6) || group === 8) &&
    input.initialValueMinor >= LOW_VALUE_LIMIT_MINOR
  ) {
    return {
      eligible: true,
      route: "factory-new",
      reason:
        "Fabrycznie nowy środek z grup 3–6 albo 8 KŚT — jednorazowy odpis do 100 000 zł rocznie (art. 22k ust. 14 / 16k ust. 14).",
    };
  }
  if (
    input.smallTaxpayerOrStarting &&
    group >= 3 &&
    group <= 8 &&
    !input.passengerCar
  ) {
    return {
      eligible: true,
      route: "de-minimis",
      reason:
        "Mały podatnik albo rozpoczynający działalność, grupy 3–8 KŚT bez samochodów osobowych — jednorazowy odpis do równowartości 50 000 euro rocznie w ramach pomocy de minimis (art. 22k ust. 7 / 16k ust. 7).",
    };
  }
  return {
    eligible: false,
    route: null,
    reason:
      "Brak podstawy do odpisu jednorazowego: wartość powyżej 10 000 zł, a warunki art. 22k ust. 7 albo ust. 14 (16k CIT) nie są spełnione.",
  };
}

export function validateAssetInput(input: {
  name: string;
  initialValueMinor: number;
  commissionedDate: string;
  taxMethod: DepreciationMethod;
  taxRateBps: number;
  rateJustification: string | null;
  kstSymbol: string;
}): string | null {
  if (!input.name.trim()) return "Podaj nazwę środka trwałego.";
  if (!Number.isInteger(input.initialValueMinor) || input.initialValueMinor <= 0)
    return "Wartość początkowa musi być dodatnią kwotą w groszach.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.commissionedDate))
    return "Data przyjęcia musi mieć format RRRR-MM-DD.";
  if (
    (input.taxMethod === "linear" || input.taxMethod === "degressive") &&
    input.taxRateBps <= 0
  )
    return "Podaj roczną stawkę amortyzacji podatkowej.";
  const seed = kstRate(input.kstSymbol);
  if (
    seed &&
    seed.symbol === input.kstSymbol.trim() &&
    input.taxRateBps !== seed.rateBps &&
    (input.taxMethod === "linear" || input.taxMethod === "degressive") &&
    !input.rateJustification?.trim()
  ) {
    return `Stawka różni się od Wykazu dla KŚT ${seed.symbol} (${seed.rateBps / 100}%) — podaj uzasadnienie (obniżenie/podwyższenie stawki, art. 22i ust. 2 i 5).`;
  }
  if (!seed && !input.rateJustification?.trim() && input.taxMethod !== "one-off" && input.taxMethod !== "none") {
    return "Symbol KŚT spoza zweryfikowanego seeda stawek — podaj stawkę ręcznie wraz z uzasadnieniem i podstawą z Wykazu.";
  }
  return null;
}

export { monthsBetween };
