/**
 * SALDO PFRON / SODiR — etap 1.
 *
 * Deterministyczne wyliczenia dofinansowań PFRON wyłącznie z reguł
 * ustawy z 27.08.1997 r. o rehabilitacji zawodowej i społecznej oraz
 * zatrudnianiu osób niepełnosprawnych (tekst jednolity Dz.U. z 2026 r.
 * poz. 884, weryfikacja 2026-12-14 na tekście ustawy):
 *
 *  - art. 26a ust. 1: miesięczne dofinansowanie do wynagrodzenia za
 *    pełny etat — znaczny 2760 zł, umiarkowany 1550 zł, lekki 575 zł
 *    (stawki za okresy od lipca 2024 r.; bez zmian na 2025 i 2026);
 *  - art. 26a ust. 1b: zwiększenie za schorzenie specjalne (choroba
 *    psychiczna, upośledzenie umysłowe, całościowe zaburzenia
 *    rozwojowe, epilepsja oraz niewidomi) — +1380 / +1035 / +690 zł;
 *  - art. 26a ust. 6: dofinansowanie proporcjonalne do wymiaru czasu
 *    pracy (etat) i okresu zatrudnienia w miesiącu;
 *  - art. 26a ust. 4: kwota nie może przekroczyć 90% faktycznych
 *    miesięcznych kosztów płacy, a u pracodawcy wykonującego
 *    działalność gospodarczą 75% tych kosztów (koszty płacy —
 *    definicja art. 2 pkt 4a);
 *  - art. 26a ust. 1a: brak dofinansowania u pracodawcy zatrudniającego
 *    co najmniej 25 pracowników (etaty), który nie osiąga wskaźnika
 *    zatrudnienia osób niepełnosprawnych co najmniej 6%;
 *  - art. 26a ust. 1a1 pkt 1: brak dofinansowania na pracowników
 *    umiarkowanego/lekkiego stopnia z ustalonym prawem do emerytury;
 *  - art. 26a ust. 1a1 pkt 2: brak dofinansowania, jeżeli wynagrodzenie
 *    nie zostało wypłacone na rachunek pracownika (warunek wypłaty);
 *  - art. 25a ust. 1 pkt 1 i ust. 1a: refundacja składek emerytalnych
 *    i rentowych osoby niepełnosprawnej prowadzącej działalność
 *    (Wn-U-G) — 100% (znaczny), 60% (umiarkowany), 30% (lekki)
 *    obowiązkowych składek od podstawy z art. 18 ust. 8 / 18a ustawy
 *    o systemie ubezpieczeń społecznych.
 *
 * Wynik jest WYLICZENIEM z podstawą prawną i rozbiciem, nie obietnicą
 * wypłaty: decyzję podejmuje PFRON po wniosku Wn-D z informacją
 * INF-D-P, składanym przez człowieka w systemie SODiR (brak
 * zweryfikowanego API — SALDO niczego do SODiR nie wysyła).
 * Kwoty w groszach (integer minor), daty "YYYY-MM-DD".
 */

export type DisabilityDegree = "significant" | "moderate" | "mild";

export const DISABILITY_DEGREES: readonly DisabilityDegree[] = [
  "significant",
  "moderate",
  "mild",
];

export const DEGREE_LABEL_PL: Record<DisabilityDegree, string> = {
  significant: "znaczny",
  moderate: "umiarkowany",
  mild: "lekki",
};

export interface PfronYearParams {
  readonly year: number;
  /** Stawka miesięczna za pełny etat, w groszach (art. 26a ust. 1). */
  readonly baseMinor: Readonly<Record<DisabilityDegree, number>>;
  /** Zwiększenie za schorzenie specjalne, w groszach (art. 26a ust. 1b). */
  readonly specialIncreaseMinor: Readonly<Record<DisabilityDegree, number>>;
  /** Limit kosztów płacy: działalność gospodarcza 75% (art. 26a ust. 4). */
  readonly capBusinessBps: number;
  /** Limit kosztów płacy: pozostały pracodawca 90% (art. 26a ust. 4). */
  readonly capNonBusinessBps: number;
  /** Refundacja Wn-U-G: procent składek emerytalno-rentowych (art. 25a ust. 1a). */
  readonly wnugRefundBps: Readonly<Record<DisabilityDegree, number>>;
  readonly legalBasis: string;
  readonly source: string;
}

const LEGAL_BASIS_26A =
  "art. 26a ustawy z 27.08.1997 r. o rehabilitacji zawodowej i społecznej oraz zatrudnianiu osób niepełnosprawnych";
const SOURCE_ACT =
  "Ustawa o rehabilitacji zawodowej i społecznej oraz zatrudnianiu osób niepełnosprawnych, tekst jednolity Dz.U. z 2026 r. poz. 884; weryfikacja 2026-12-14";

/**
 * Stawki art. 26a obowiązują za okresy od lipca 2024 r. i nie zmieniły
 * się na lata 2025–2026 (zweryfikowane w tekście jednolitym ustawy).
 * Rok bez parametrów = jawny brak reguł (null), nigdy ekstrapolacja.
 */
