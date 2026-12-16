/**
 * SALDO FILINGS — ZUS relief eligibility calculators.
 *
 * Audit position 1 (partial) and the relief part of package P1:
 * SALDO counted full and preferential contributions but had no
 * "mały ZUS plus" and no eligibility checks for the reliefs. All
 * three calculators below are deterministic condition checks — every
 * condition carries its article, every failure is reported as a
 * named reason (never a bare "no"), and amounts reuse the verified
 * payroll parameter sets (minimum wage, 30x cap) instead of new
 * hand-typed numbers.
 *
 * 1. Wakacje składkowe — art. 17a ustawy o systemie ubezpieczeń
 *    społecznych (from 1.11.2024): one month per calendar year with
 *    social contributions financed from the state budget; health
 *    contribution is NOT covered. Conditions: CEIDG micro-entrepreneur,
 *    ≤ 9 persons reported for insurance in the month preceding the
 *    application month, annual revenue ≤ EUR 2 000 000 equivalent,
 *    no activity for a former employer, application (RWS) filed in
 *    the month preceding the relief month.
 * 2. Ulga na start — art. 18 ust. 1 u.s.u.s.: 6 full calendar months
 *    without social contributions (health only); first business or
 *    ≥ 60 months since the previous one; not for a former employer.
 * 3. Mały ZUS plus — art. 18c u.s.u.s.: base = 50% of average monthly
 *    income of the previous year, clamped to [30% of minimum wage,
 *    60% of the forecast average wage]; revenue of the previous year
 *    ≤ 120 000 zł; business run ≥ 60 days in the previous year; max
 *    36 months within the last 60 months; not in the first year and
 *    not combined with ulga na start / preferential contributions.
 */
import { FILINGS_VERIFIED_AT, FILING_SOURCES, type LegalSource } from "./common.ts";
import { payrollParams } from "../payroll.ts";
import { addMonthsDate } from "./dates.ts";
import { addDays } from "../tax/calendar.ts";

