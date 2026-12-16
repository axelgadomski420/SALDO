/**
 * SALDO FILINGS — ZUS debt-relief applications and ORD-IN (bonus P1).
 *
 * Audit position 8 (P1): for the tax office SALDO already had
 * art. 67a letters, for ZUS there was nothing. Audit position 27
 * (P2): no individual-interpretation request at all. Both are pure
 * letter generators from profile data:
 *
 * - ZUS relief (art. 29 ustawy o systemie ubezpieczeń społecznych):
 *   instalment arrangement (układ ratalny), deferral (odroczenie
 *   terminu płatności) and remission (umorzenie) of contribution
 *   arrears. ZUS charges a prolongation fee (opłata prolongacyjna)
 *   on instalments/deferrals — named in the letter so the applicant
 *   is not surprised. Applications go through PUE ZUS (RSR/RDS/…)
 *   or in writing; there is no filing API.
 * - ORD-IN (art. 14b Ordynacji podatkowej): request for an
 *   individual tax interpretation to the Director of KIS; fee 40 zł
 *   per separate factual state / future event; interpretation
 *   issued without undue delay, no later than 3 months (art. 14d).
 */
import {
  checkNip,
  requireText,
  validationResult,
  FILINGS_VERIFIED_AT,
  FILING_SOURCES,
  type LegalSource,
  type ValidationIssue,
  type ValidationResult,
} from "./common.ts";
import { amountText } from "./common.ts";
import type { DeadlineKind } from "../cases.ts";
import { addMonthsDate } from "./dates.ts";

export const ZUS_RELIEF_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 29 ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
  sourceUrl: FILING_SOURCES.usus,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const ORDIN_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 14b i art. 14d ustawy z 29.08.1997 r. — Ordynacja podatkowa",
  sourceUrl: FILING_SOURCES.ordynacja,
  verifiedAt: FILINGS_VERIFIED_AT,
};

/* ------------------------------- ZUS relief ------------------------------- */

export type ZusReliefKind = "instalments" | "deferral" | "remission";

export interface ZusReliefInput {
  readonly kind: ZusReliefKind;
  readonly payerName: string;
  readonly payerNip: string;
  readonly payerAddressLine: string;
  readonly city: string;
  readonly requestDate: string;
  /** Zaległość objęta wnioskiem, grosze. */
  readonly arrearsMinor: number;
  /** Okresy, których dotyczy zaległość, np. "2026-09 – 2026-11". */
  readonly periodsPl: string;
  /** Liczba rat (tylko układ ratalny). */
  readonly instalmentCount: number | null;
  /** Proponowany nowy termin (tylko odroczenie), YYYY-MM-DD. */
  readonly proposedDate: string | null;
  /** Uzasadnienie: sytuacja gospodarcza / przyczyny zasługujące na uwzględnienie. */
  readonly justificationPl: string;
}

export interface ZusReliefLetter {
  readonly validation: ValidationResult;
  readonly letterText: string | null;
  readonly source: LegalSource;
  readonly channelPl: string;
  readonly notePl: string;
}

const RELIEF_TITLE_PL: Readonly<Record<ZusReliefKind, string>> = {
  instalments: "WNIOSEK O ROZŁOŻENIE NA RATY NALEŻNOŚCI Z TYTUŁU SKŁADEK",
  deferral: "WNIOSEK O ODROCZENIE TERMINU PŁATNOŚCI SKŁADEK",
  remission: "WNIOSEK O UMORZENIE NALEŻNOŚCI Z TYTUŁU SKŁADEK",
};

export function generateZusReliefApplication(input: ZusReliefInput): ZusReliefLetter {
  const issues: ValidationIssue[] = [];
  requireText(issues, "payerName", input.payerName, "nazwa płatnika");
  checkNip(issues, "payerNip", input.payerNip, "NIP płatnika");
  requireText(issues, "justificationPl", input.justificationPl, "uzasadnienie wniosku");
  if (input.arrearsMinor <= 0) {
    issues.push({ field: "arrearsMinor", code: "out_of_range", messagePl: "Kwota zaległości musi być dodatnia." });
  }
  if (input.kind === "instalments" && (input.instalmentCount == null || input.instalmentCount < 2)) {
    issues.push({ field: "instalmentCount", code: "required", messagePl: "Układ ratalny wymaga wskazania liczby rat (co najmniej 2)." });
  }
  if (input.kind === "deferral" && input.proposedDate == null) {
    issues.push({ field: "proposedDate", code: "required", messagePl: "Odroczenie wymaga wskazania proponowanego terminu płatności." });
  }
  const validation = validationResult(issues);
  const requestLine =
    input.kind === "instalments"
      ? `o rozłożenie na ${input.instalmentCount} rat należności z tytułu składek za okres ${input.periodsPl} w kwocie ${amountText(input.arrearsMinor)} zł`
      : input.kind === "deferral"
        ? `o odroczenie terminu płatności składek za okres ${input.periodsPl} w kwocie ${amountText(input.arrearsMinor)} zł do dnia ${input.proposedDate}`
        : `o umorzenie należności z tytułu składek za okres ${input.periodsPl} w kwocie ${amountText(input.arrearsMinor)} zł`;
  const letter = validation.ok
    ? [
        `${input.city}, ${input.requestDate}`,
        ``,
        `${input.payerName}`,
        `${input.payerAddressLine}`,
        `NIP: ${input.payerNip}`,
        ``,
        `Zakład Ubezpieczeń Społecznych`,
        ``,
        RELIEF_TITLE_PL[input.kind],
        ``,
        `Na podstawie art. 29 ustawy z 13.10.1998 r. o systemie ubezpieczeń`,
        `społecznych wnoszę ${requestLine}.`,
        ``,
        `Uzasadnienie: ${input.justificationPl}`,
        ``,
        `........................................`,
        `(podpis płatnika / osoby upoważnionej)`,
      ].join("\n")
    : null;
  return {
    validation,
    letterText: letter,
    source: ZUS_RELIEF_SOURCE,
    channelPl:
      "PUE ZUS (wniosek o ulgę w spłacie należności) albo pisemnie do właściwej jednostki ZUS; ZUS nie udostępnia API składania.",
    notePl:
      input.kind === "remission"
        ? "Umorzenie jest możliwe w szczególności, gdy należności są całkowicie nieściągalne (art. 29 ust. 2-3 u.s.u.s.) — ZUS bada sytuację majątkową i może odmówić."
        : "Do należności rozłożonych na raty / odroczonych ZUS nalicza opłatę prolongacyjną (50% stawki odsetek za zwłokę) zamiast odsetek — układ nie jest darmowy.",
  };
}

