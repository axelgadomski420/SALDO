/**
 * SALDO TAX ENGINE — obligation calendar.
 *
 * Deterministic deadline arithmetic: statutory due day per obligation
 * kind, shifted to the next working day when it falls on a Saturday or a
 * Polish public holiday (art. 12 § 5 Ordynacji podatkowej; same rule for
 * ZUS). Easter-based holidays are computed with the Gregorian computus,
 * never hard-coded per year. Wigilia (24 Dec) is a public holiday from
 * 2025. Dates are YYYY-MM-DD strings; periods are YYYY-MM, YYYY-Qn or YYYY.
 */
import type { OrganizationKind } from "../organizations.ts";
import { standingRule, type TaxSettings } from "./rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function diffDays(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
}

/** Add calendar months to a YYYY-MM period (or the month of a date). */
export function addMonthsToPeriod(period: string, months: number): string {
  const [year, month] = period.slice(0, 7).split("-").map(Number);
  const total = year * 12 + (month - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function monthPeriodOf(date: string): string {
  return date.slice(0, 7);
}

export function quarterPeriodOf(date: string): string {
  const [year, month] = date.slice(0, 7).split("-").map(Number);
  return `${year}-Q${Math.floor((month - 1) / 3) + 1}`;
}

export interface PeriodRange {
  readonly period: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly year: number;
  /** Last month of the period as YYYY-MM. */
  readonly lastMonth: string;
  /** Number of calendar months from January through the period end. */
  readonly monthsElapsed: number;
}

function monthEnd(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** Parse YYYY-MM, YYYY-Qn or YYYY into an inclusive date range. */
export function parsePeriod(period: string): PeriodRange | null {
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (month) {
    const year = Number(month[1]);
    const m = Number(month[2]);
    if (m < 1 || m > 12) return null;
    return {
      period,
      startDate: `${period}-01`,
      endDate: monthEnd(year, m),
      year,
      lastMonth: period,
      monthsElapsed: m,
    };
  }
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
  if (quarter) {
    const year = Number(quarter[1]);
    const q = Number(quarter[2]);
    const firstMonth = (q - 1) * 3 + 1;
    const lastMonth = firstMonth + 2;
    return {
      period,
      startDate: `${year}-${String(firstMonth).padStart(2, "0")}-01`,
      endDate: monthEnd(year, lastMonth),
      year,
      lastMonth: `${year}-${String(lastMonth).padStart(2, "0")}`,
      monthsElapsed: lastMonth,
    };
  }
  if (/^\d{4}$/.test(period)) {
    const year = Number(period);
    return {
      period,
      startDate: `${period}-01-01`,
      endDate: `${period}-12-31`,
      year,
      lastMonth: `${period}-12`,
      monthsElapsed: 12,
    };
  }
  return null;
}

/** Gregorian computus: Easter Sunday of a year as YYYY-MM-DD. */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Polish public holidays of a year (ustawa o dniach wolnych od pracy). */
export function polishHolidays(year: number): ReadonlyMap<string, string> {
  const easter = easterSunday(year);
  const holidays = new Map<string, string>([
    [`${year}-01-01`, "Nowy Rok"],
    [`${year}-01-06`, "Święto Trzech Króli"],
    [easter, "Wielkanoc"],
    [addDays(easter, 1), "Poniedziałek Wielkanocny"],
    [`${year}-05-01`, "Święto Pracy"],
    [`${year}-05-03`, "Święto Konstytucji 3 Maja"],
    [addDays(easter, 49), "Zielone Świątki"],
    [addDays(easter, 60), "Boże Ciało"],
    [`${year}-08-15`, "Wniebowzięcie Najświętszej Maryi Panny"],
    [`${year}-11-01`, "Wszystkich Świętych"],
    [`${year}-11-11`, "Narodowe Święto Niepodległości"],
    [`${year}-12-25`, "Boże Narodzenie (pierwszy dzień)"],
    [`${year}-12-26`, "Boże Narodzenie (drugi dzień)"],
  ]);
  // Wigilia is a public holiday from 2025 (nowelizacja z 6.12.2024 r.).
  if (year >= 2025) holidays.set(`${year}-12-24`, "Wigilia Bożego Narodzenia");
  return holidays;
}

export function isWorkingDay(date: string): boolean {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  return !polishHolidays(Number(date.slice(0, 4))).has(date);
}

/**
 * Statutory deadline shift: a deadline falling on a Saturday or a public
 * holiday (Sundays are holidays) moves to the next working day.
 */
export function adjustDueDate(statutoryDate: string): string {
  let date = statutoryDate;
  while (!isWorkingDay(date)) date = addDays(date, 1);
  return date;
}

export type ObligationKind =
  | "vat-jpk"
  | "vat-jpk-evidence"
  | "pit-advance"
  | "cit-advance"
  | "zus"
  | "pit-annual"
  | "cit-annual"
  | "zus-health-annual"
  | "pit-payer-advance"
  | "pit-4r"
  | "pit-11"
  | "pfron-wn-d";

export type ObligationStatus = "upcoming" | "due" | "overdue" | "done";

export interface ObligationDraft {
  readonly kind: ObligationKind;
  readonly period: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly statutoryDueDate: string;
  readonly dueDate: string;
  readonly title: string;
  readonly ruleId: string;
  readonly note: string | null;
}

export function obligationStatus(
  dueDate: string,
  asOf: string,
  done: boolean,
): ObligationStatus {
  if (done) return "done";
  if (dueDate < asOf) return "overdue";
  if (diffDays(asOf, dueDate) <= 7) return "due";
  return "upcoming";
}

function draft(
  kind: ObligationKind,
  period: string,
  statutoryDueDate: string,
  title: string,
  ruleId: string,
  note: string | null = null,
): ObligationDraft {
  const range = parsePeriod(period) as PeriodRange;
  return {
    kind,
    period,
    periodStart: range.startDate,
    periodEnd: range.endDate,
    statutoryDueDate,
    dueDate: adjustDueDate(statutoryDueDate),
    title,
    ruleId,
    note,
  };
}

/** Due date (statutory) for a period obligation: day of the following month. */
function dueAfterPeriod(period: string, day: number): string {
  const range = parsePeriod(period) as PeriodRange;
  const nextMonth = addMonthsToPeriod(range.lastMonth, 1);
  return `${nextMonth}-${String(day).padStart(2, "0")}`;
}

export interface CalendarInput {
  readonly organizationKind: OrganizationKind;
  readonly settings: TaxSettings;
  /** YYYY-MM-DD; obligations due from one month before to `months` ahead. */
  readonly asOf: string;
  readonly months?: number;
  /**
   * Organizacja zatrudnia pracowników z orzeczeniami o
   * niepełnosprawności i ubiega się o dofinansowanie PFRON — kalendarz
   * dokłada miesięczny termin Wn-D/INF-D-P (25. dzień następnego
   * miesiąca, typ ustawowy).
   */
  readonly pfronSubsidy?: boolean;
}

/**
 * Generate the obligation calendar. The window covers due dates from one
 * month before `asOf` (so a just-missed deadline is visible as overdue)
 * through `months` (default 12) months ahead. Pure and idempotent: the
 * same input always yields the same drafts, keyed by (kind, period).
 */
export function generateObligations(input: CalendarInput): ObligationDraft[] {
  const { organizationKind, settings, asOf } = input;
  const months = input.months ?? 12;
  const windowStart = `${addMonthsToPeriod(monthPeriodOf(asOf), -1)}-01`;
  const windowEnd = `${addMonthsToPeriod(monthPeriodOf(asOf), months)}-01`;
  const drafts: ObligationDraft[] = [];
  const push = (d: ObligationDraft) => {
    if (d.dueDate >= windowStart && d.dueDate < windowEnd) drafts.push(d);
  };

  const firstMonth = addMonthsToPeriod(monthPeriodOf(asOf), -3);
  const monthCount = months + 6;
  const monthPeriods = Array.from({ length: monthCount }, (_, i) =>
    addMonthsToPeriod(firstMonth, i),
  );
  const quarterPeriods = [
    ...new Set(monthPeriods.map((m) => quarterPeriodOf(`${m}-01`))),
  ];

  // VAT / JPK.
  if (settings.vatPayer) {
    if (settings.vatPeriod === "monthly") {
      for (const period of monthPeriods) {
        push(
          draft(
            "vat-jpk",
            period,
            dueAfterPeriod(period, 25),
            `JPK_V7M i zapłata VAT za ${period}`,
            standingRule("pl.vat.jpk-deadline").id,
          ),
        );
      }
    } else {
      for (const period of monthPeriods) {
        push(
          draft(
            "vat-jpk-evidence",
            period,
            dueAfterPeriod(period, 25),
            `Ewidencja JPK_V7K za ${period}`,
            standingRule("pl.vat.jpk-deadline").id,
            "Rozliczenie kwartalne: część ewidencyjna co miesiąc, deklaracja i zapłata kwartalnie.",
          ),
        );
      }
      for (const period of quarterPeriods) {
        push(
          draft(
            "vat-jpk",
            period,
            dueAfterPeriod(period, 25),
            `Deklaracja JPK_V7K i zapłata VAT za ${period}`,
            standingRule("pl.vat.jpk-deadline").id,
          ),
        );
      }
    }
  }

  // Income-tax advances.
  const advancePeriods =
    settings.incomeTaxPeriod === "monthly" ? monthPeriods : quarterPeriods;
  if (organizationKind === "personal") {
    // A private person has no monthly PIT/CIT advances in SALDO; the
    // annual PIT obligation below is the standing deadline.
  } else if (organizationKind === "jdg") {
    const label =
      settings.incomeTaxForm === "ryczalt" ? "ryczałtu" : "PIT";
    for (const period of advancePeriods) {
      push(
        draft(
          "pit-advance",
          period,
          dueAfterPeriod(period, 20),
          `Zaliczka ${label} za ${period}`,
          standingRule("pl.pit.advance-deadline").id,
          period.endsWith("-12") || period.endsWith("-Q4")
            ? "Zaliczkę za grudzień/IV kwartał można zastąpić złożeniem zeznania i zapłatą podatku do 20 stycznia."
            : null,
        ),
      );
    }
  } else {
    for (const period of advancePeriods) {
      push(
        draft(
          "cit-advance",
          period,
          dueAfterPeriod(period, 20),
          `Zaliczka CIT za ${period}`,
          standingRule("pl.cit.advance-deadline").id,
        ),
      );
    }
  }

  // ZUS. JDG pays for itself (and any insured) by the 20th; legal persons
  // (companies, foundations, associations) by the 15th — but only when the
  // organization actually is a contribution payer for others.
  const zusDay = organizationKind === "jdg" ? 20 : 15;
  if (organizationKind === "jdg" || settings.zusEmployer) {
    for (const period of monthPeriods) {
      push(
        draft(
          "zus",
          period,
          dueAfterPeriod(period, zusDay),
          organizationKind === "jdg"
            ? `Składki ZUS za ${period}`
            : `Składki ZUS za ubezpieczonych za ${period}`,
          standingRule("pl.zus.deadline").id,
          settings.zusEmployer
            ? "Kwota składek za ubezpieczonych z zatwierdzonej listy płac; SALDO przygotowuje zestawienie DRA, deklaracji nie wysyła."
            : null,
        ),
      );
    }
  }

  // Payroll payer: monthly PIT advance (20th) and annual PIT-4R/PIT-11.
  if (settings.zusEmployer) {
    for (const period of monthPeriods) {
      push(
        draft(
          "pit-payer-advance",
          period,
          dueAfterPeriod(period, 20),
          `Zaliczka PIT płatnika za ${period}`,
          standingRule("pl.payroll.pit-payer").id,
          "Suma zaliczek z zatwierdzonej listy płac; wpłata na rachunek urzędu skarbowego, bez miesięcznej deklaracji.",
        ),
      );
    }
    const payerYear = Number(asOf.slice(0, 4));
    for (const year of [payerYear - 1, payerYear, payerYear + 1]) {
      push(draft("pit-4r", String(year), `${year + 1}-01-31`,
        `PIT-4R za ${year} r. (do urzędu skarbowego)`,
        standingRule("pl.payroll.pit-payer").id,
        "Roczna deklaracja płatnika; SALDO przygotowuje sumy, wysyłka przez e-Deklaracje."));
      push(draft("pit-11", String(year), `${year + 1}-01-31`,
        `PIT-11 za ${year} r. (do urzędu skarbowego; do pracowników do końca lutego)`,
        standingRule("pl.payroll.pit-payer").id,
        "Informacje o dochodach pracowników; SALDO przygotowuje dane per pracownik."));
    }
  }

  // PFRON: monthly Wn-D application with INF-D-P information, filed by
  // the 25th of the following month (statutory). SALDO prepares the
  // data package; a human files it in SODiR — no submission is faked.
  if (input.pfronSubsidy) {
    for (const period of monthPeriods) {
      push(
        draft(
          "pfron-wn-d",
          period,
          dueAfterPeriod(period, 25),
          `Wniosek Wn-D i informacja INF-D-P za ${period} (PFRON/SODiR)`,
          standingRule("pl.pfron.wn-d-deadline").id,
          "SALDO przygotowuje pakiet danych; wniosek składa człowiek w systemie SODiR — brak zweryfikowanego API PFRON.",
        ),
      );
    }
  }

  // Annual obligations for the years around the window.
  const asOfYear = Number(asOf.slice(0, 4));
  for (const year of [asOfYear - 1, asOfYear, asOfYear + 1]) {
    if (organizationKind === "personal") {
      push(
        draft(
          "pit-annual",
          String(year),
          `${year + 1}-04-30`,
          `Zeznanie roczne PIT za ${year} r. (np. PIT-37)`,
          standingRule("pl.annual-returns").id,
          "Formularz zależy od źródeł przychodu; SALDO pomaga ustalić właściwy PIT i ulgi.",
        ),
      );
    } else if (organizationKind === "jdg") {
      const form =
        settings.incomeTaxForm === "ryczalt"
          ? "PIT-28"
          : settings.incomeTaxForm === "pit-flat"
            ? "PIT-36L"
            : "PIT-36";
      push(
        draft(
          "pit-annual",
          String(year),
          `${year + 1}-04-30`,
          `Zeznanie roczne ${form} za ${year} r.`,
          standingRule("pl.annual-returns").id,
        ),
      );
      push(
        draft(
          "zus-health-annual",
          String(year),
          `${year + 1}-05-20`,
          `Roczne rozliczenie składki zdrowotnej za ${year} r.`,
          standingRule("pl.zus.health-annual").id,
          "Wykazywane w dokumentach rozliczeniowych ZUS za kwiecień.",
        ),
      );
    } else {
      push(
        draft(
          "cit-annual",
          String(year),
          `${year + 1}-03-31`,
          `Zeznanie roczne CIT-8 za ${year} r.`,
          standingRule("pl.annual-returns").id,
        ),
      );
    }
  }

  return drafts.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      a.kind.localeCompare(b.kind) ||
      a.period.localeCompare(b.period),
  );
}