const PARAMS: Readonly<Record<number, PfronYearParams>> = {
  2025: {
    year: 2025,
    baseMinor: { significant: 276_000, moderate: 155_000, mild: 57_500 },
    specialIncreaseMinor: { significant: 138_000, moderate: 103_500, mild: 69_000 },
    capBusinessBps: 7_500,
    capNonBusinessBps: 9_000,
    wnugRefundBps: { significant: 10_000, moderate: 6_000, mild: 3_000 },
    legalBasis: LEGAL_BASIS_26A,
    source: SOURCE_ACT,
  },
  2026: {
    year: 2026,
    baseMinor: { significant: 276_000, moderate: 155_000, mild: 57_500 },
    specialIncreaseMinor: { significant: 138_000, moderate: 103_500, mild: 69_000 },
    capBusinessBps: 7_500,
    capNonBusinessBps: 9_000,
    wnugRefundBps: { significant: 10_000, moderate: 6_000, mild: 3_000 },
    legalBasis: LEGAL_BASIS_26A,
    source: SOURCE_ACT,
  },
};

export function pfronParams(year: number): PfronYearParams | null {
  return PARAMS[year] ?? null;
}

function bpsOf(amountMinor: number, bps: number): number {
  return Math.floor((amountMinor * bps) / 10_000);
}

/* ------------------------- dofinansowanie Wn-D ------------------------ */

export interface WageSubsidyInput {
  readonly year: number;
  readonly degree: DisabilityDegree;
  /** Schorzenie specjalne z art. 26a ust. 1b (z orzeczenia/dokumentu). */
  readonly specialCondition: boolean;
  /** Wymiar etatu w punktach bazowych (10000 = pełny etat). */
  readonly fteBps: number;
  /** Dni zatrudnienia z orzeczeniem w miesiącu / dni miesiąca. */
  readonly employmentDays: number;
  readonly daysInMonth: number;
  /**
   * Faktyczne miesięczne koszty płacy w groszach (art. 2 pkt 4a:
   * brutto + składki pracodawcy emerytalne, rentowe, wypadkowe, FP,
   * FGŚP i Fundusz Solidarnościowy — bez PPK).
   */
  readonly wageCostsMinor: number;
  /** Pracodawca wykonujący działalność gospodarczą (limit 75%). */
  readonly businessActivity: boolean;
  /** Zatrudnienie ogółem pracodawcy w etatach (do testu art. 26a ust. 1a). */
  readonly employerFteTotal?: number | null;
  /** Wskaźnik zatrudnienia OzN w bps; null = nieznany (bez testu 6%). */
  readonly disabledEmploymentIndicatorBps?: number | null;
  /** Wynagrodzenie wypłacone na rachunek pracownika (art. 26a ust. 1a1 pkt 2). */
  readonly salaryPaidToAccount: boolean;
  /** Ustalone prawo do emerytury (blokuje umiarkowany/lekki — ust. 1a1 pkt 1). */
  readonly hasPensionRight?: boolean;
}

export interface WageSubsidyResult {
  readonly eligible: boolean;
  /** Powody braku dofinansowania (z podstawą), puste gdy przysługuje. */
  readonly blockers: readonly string[];
  readonly baseMinor: number;
  readonly increaseMinor: number;
  readonly fullRateMinor: number;
  /** Po proporcji etatu i okresu zatrudnienia, przed limitem kosztów. */
  readonly proportionalMinor: number;
  readonly capBps: number;
  readonly capMinor: number;
  readonly subsidyMinor: number;
  readonly breakdown: readonly string[];
  readonly legalBasis: string;
  readonly ruleVersion: string;
}

