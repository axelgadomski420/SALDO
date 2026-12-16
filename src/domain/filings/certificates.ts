/**
 * SALDO FILINGS — clearance certificates (zaświadczenia o niezaleganiu).
 *
 * Audit positions 7 (P1) and 26 (P1): SALDO had only a generic
 * art. 217 KPA template; grant applications, tenders and financing
 * need the two dedicated certificates:
 * - ZUS: zaświadczenie o niezaleganiu w opłacaniu składek — issued
 *   on request (PUE ZUS wniosek RWN), free of charge, without undue
 *   delay, no later than 7 days (art. 218 § 1 KPA in connection with
 *   the social-insurance act).
 * - US: zaświadczenie o niezaleganiu w podatkach lub stwierdzające
 *   stan zaległości — art. 306a Ordynacji podatkowej, stamp duty
 *   21 zł, issued within 7 days.
 *
 * The module renders a ready letter from profile data (no retyping)
 * and names the official channel; SALDO does not file it itself.
 */
import {
  checkNip,
  issue,
  requireText,
  validationResult,
  FILINGS_VERIFIED_AT,
  FILING_SOURCES,
  type LegalSource,
  type ValidationIssue,
  type ValidationResult,
} from "./common.ts";
import type { DeadlineKind } from "../cases.ts";
import { addDays } from "../tax/calendar.ts";

export const ZUS_CERT_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 218 § 1 ustawy z 14.06.1960 r. — Kodeks postępowania administracyjnego; wniosek RWN w PUE ZUS",
  sourceUrl: FILING_SOURCES.zusZaswiadczenie,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const US_CERT_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 306a ustawy z 29.08.1997 r. — Ordynacja podatkowa; opłata skarbowa 21 zł (ustawa o opłacie skarbowej)",
  sourceUrl: FILING_SOURCES.ordynacja,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export interface CertificateApplicant {
  readonly name: string;
  readonly nip: string;
  readonly regon: string | null;
  readonly addressLine: string; // full address, one line, from the profile
  readonly city: string;
}

export interface CertificateRequestInput {
  readonly applicant: CertificateApplicant;
  /** Oddział ZUS / naczelnik urzędu skarbowego — addressee from the profile. */
  readonly addresseeName: string;
  readonly addresseeCity: string;
  /** Purpose shown in the letter, e.g. "do wniosku o dofinansowanie"; null = omitted. */
  readonly purposePl: string | null;
  readonly requestDate: string; // YYYY-MM-DD
  /** US only: czy zaświadczenie ma stwierdzać także stan zaległości, gdy zaległość istnieje. */
  readonly includeArrearsState: boolean;
}

export interface GeneratedLetter {
  readonly kind: "zus-clearance" | "us-clearance";
  readonly validation: ValidationResult;
  readonly letterText: string | null;
  readonly source: LegalSource;
  readonly feeMinor: number;
  readonly channelPl: string;
  readonly expectedIssue: {
    readonly days: number;
    readonly date: string;
    readonly kind: DeadlineKind;
    readonly legalBasisPl: string;
  };
  readonly notePl: string;
}

function validateCertificate(input: CertificateRequestInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  requireText(issues, "applicant.name", input.applicant.name, "nazwa wnioskodawcy");
  checkNip(issues, "applicant.nip", input.applicant.nip, "NIP wnioskodawcy");
  requireText(issues, "addresseeName", input.addresseeName, "adresat wniosku");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.requestDate)) {
    issues.push(issue("requestDate", "invalid_format", "Data wniosku musi mieć format RRRR-MM-DD."));
  }
  return validationResult(issues);
}

function letterHead(input: CertificateRequestInput): string {
  return [
    `${input.applicant.city}, ${input.requestDate}`,
    ``,
    `${input.applicant.name}`,
    `${input.applicant.addressLine}`,
    `NIP: ${input.applicant.nip}${input.applicant.regon ? `, REGON: ${input.applicant.regon}` : ""}`,
    ``,
    `${input.addresseeName}`,
    `${input.addresseeCity}`,
    ``,
  ].join("\n");
}

