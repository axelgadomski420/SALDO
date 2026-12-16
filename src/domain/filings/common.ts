/**
 * SALDO FILINGS — shared foundation for the P1 filing package
 * (audit SALDO-lista-brakow-pisma-2026-12-16, positions 1-2, 7-8,
 * 13, 18, 21-22, 26-27, 37).
 *
 * Every generator in this folder is a pure, deterministic function:
 * profile/payroll data in, a validated document (XML or letter) out.
 * Money is integer grosze; declaration amounts follow the rounding of
 * the governing act (art. 63 § 1 Ordynacji for tax declarations).
 * No LLM ever touches a number or a legal statement here — every rule
 * carries its legal source.
 *
 * Honesty boundary (same as JPK): validation is STRUCTURAL — it
 * mirrors the official form layout, field optionality and checksums.
 * The official XSD/KEDU schemas are not embedded (licence and
 * redistribution unverified), so the receiving gateway (e-Deklaracje,
 * Płatnik/eZUS) remains the final schema authority. SALDO never
 * submits these documents by itself: no Polish authority offers a
 * public filing API to accounting software, so a generated document
 * ends in status "ready" with the official manual channel named.
 */
import { isValidDate } from "../tax/calendar.ts";
import { isValidPesel } from "../payroll.ts";
import { isValidNip } from "../organizations.ts";
import type { DeadlineKind } from "../cases.ts";

export { isValidDate, isValidPesel, isValidNip };

/** A legal source pinned to a rule or a document. */
export interface LegalSource {
  readonly legalBasisPl: string;
  readonly sourceUrl: string;
  /** Date the source/parameter set was verified against the official text. */
  readonly verifiedAt: string;
}

export const FILINGS_VERIFIED_AT = "2026-12-16";

export const FILING_SOURCES = {
  ordynacja:
    "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU19971370721",
  usus: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU19981371193",
  ustawaVat:
    "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU20040540535",
  pcc: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU20000860867",
  spadkiDarowizny:
    "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU19830452074",
  aml: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU20180000723",
  pit: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU19910780350",
  edeklaracje: "https://www.podatki.gov.pl/e-deklaracje/",
  platnik: "https://www.zus.pl/firmy/program-platnik/",
  crbr: "https://crbr.podatki.gov.pl/",
  zusZaswiadczenie:
    "https://www.zus.pl/firmy/rozliczenia-z-zus/zadania-platnika/zaswiadczenie-o-niezaleganiu-w-oplacaniu-skladek",
} as const;

/* ------------------------------ validation ------------------------------ */

export interface ValidationIssue {
  readonly field: string;
  readonly code:
    | "required"
    | "invalid_format"
    | "invalid_checksum"
    | "out_of_range"
    | "inconsistent"
    | "unsupported_year";
  readonly messagePl: string;
}

export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export function issue(
  field: string,
  code: ValidationIssue["code"],
  messagePl: string,
): ValidationIssue {
  return { field, code, messagePl };
}

export function validationResult(
  issues: readonly ValidationIssue[],
): ValidationResult {
  return issues.length === 0 ? { ok: true } : { ok: false, issues };
}

export function requireText(
  issues: ValidationIssue[],
  field: string,
  value: string | null | undefined,
  labelPl: string,
): void {
  if (value == null || value.trim() === "") {
    issues.push(issue(field, "required", `Pole „${labelPl}” jest wymagane.`));
  }
}

export function checkNip(
  issues: ValidationIssue[],
  field: string,
  value: string | null | undefined,
  labelPl: string,
): void {
  if (value == null || value.trim() === "") {
    issues.push(issue(field, "required", `Pole „${labelPl}” jest wymagane.`));
  } else if (!isValidNip(value)) {
    issues.push(
      issue(field, "invalid_checksum", `NIP „${value}” ma błędną cyfrę kontrolną.`),
    );
  }
}