export function calculateWageSubsidy(
  input: WageSubsidyInput,
): WageSubsidyResult | null {
  const params = pfronParams(input.year);
  if (!params) return null;
  const blockers: string[] = [];
  if (!input.salaryPaidToAccount) {
    blockers.push(
      "Wynagrodzenie nie zostało wypłacone na rachunek bankowy pracownika — dofinansowanie nie przysługuje (art. 26a ust. 1a1 pkt 2).",
    );
  }
  if (input.hasPensionRight && input.degree !== "significant") {
    blockers.push(
      "Pracownik umiarkowanego/lekkiego stopnia ma ustalone prawo do emerytury — dofinansowanie nie przysługuje (art. 26a ust. 1a1 pkt 1).",
    );
  }
  if (
    input.employerFteTotal !== null &&
    input.employerFteTotal !== undefined &&
    input.employerFteTotal >= 25 &&
    input.disabledEmploymentIndicatorBps !== null &&
    input.disabledEmploymentIndicatorBps !== undefined &&
    input.disabledEmploymentIndicatorBps < 600
  ) {
    blockers.push(
      "Pracodawca zatrudnia co najmniej 25 pracowników (etaty) i nie osiąga wskaźnika zatrudnienia osób niepełnosprawnych 6% — dofinansowanie nie przysługuje (art. 26a ust. 1a).",
    );
  }

  const baseMinor = params.baseMinor[input.degree];
  const increaseMinor = input.specialCondition
    ? params.specialIncreaseMinor[input.degree]
    : 0;
  const fullRateMinor = baseMinor + increaseMinor;
  const fteBps = Math.min(10_000, Math.max(0, Math.round(input.fteBps)));
  const daysInMonth = Math.max(1, Math.round(input.daysInMonth));
  const employmentDays = Math.min(
    daysInMonth,
    Math.max(0, Math.round(input.employmentDays)),
  );
  const proportionalMinor = Math.floor(
    (fullRateMinor * fteBps * employmentDays) / (10_000 * daysInMonth),
  );
  const capBps = input.businessActivity
    ? params.capBusinessBps
    : params.capNonBusinessBps;
  const capMinor = bpsOf(Math.max(0, input.wageCostsMinor), capBps);
  const subsidyMinor =
    blockers.length > 0 ? 0 : Math.min(proportionalMinor, capMinor);

  const breakdown = [
    `Stawka podstawowa (stopień ${DEGREE_LABEL_PL[input.degree]}): ${baseMinor} gr (art. 26a ust. 1).`,
    ...(increaseMinor > 0
      ? [`Zwiększenie za schorzenie specjalne: ${increaseMinor} gr (art. 26a ust. 1b).`]
      : []),
    `Proporcja: etat ${fteBps}/10000, zatrudnienie ${employmentDays}/${daysInMonth} dni → ${proportionalMinor} gr (art. 26a ust. 6).`,
    `Limit kosztów płacy ${capBps / 100}% z ${Math.max(0, input.wageCostsMinor)} gr = ${capMinor} gr (art. 26a ust. 4).`,
    `Dofinansowanie: ${subsidyMinor} gr.`,
  ];
  return {
    eligible: blockers.length === 0,
    blockers,
    baseMinor,
    increaseMinor,
    fullRateMinor,
    proportionalMinor,
    capBps,
    capMinor,
    subsidyMinor,
    breakdown,
    legalBasis: params.legalBasis,
    ruleVersion: `PFRON-26A-${params.year}.1`,
  };
}

/* ------------------------------ Wn-U-G -------------------------------- */

export interface WnugInput {
  readonly year: number;
  readonly degree: DisabilityDegree;
  /** Opłacone obowiązkowe składki emerytalne i rentowe (grosze). */
  readonly pensionContributionsMinor: number;
  /** Składki opłacone w całości i w terminie (art. 25a ust. 1 i 4). */
  readonly paidInFullAndOnTime: boolean;
}

export interface WnugResult {
  readonly eligible: boolean;
  readonly blockers: readonly string[];
  readonly refundBps: number;
  readonly refundMinor: number;
  readonly legalBasis: string;
  readonly ruleVersion: string;
}

export function calculateWnugRefund(input: WnugInput): WnugResult | null {
  const params = pfronParams(input.year);
  if (!params) return null;
  const blockers: string[] = [];
  if (!input.paidInFullAndOnTime) {
    blockers.push(
      "Składki nie zostały opłacone w całości najpóźniej w dniu złożenia wniosku albo z uchybieniem terminu powyżej 14 dni — refundacja nie przysługuje (art. 25a ust. 1 i 4).",
    );
  }
  const refundBps = params.wnugRefundBps[input.degree];
  return {
    eligible: blockers.length === 0,
    blockers,
    refundBps,
    refundMinor:
      blockers.length > 0
        ? 0
        : bpsOf(Math.max(0, input.pensionContributionsMinor), refundBps),
    legalBasis:
      "art. 25a ust. 1 pkt 1 i ust. 1a ustawy z 27.08.1997 r. o rehabilitacji zawodowej i społecznej oraz zatrudnianiu osób niepełnosprawnych",
    ruleVersion: `PFRON-25A-${params.year}.1`,
  };
}

/* --------------------------- orzeczenia ------------------------------- */

/**
 * Etap alertu ważności orzeczenia: 30/14/3 dni przed końcem ważności.
 * Zwraca największy przekroczony próg (najpilniejszy etap), albo null.
 */
export function certificateAlertStage(
  validTo: string | null,
  today: string,
): { daysLeft: number; stage: 30 | 14 | 3 } | null {
  if (!validTo) return null;
  const daysLeft = Math.round(
    (Date.parse(`${validTo}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
      86_400_000,
  );
  if (Number.isNaN(daysLeft)) return null;
  if (daysLeft <= 3) return { daysLeft, stage: 3 };
  if (daysLeft <= 14) return { daysLeft, stage: 14 };
  if (daysLeft <= 30) return { daysLeft, stage: 30 };
  return null;
}

/** Termin złożenia Wn-D/INF-D-P: 25. dzień miesiąca po okresie. */
export function wnDFilingDeadline(period: string): string {
  const [year, month] = period.split("-").map(Number);
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
  return `${next}-25`;
}