export function generateZusClearanceRequest(
  input: CertificateRequestInput,
): GeneratedLetter {
  const validation = validateCertificate(input);
  const letter = validation.ok
    ? letterHead(input) +
      [
        `WNIOSEK O WYDANIE ZAŚWIADCZENIA O NIEZALEGANIU W OPŁACANIU SKŁADEK`,
        ``,
        `Na podstawie art. 218 § 1 Kodeksu postępowania administracyjnego wnoszę`,
        `o wydanie zaświadczenia o niezaleganiu w opłacaniu składek na ubezpieczenia`,
        `społeczne, ubezpieczenie zdrowotne, Fundusz Pracy i Fundusz Solidarnościowy`,
        `oraz Fundusz Gwarantowanych Świadczeń Pracowniczych, według stanu na dzień`,
        `wydania zaświadczenia.`,
        ...(input.purposePl ? [``, `Zaświadczenie jest potrzebne: ${input.purposePl}.`] : []),
        ``,
        `Zaświadczenie proszę wydać w formie elektronicznej za pośrednictwem`,
        `PUE ZUS (wniosek RWN).`,
        ``,
        `........................................`,
        `(podpis wnioskodawcy / osoby upoważnionej)`,
      ].join("\n")
    : null;
  return {
    kind: "zus-clearance",
    validation,
    letterText: letter,
    source: ZUS_CERT_SOURCE,
    feeMinor: 0,
    channelPl:
      "PUE ZUS (wniosek RWN — najszybsza droga, zaświadczenie zwykle od ręki) albo pisemnie w placówce ZUS.",
    expectedIssue: {
      days: 7,
      date: addDays(input.requestDate, 7),
      kind: "statutory",
      legalBasisPl: "art. 218 § 1 KPA — bez zbędnej zwłoki, nie później niż w terminie 7 dni",
    },
    notePl:
      "ZUS odmówi wydania zaświadczenia, jeżeli na koncie płatnika figuruje zaległość — wtedy wydaje decyzję o odmowie, od której przysługuje odwołanie.",
  };
}

export function generateUsClearanceRequest(
  input: CertificateRequestInput,
): GeneratedLetter {
  const validation = validateCertificate(input);
  const letter = validation.ok
    ? letterHead(input) +
      [
        `WNIOSEK O WYDANIE ZAŚWIADCZENIA O NIEZALEGANIU W PODATKACH`,
        ``,
        `Na podstawie art. 306a Ordynacji podatkowej wnoszę o wydanie zaświadczenia`,
        `o niezaleganiu w podatkach${input.includeArrearsState ? " lub stwierdzającego stan zaległości" : ""},`,
        `według stanu na dzień wydania zaświadczenia.`,
        ...(input.purposePl ? [``, `Zaświadczenie jest potrzebne: ${input.purposePl}.`] : []),
        ``,
        `Do wniosku załączam potwierdzenie uiszczenia opłaty skarbowej w kwocie`,
        `21,00 zł na rachunek właściwego organu podatkowego.`,
        ``,
        `........................................`,
        `(podpis wnioskodawcy / osoby upoważnionej)`,
      ].join("\n")
    : null;
  return {
    kind: "us-clearance",
    validation,
    letterText: letter,
    source: US_CERT_SOURCE,
    feeMinor: 2100,
    channelPl:
      "e-Urząd Skarbowy (wniosek o zaświadczenie, opłata 21 zł) albo pisemnie do naczelnika urzędu skarbowego.",
    expectedIssue: {
      days: 7,
      date: addDays(input.requestDate, 7),
      kind: "statutory",
      legalBasisPl: "art. 306a Ordynacji podatkowej — wydanie bez zbędnej zwłoki, nie później niż w terminie 7 dni",
    },
    notePl:
      "Zaświadczenie o niezaleganiu urząd wydaje, gdy nie ma zaległości podatkowych; przy zaległości — zaświadczenie stwierdzające jej stan (po zaznaczeniu tej opcji we wniosku).",
  };
}