export function checkPesel(
  issues: ValidationIssue[],
  field: string,
  value: string | null | undefined,
  labelPl: string,
): void {
  if (value == null || value.trim() === "") {
    issues.push(issue(field, "required", `Pole „${labelPl}” jest wymagane.`));
  } else if (!isValidPesel(value)) {
    issues.push(
      issue(field, "invalid_checksum", `PESEL w polu „${labelPl}” jest nieprawidłowy.`),
    );
  }
}

export function checkDate(
  issues: ValidationIssue[],
  field: string,
  value: string | null | undefined,
  labelPl: string,
): void {
  if (value == null || value.trim() === "") {
    issues.push(issue(field, "required", `Pole „${labelPl}” jest wymagane.`));
  } else if (!isValidDate(value)) {
    issues.push(
      issue(field, "invalid_format", `Data w polu „${labelPl}” jest nieprawidłowa.`),
    );
  }
}

export function checkMinor(
  issues: ValidationIssue[],
  field: string,
  value: number,
  labelPl: string,
): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    issues.push(
      issue(
        field,
        "out_of_range",
        `Kwota w polu „${labelPl}” musi być nieujemną liczbą groszy.`,
      ),
    );
  }
}

/* --------------------------------- XML ---------------------------------- */

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** One XML element; null/undefined/"" renders as an empty element only when `emitEmpty`. */
export function el(
  name: string,
  value: string | number | null | undefined,
  indent = 0,
): string {
  const pad = "  ".repeat(indent);
  if (value == null || value === "") return "";
  return `${pad}<${name}>${xmlEscape(String(value))}</${name}>\n`;
}

/** Amount in grosze -> "123.45" decimal text used by ZUS KEDU and e-Deklaracje. */
export function amountText(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const zl = Math.floor(abs / 100);
  const gr = String(abs % 100).padStart(2, "0");
  return `${sign}${zl}.${gr}`;
}

/** Amount in grosze -> full złoty integer text (art. 63 § 1 Ordynacji). */
export function fullZlotyText(minorRoundedToFull: number): string {
  return String(Math.round(minorRoundedToFull / 100));
}

export function xmlDocument(rootXml: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${rootXml}`;
}

/* --------------------------- schema versioning --------------------------- */

/**
 * A form schema SALDO knows. `structure` is the official form variant;
 * a year/variant outside this registry is an explicit unsupported_year
 * issue, never a guess.
 */
export interface FormSchema {
  readonly form: string;
  readonly variant: number;
  readonly structureVersion: string;
  readonly validFrom: string; // YYYY-MM-DD
  readonly validTo: string | null;
  readonly source: LegalSource;
}

export function schemaForDate(
  schemas: readonly FormSchema[],
  form: string,
  date: string,
): FormSchema | null {
  return (
    schemas.find(
      (s) =>
        s.form === form && s.validFrom <= date && (s.validTo == null || date <= s.validTo),
    ) ?? null
  );
}

/* ------------------------------ filing result ---------------------------- */

/** What a generator returns: the document plus its honest filing status. */
export interface GeneratedFiling {
  readonly form: string;
  readonly schema: FormSchema;
  readonly validation: ValidationResult;
  /** XML payload; null when validation failed. */
  readonly xml: string | null;
  /** Official channel the user files through; SALDO never submits itself. */
  readonly channelPl: string;
  readonly deadline: {
    readonly date: string | null;
    readonly kind: DeadlineKind;
    readonly legalBasisPl: string;
  } | null;
  readonly notePl: string;
}

export interface TaxpayerIdentity {
  readonly nip: string;
  readonly naturalPerson: boolean;
  readonly fullName: string | null; // legal name for non-natural persons
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly pesel: string | null;
  readonly birthDate: string | null;
  readonly regon: string | null;
}

export interface AddressData {
  readonly countryCode: string;
  readonly voivodeship: string | null;
  readonly county: string | null;
  readonly commune: string | null;
  readonly postalCode: string;
  readonly city: string;
  readonly street: string | null;
  readonly houseNumber: string;
  readonly flatNumber: string | null;
}