/* --------------------------------- ORD-IN --------------------------------- */

export const ORDIN_FEE_PER_CASE_MINOR = 4000; // 40 zł

export interface OrdInInput {
  readonly applicantName: string;
  readonly applicantNip: string;
  readonly applicantAddressLine: string;
  readonly city: string;
  readonly requestDate: string;
  /** Opis stanu faktycznego albo zdarzenia przyszłego — serce wniosku. */
  readonly factualStatePl: string;
  /** Pytanie, na które ma odpowiedzieć interpretacja. */
  readonly questionPl: string;
  /** Własne stanowisko wnioskodawcy w sprawie (wymagany element ORD-IN). */
  readonly ownPositionPl: string;
  /** Liczba odrębnych stanów faktycznych / zdarzeń przyszłych (opłata 40 zł x n). */
  readonly caseCount: number;
}

export interface OrdInLetter {
  readonly validation: ValidationResult;
  readonly letterText: string | null;
  readonly source: LegalSource;
  readonly feeMinor: number;
  readonly channelPl: string;
  readonly expectedIssue: {
    readonly date: string;
    readonly kind: DeadlineKind;
    readonly legalBasisPl: string;
  };
  readonly notePl: string;
}

export function generateOrdIn(input: OrdInInput): OrdInLetter {
  const issues: ValidationIssue[] = [];
  requireText(issues, "applicantName", input.applicantName, "nazwa wnioskodawcy");
  checkNip(issues, "applicantNip", input.applicantNip, "NIP wnioskodawcy");
  requireText(issues, "factualStatePl", input.factualStatePl, "opis stanu faktycznego");
  requireText(issues, "questionPl", input.questionPl, "pytanie do interpretacji");
  requireText(issues, "ownPositionPl", input.ownPositionPl, "własne stanowisko wnioskodawcy");
  if (input.caseCount < 1) {
    issues.push({ field: "caseCount", code: "out_of_range", messagePl: "Liczba stanów faktycznych musi być co najmniej 1." });
  }
  const validation = validationResult(issues);
  const fee = input.caseCount * ORDIN_FEE_PER_CASE_MINOR;
  const letter = validation.ok
    ? [
        `${input.city}, ${input.requestDate}`,
        ``,
        `${input.applicantName}`,
        `${input.applicantAddressLine}`,
        `NIP: ${input.applicantNip}`,
        ``,
        `Dyrektor Krajowej Informacji Skarbowej`,
        ``,
        `WNIOSEK O WYDANIE INTERPRETACJI INDYWIDUALNEJ (ORD-IN)`,
        ``,
        `Na podstawie art. 14b Ordynacji podatkowej wnoszę o wydanie interpretacji`,
        `indywidualnej przepisów prawa podatkowego.`,
        ``,
        `1. Opis stanu faktycznego / zdarzenia przyszłego:`,
        input.factualStatePl,
        ``,
        `2. Pytanie:`,
        input.questionPl,
        ``,
        `3. Własne stanowisko w sprawie:`,
        input.ownPositionPl,
        ``,
        `Opłatę w kwocie ${amountText(fee)} zł (${input.caseCount} × 40 zł) uiszczono na rachunek`,
        `Krajowej Informacji Skarbowej.`,
        ``,
        `........................................`,
        `(podpis wnioskodawcy / pełnomocnika)`,
      ].join("\n")
    : null;
  return {
    validation,
    letterText: letter,
    source: ORDIN_SOURCE,
    feeMinor: fee,
    channelPl:
      "Wniosek ORD-IN do Dyrektora KIS: elektronicznie (e-Urząd Skarbowy / ePUAP) albo pocztą na adres KIS; opłata 40 zł za każdy odrębny stan faktyczny w terminie 7 dni od złożenia wniosku.",
    expectedIssue: {
      date: addMonthsDate(input.requestDate, 3),
      kind: "statutory",
      legalBasisPl: "art. 14d Ordynacji podatkowej — interpretacja bez zbędnej zwłoki, nie później niż w terminie 3 miesięcy",
    },
    notePl:
      "Interpretacja chroni wnioskodawcę w opisanym stanie faktycznym (art. 14k Ordynacji). Braki formalne wniosku powodują wezwanie do uzupełnienia w 7 dni — termin 3 miesięcy biegnie od wniosku kompletnego.",
  };
}