export const WAKACJE_SOURCE: LegalSource = {
  legalBasisPl: "art. 17a ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
  sourceUrl: FILING_SOURCES.usus,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const ULGA_NA_START_SOURCE: LegalSource = {
  legalBasisPl: "art. 18 ust. 1 ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
  sourceUrl: FILING_SOURCES.usus,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const MALY_ZUS_SOURCE: LegalSource = {
  legalBasisPl: "art. 18c ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
  sourceUrl: FILING_SOURCES.usus,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export interface ReliefAssessment {
  readonly relief: "wakacje-skladkowe" | "ulga-na-start" | "maly-zus-plus";
  readonly eligible: boolean;
  /** Named reasons the relief does NOT apply; empty when eligible. */
  readonly failedConditionsPl: readonly string[];
  readonly source: LegalSource;
  readonly notePl: string;
}

/* ---------------------------- wakacje składkowe --------------------------- */

export const WAKACJE_MAX_INSURED = 9;
export const WAKACJE_REVENUE_LIMIT_EUR_MINOR = 200_000_000; // 2 000 000 EUR w groszach waluty

export interface WakacjeInput {
  readonly isCeidgEntrepreneur: boolean;
  /** Osoby zgłoszone do ubezpieczeń w miesiącu poprzedzającym miesiąc wniosku (w tym przedsiębiorca). */
  readonly insuredCountPrecedingMonth: number;
  /** Roczny przychód w przeliczeniu na EUR (grosze EUR) za rok właściwy dla wniosku. */
  readonly annualRevenueEurMinor: number;
  readonly worksForFormerEmployer: boolean;
  /** Czy w tym roku kalendarzowym wykorzystano już miesiąc wakacji składkowych. */
  readonly alreadyUsedThisYear: boolean;
  /** Miesiąc, którego ma dotyczyć zwolnienie (RRRR-MM). */
  readonly reliefMonth: string;
  /** Miesiąc złożenia wniosku RWS (RRRR-MM) — musi być miesiącem poprzedzającym. */
  readonly applicationMonth: string;
  /** Miesięczne składki społeczne przedsiębiorcy (grosze) — do oszacowania oszczędności. */
  readonly monthlySocialContributionsMinor: number;
}

export interface WakacjeAssessment extends ReliefAssessment {
  readonly relief: "wakacje-skladkowe";
  readonly savingsMinor: number;
  readonly applicationDeadline: string; // ostatni dzień miesiąca poprzedzającego
}

export function assessWakacjeSkladkowe(input: WakacjeInput): WakacjeAssessment {
  const failed: string[] = [];
  if (!input.isCeidgEntrepreneur) {
    failed.push("Wakacje składkowe przysługują tylko przedsiębiorcy wpisanemu do CEIDG (w tym wspólnikowi spółki cywilnej).");
  }
  if (input.insuredCountPrecedingMonth > WAKACJE_MAX_INSURED) {
    failed.push(`Przekroczony limit osób zgłoszonych do ubezpieczeń: ${input.insuredCountPrecedingMonth} > 9 (miesiąc poprzedzający miesiąc wniosku).`);
  }
  if (input.annualRevenueEurMinor > WAKACJE_REVENUE_LIMIT_EUR_MINOR) {
    failed.push("Roczny przychód przekracza równowartość 2 000 000 EUR.");
  }
  if (input.worksForFormerEmployer) {
    failed.push("Wykonywanie działalności na rzecz byłego pracodawcy wyłącza wakacje składkowe.");
  }
  if (input.alreadyUsedThisYear) {
    failed.push("W tym roku kalendarzowym wykorzystano już jeden miesiąc wakacji składkowych.");
  }
  const expectedApplicationMonth = previousMonth(input.reliefMonth);
  if (input.applicationMonth !== expectedApplicationMonth) {
    failed.push(`Wniosek RWS trzeba złożyć w miesiącu poprzedzającym miesiąc zwolnienia (dla ${input.reliefMonth} jest to ${expectedApplicationMonth}).`);
  }
  return {
    relief: "wakacje-skladkowe",
    eligible: failed.length === 0,
    failedConditionsPl: failed,
    source: WAKACJE_SOURCE,
    notePl:
      "Zwolnienie obejmuje składki społeczne za przedsiębiorcę (finansowane z budżetu państwa); składka zdrowotna i składki za pracowników/zleceniobiorców pozostają płatne.",
    savingsMinor: failed.length === 0 ? input.monthlySocialContributionsMinor : 0,
    applicationDeadline: lastDayOfMonth(expectedApplicationMonth),
  };
}

function previousMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const year = m === 1 ? y - 1 : y;
  const month = m === 1 ? 12 : m - 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function lastDayOfMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const day = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${period}-${String(day).padStart(2, "0")}`;
}

/* ------------------------------ ulga na start ----------------------------- */

export interface UlgaNaStartInput {
  /** Miesiące od zakończenia poprzedniej działalności; null = pierwsza działalność. */
  readonly monthsSincePreviousBusiness: number | null;
  readonly worksForFormerEmployer: boolean;
  readonly startDate: string; // YYYY-MM-DD
}

export interface UlgaNaStartAssessment extends ReliefAssessment {
  readonly relief: "ulga-na-start";
  /** Pierwszy i ostatni dzień okresu ulgi (6 pełnych miesięcy kalendarzowych). */
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  /** Od kiedy płatne składki preferencyjne / pełne po zakończeniu ulgi. */
  readonly afterReliefDate: string | null;
}

export function assessUlgaNaStart(input: UlgaNaStartInput): UlgaNaStartAssessment {
  const failed: string[] = [];
  if (input.monthsSincePreviousBusiness != null && input.monthsSincePreviousBusiness < 60) {
    failed.push(`Od zakończenia poprzedniej działalności minęło ${input.monthsSincePreviousBusiness} mies. — ulga wymaga przerwy co najmniej 60 miesięcy.`);
  }
  if (input.worksForFormerEmployer) {
    failed.push("Wykonywanie działalności na rzecz byłego pracodawcy (czynności jak w stosunku pracy, w bieżącym lub poprzednim roku) wyłącza ulgę na start.");
  }
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  if (failed.length === 0) {
    // 6 pełnych miesięcy kalendarzowych: start w trakcie miesiąca przesuwa
    // początek okresu na pierwszy dzień następnego miesiąca.
    const day = Number(input.startDate.slice(8, 10));
    periodFrom = day === 1 ? input.startDate : `${addMonthsDate(input.startDate, 1).slice(0, 8)}01`;
    periodTo = addDays(addMonthsDate(periodFrom, 6), -1);
  }
  return {
    relief: "ulga-na-start",
    eligible: failed.length === 0,
    failedConditionsPl: failed,
    source: ULGA_NA_START_SOURCE,
    notePl:
      "W okresie ulgi przedsiębiorca opłaca wyłącznie składkę zdrowotną; nie ma składek społecznych za siebie. Po uldze przysługują składki preferencyjne przez 24 miesiące (art. 18a), o ile spełnia warunki.",
    periodFrom,
    periodTo,
    afterReliefDate: periodTo ? addDays(periodTo, 1) : null,
  };
}

/* ------------------------------ mały ZUS plus ----------------------------- */

export const MALY_ZUS_REVENUE_LIMIT_MINOR = 12_000_000; // 120 000 zł
export const MALY_ZUS_MIN_DAYS_PREVIOUS_YEAR = 60;
export const MALY_ZUS_MAX_MONTHS_IN_60 = 36;

export interface MalyZusPlusInput {
  readonly year: number; // rok, dla którego liczona jest podstawa
  readonly previousYearRevenueMinor: number;
  readonly previousYearIncomeMinor: number;
  readonly daysActivePreviousYear: number;
  readonly monthsUsedInLast60: number;
  readonly isFirstYearOfBusiness: boolean;
  readonly currentlyOnStartOrPreferential: boolean;
  readonly worksForFormerEmployer: boolean;
  /** Karta podatkowa + zwolnienie podmiotowe z VAT jednocześnie (wyłączenie z art. 18c). */
  readonly taxCardWithVatExemption: boolean;
}

export interface MalyZusPlusAssessment extends ReliefAssessment {
  readonly relief: "maly-zus-plus";
  /** Wyliczona podstawa wymiaru składek społecznych (grosze); null gdy nie przysługuje/brak parametrów. */
  readonly contributionBaseMinor: number | null;
  readonly baseClampedTo: "minimum" | "maximum" | null;
}

export function assessMalyZusPlus(input: MalyZusPlusInput): MalyZusPlusAssessment {
  const failed: string[] = [];
  if (input.previousYearRevenueMinor > MALY_ZUS_REVENUE_LIMIT_MINOR) {
    failed.push("Przychód z poprzedniego roku przekracza 120 000 zł — warunek małego ZUS plus niespełniony.");
  }
  if (input.daysActivePreviousYear < MALY_ZUS_MIN_DAYS_PREVIOUS_YEAR) {
    failed.push(`Działalność w poprzednim roku prowadzono ${input.daysActivePreviousYear} dni — wymagane jest co najmniej 60 dni.`);
  }
  if (input.monthsUsedInLast60 >= MALY_ZUS_MAX_MONTHS_IN_60) {
    failed.push("Wykorzystano już 36 miesięcy małego ZUS plus w ciągu ostatnich 60 miesięcy.");
  }
  if (input.isFirstYearOfBusiness) {
    failed.push("Mały ZUS plus nie przysługuje w pierwszym roku prowadzenia działalności.");
  }
  if (input.currentlyOnStartOrPreferential) {
    failed.push("Małego ZUS plus nie łączy się z ulgą na start ani składkami preferencyjnymi w tym samym okresie.");
  }
  if (input.worksForFormerEmployer) {
    failed.push("Wykonywanie działalności na rzecz byłego pracodawcy wyłącza mały ZUS plus.");
  }
  if (input.taxCardWithVatExemption) {
    failed.push("Rozliczenie kartą podatkową przy jednoczesnym zwolnieniu podmiotowym z VAT wyłącza mały ZUS plus.");
  }
  const params = payrollParams(input.year);
  let base: number | null = null;
  let clamped: "minimum" | "maximum" | null = null;
  if (failed.length === 0) {
    if (!params) {
      failed.push(`Brak zweryfikowanych parametrów ZUS na rok ${input.year} — podstawy nie wyliczono (bez zgadywania).`);
    } else if (input.daysActivePreviousYear > 0) {
      // przeciętny miesięczny dochód = dochód roczny / dni prowadzenia x 30;
      // podstawa = 50% tej kwoty (art. 18c ust. 3).
      const avgMonthlyIncome = Math.floor(
        (input.previousYearIncomeMinor * 30) / input.daysActivePreviousYear,
      );
      let computed = Math.floor(avgMonthlyIncome / 2);
      const minBase = Math.floor((params.minimumWageMinor * 30) / 100);
      const maxBase = Math.floor(((params.contributionCapMinor / 30) * 60) / 100);
      if (computed < minBase) {
        computed = minBase;
        clamped = "minimum";
      } else if (computed > maxBase) {
        computed = maxBase;
        clamped = "maximum";
      }
      base = computed;
    }
  }
  return {
    relief: "maly-zus-plus",
    eligible: failed.length === 0 && base != null,
    failedConditionsPl: failed,
    source: MALY_ZUS_SOURCE,
    notePl:
      clamped === "minimum"
        ? "Podstawa ograniczona od dołu do 30% minimalnego wynagrodzenia (art. 18c ust. 2)."
        : clamped === "maximum"
          ? "Podstawa ograniczona od góry do 60% prognozowanego przeciętnego wynagrodzenia (art. 18c ust. 2)."
          : "Podstawa = 50% przeciętnego miesięcznego dochodu z poprzedniego roku (art. 18c ust. 3). Zgłoszenie zmiany kodu tytułu ubezpieczenia do 31 stycznia.",
    contributionBaseMinor: base,
    baseClampedTo: clamped,
  };
}
