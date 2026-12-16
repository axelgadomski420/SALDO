/**
 * SALDO FILINGS — ZUS DRA settlement declaration, KEDU XML.
 *
 * Audit position 2 (P1): payroll produced preparatory DRA data
 * (CSV/JSON rows) but no document a payer can import into Płatnik /
 * eZUS. This module turns per-insured payroll results into a complete
 * KEDU package: ZUS DRA + ZUS RCA (named social/health reports),
 * ZUS RZA (health-only reports) and ZUS RSA (benefits/breaks report),
 * with original/correction identifiers.
 *
 * Legal basis: art. 46 and art. 47 ust. 1 ustawy z 13.10.1998 r.
 * o systemie ubezpieczeń społecznych — the payer settles monthly in
 * one settlement declaration; deadlines: 5th (budget units), 15th
 * (legal persons), 20th (other payers, incl. sole traders), shifted
 * to the next working day per the calendar rules.
 *
 * Totals are aggregated deterministically from the insured rows —
 * never retyped. A caller-supplied control total that disagrees with
 * the aggregation is a validation error, not a silent overwrite.
 * Validation is structural (KEDU block/field layout, checksums,
 * cross-sums); the KEDU schema itself is not embedded, so Płatnik /
 * eZUS import remains the final authority (see filings/common.ts).
 */
import {
  amountText,
  checkMinor,
  checkNip,
  checkPesel,
  el,
  issue,
  validationResult,
  xmlDocument,
  FILINGS_VERIFIED_AT,
  FILING_SOURCES,
  type GeneratedFiling,
  type LegalSource,
  type TaxpayerIdentity,
  type ValidationIssue,
  type ValidationResult,
} from "./common.ts";
import { adjustDueDate } from "../tax/calendar.ts";

export const DRA_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 46 i art. 47 ust. 1 ustawy z 13.10.1998 r. o systemie ubezpieczeń społecznych",
  sourceUrl: FILING_SOURCES.usus,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const KEDU_SCHEMA_VERSION = "5.0";

/** Payment-term code of DRA block I: 1 = by the 5th, 2 = by the 15th, 3 = by the 20th. */
export type DraPaymentTerm = 1 | 2 | 3;

export const DRA_TERM_DAY: Readonly<Record<DraPaymentTerm, number>> = {
  1: 5,
  2: 15,
  3: 20,
};

export interface DraInsuredInput {
  readonly lastName: string;
  readonly firstName: string;
  readonly pesel: string;
  readonly nip: string | null;
  readonly birthDate: string | null;
  /** Kod tytułu ubezpieczenia, 6 znaków, np. 011000 (pracownik). */
  readonly titleCode: string;
  /** Wymiar etatu jako ułamek, np. "1/1"; null gdy nie dotyczy. */
  readonly workingTimeFraction: string | null;
  readonly pensionDisabilityBaseMinor: number;
  readonly pensionEmployeeMinor: number;
  readonly pensionEmployerMinor: number;
  readonly disabilityEmployeeMinor: number;
  readonly disabilityEmployerMinor: number;
  readonly sicknessBaseMinor: number;
  readonly sicknessMinor: number;
  readonly accidentBaseMinor: number;
  readonly accidentMinor: number;
  readonly healthBaseMinor: number;
  readonly healthMinor: number;
  /** Świadczenia wypłacone przez płatnika (blok RSA), np. zasiłek chorobowy. */
  readonly benefits: readonly DraBenefitInput[];
  /** True: osoba zgłoszona wyłącznie do zdrowotnego -> raport RZA zamiast RCA. */
  readonly healthOnly: boolean;
}

export interface DraBenefitInput {
  /** Kod świadczenia/przerwy wg KEDU, np. 311 (zasiłek chorobowy). */
  readonly code: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly days: number;
  readonly amountMinor: number;
}

export interface DraInput {
  readonly payer: TaxpayerIdentity & {
    readonly shortName: string | null;
    readonly documentType: string | null; // "1" dowód osobisty, "2" paszport
    readonly documentNumber: string | null;
  };
  readonly year: number;
  readonly month: number;
  /** 1 = deklaracja pierwotna, 2+ = korekta. */
  readonly declarationNumber: number;
  readonly paymentTerm: DraPaymentTerm;
  /** Stopa procentowa ubezpieczenia wypadkowego, w punktach bazowych (167 = 1,67%). */
  readonly accidentRateBps: number;
  readonly insured: readonly DraInsuredInput[];
  /** Płatnik opłaca składki wyłącznie za siebie (blok XI deklaracja dochodu). */
  readonly selfOnly: {
    readonly titleCode: string;
    readonly incomeBaseMinor: number;
    readonly healthBaseMinor: number;
    readonly declaredIncomeMinor: number | null;
  } | null;
  /** Optional control total of all contributions (grosze); must match aggregation. */
  readonly controlTotalMinor: number | null;
  /** Składki na FP i Fundusz Solidarnościowy za okres (poziom płatnika, blok VII). */
  readonly labourFundMinor: number;
  /** Składki na FGŚP za okres (poziom płatnika, blok VII). */
  readonly fgspMinor: number;
  readonly filledAt: string; // YYYY-MM-DD
}

export interface DraTotals {
  readonly insuredCount: number;
  readonly pensionMinor: number;
  readonly disabilityMinor: number;
  readonly sicknessMinor: number;
  readonly accidentMinor: number;
  readonly socialTotalMinor: number;
  readonly benefitsPaidMinor: number;
  readonly healthMinor: number;
  readonly labourFundMinor: number;
  readonly fgspMinor: number;
  readonly grandTotalMinor: number;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

export function draIdentifier(declarationNumber: number, year: number, month: number): string {
  return `${pad2(declarationNumber)}${pad2(month)}${year}`;
}

/** Statutory DRA deadline for the settlement month (art. 47 ust. 1 u.s.u.s.). */
export function draDeadline(year: number, month: number, term: DraPaymentTerm): string {
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const raw = `${nextYear}-${pad2(nextMonth)}-${pad2(DRA_TERM_DAY[term])}`;
  return adjustDueDate(raw);
}

export function validateDra(input: DraInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  checkNip(issues, "payer.nip", input.payer.nip, "NIP płatnika");
  if (input.month < 1 || input.month > 12) {
    issues.push(issue("month", "out_of_range", "Miesiąc okresu rozliczeniowego musi być z zakresu 1–12."));
  }
  if (input.declarationNumber < 1 || input.declarationNumber > 99) {
    issues.push(issue("declarationNumber", "out_of_range", "Numer deklaracji musi być z zakresu 1–99 (1 = pierwotna, kolejne = korekty)."));
  }
  if (input.insured.length === 0 && input.selfOnly == null) {
    issues.push(issue("insured", "required", "Deklaracja musi obejmować co najmniej jedną osobę ubezpieczoną albo płatnika opłacającego składki za siebie."));
  }
  input.insured.forEach((person, i) => {
    const prefix = `insured[${i}]`;
    if (person.lastName.trim() === "" || person.firstName.trim() === "") {
      issues.push(issue(`${prefix}.name`, "required", "Imię i nazwisko ubezpieczonego są wymagane."));
    }
    checkPesel(issues, `${prefix}.pesel`, person.pesel, "PESEL ubezpieczonego");
    if (!/^\d{6}$/.test(person.titleCode)) {
      issues.push(issue(`${prefix}.titleCode`, "invalid_format", "Kod tytułu ubezpieczenia musi mieć 6 cyfr."));
    }
    const amounts: [string, number][] = [
      ["pensionDisabilityBaseMinor", person.pensionDisabilityBaseMinor],
      ["pensionEmployeeMinor", person.pensionEmployeeMinor],
      ["pensionEmployerMinor", person.pensionEmployerMinor],
      ["disabilityEmployeeMinor", person.disabilityEmployeeMinor],
      ["disabilityEmployerMinor", person.disabilityEmployerMinor],
      ["sicknessBaseMinor", person.sicknessBaseMinor],
      ["sicknessMinor", person.sicknessMinor],
      ["accidentBaseMinor", person.accidentBaseMinor],
      ["accidentMinor", person.accidentMinor],
      ["healthBaseMinor", person.healthBaseMinor],
      ["healthMinor", person.healthMinor],
    ];
    for (const [field, value] of amounts) {
      checkMinor(issues, `${prefix}.${field}`, value, field);
    }
    person.benefits.forEach((benefit, j) => {
      if (!/^\d{3}$/.test(benefit.code)) {
        issues.push(issue(`${prefix}.benefits[${j}].code`, "invalid_format", "Kod świadczenia/przerwy musi mieć 3 cyfry."));
      }
      if (benefit.periodFrom > benefit.periodTo) {
        issues.push(issue(`${prefix}.benefits[${j}]`, "inconsistent", "Okres świadczenia: data „od” nie może być późniejsza niż data „do”."));
      }
      checkMinor(issues, `${prefix}.benefits[${j}].amountMinor`, benefit.amountMinor, "kwota świadczenia");
    });
  });
  checkMinor(issues, "labourFundMinor", input.labourFundMinor, "składki FP/FS");
  checkMinor(issues, "fgspMinor", input.fgspMinor, "składki FGŚP");
  const totals = aggregateDra(input);
  if (input.controlTotalMinor != null && input.controlTotalMinor !== totals.grandTotalMinor) {
    issues.push(
      issue(
        "controlTotalMinor",
        "inconsistent",
        `Suma kontrolna (${amountText(input.controlTotalMinor)} zł) nie zgadza się z sumą z raportów imiennych (${amountText(totals.grandTotalMinor)} zł).`,
      ),
    );
  }
  return validationResult(issues);
}

/**
 * Aggregate DRA block totals from the insured rows. FP/FS and FGŚP
 * are not part of the named reports — they are payer-level amounts
 * of the payroll run, carried on the input (blok VII).
 */
export function aggregateDra(input: DraInput): DraTotals {
  let pension = 0;
  let disability = 0;
  let sickness = 0;
  let accident = 0;
  let health = 0;
  let benefits = 0;
  for (const p of input.insured) {
    pension += p.pensionEmployeeMinor + p.pensionEmployerMinor;
    disability += p.disabilityEmployeeMinor + p.disabilityEmployerMinor;
    sickness += p.sicknessMinor;
    accident += p.accidentMinor;
    health += p.healthMinor;
    for (const b of p.benefits) benefits += b.amountMinor;
  }
  const social = pension + disability + sickness + accident;
  return {
    insuredCount: input.insured.length,
    pensionMinor: pension,
    disabilityMinor: disability,
    sicknessMinor: sickness,
    accidentMinor: accident,
    socialTotalMinor: social,
    benefitsPaidMinor: benefits,
    healthMinor: health,
    labourFundMinor: input.labourFundMinor,
    fgspMinor: input.fgspMinor,
    grandTotalMinor: social + health + input.labourFundMinor + input.fgspMinor,
  };
}

function payerBlock(indent: number, payer: DraInput["payer"]): string {
  let out = "";
  out += el("p1", payer.nip, indent);
  out += el("p2", payer.regon, indent);
  out += el("p3", payer.pesel, indent);
  out += el("p4", payer.documentType, indent);
  out += el("p5", payer.documentNumber, indent);
  out += el("p6", payer.shortName ?? payer.fullName, indent);
  out += el("p7", payer.lastName, indent);
  out += el("p8", payer.firstName, indent);
  out += el("p9", payer.birthDate, indent);
  return out;
}

function draXml(input: DraInput, totals: DraTotals): string {
  const id = draIdentifier(input.declarationNumber, input.year, input.month);
  let x = `  <ZUSDRA>\n`;
  x += `    <I>\n${el("p1", id, 3)}${el("p2", input.paymentTerm, 3)}    </I>\n`;
  x += `    <II>\n${payerBlock(3, input.payer)}    </II>\n`;
  x += `    <III>\n${el("p1", totals.insuredCount, 3)}${el("p2", (input.accidentRateBps / 100).toFixed(2), 3)}    </III>\n`;
  // IV — ubezpieczenia społeczne: per fundusz (ubezpieczony, płatnik, razem).
  const rows: string[] = [];
  const pair = (employee: number, employer: number) =>
    [amountText(employee), amountText(employer), amountText(employee + employer)];
  const pen = pair(
    input.insured.reduce((s, p) => s + p.pensionEmployeeMinor, 0),
    input.insured.reduce((s, p) => s + p.pensionEmployerMinor, 0),
  );
  const dis = pair(
    input.insured.reduce((s, p) => s + p.disabilityEmployeeMinor, 0),
    input.insured.reduce((s, p) => s + p.disabilityEmployerMinor, 0),
  );
  const sick = pair(input.insured.reduce((s, p) => s + p.sicknessMinor, 0), 0);
  const acc = pair(0, input.insured.reduce((s, p) => s + p.accidentMinor, 0));
  const flat = [...pen, ...dis, ...sick, ...acc];
  flat.forEach((value, i) => rows.push(el(`p${i + 1}`, value, 3)));
  rows.push(el("p13", amountText(totals.socialTotalMinor), 3));
  x += `    <IV>\n${rows.join("")}    </IV>\n`;
  // V — świadczenia wypłacone, finansowane z FUS (pomniejszają wpłatę).
  x += `    <V>\n${el("p1", amountText(totals.benefitsPaidMinor), 3)}    </V>\n`;
  // VI — ubezpieczenie zdrowotne.
  x += `    <VI>\n${el("p1", amountText(totals.healthMinor), 3)}    </VI>\n`;
  // VII — FP, Fundusz Solidarnościowy i FGŚP (poziom płatnika).
  x += `    <VII>\n${el("p1", amountText(totals.labourFundMinor), 3)}${el("p2", amountText(totals.fgspMinor), 3)}    </VII>\n`;
  // IX — oświadczenie płatnika.
  x += `    <IX>\n${el("p1", input.filledAt, 3)}    </IX>\n`;
  if (input.selfOnly) {
    x += `    <XI>\n`;
    x += el("p1", input.selfOnly.titleCode, 3);
    x += el("p2", amountText(input.selfOnly.incomeBaseMinor), 3);
    x += el("p3", amountText(input.selfOnly.healthBaseMinor), 3);
    if (input.selfOnly.declaredIncomeMinor != null) {
      x += el("p4", amountText(input.selfOnly.declaredIncomeMinor), 3);
    }
    x += `    </XI>\n`;
  }
  x += `  </ZUSDRA>\n`;
  return x;
}

function rcaXml(input: DraInput, person: DraInsuredInput): string {
  const id = draIdentifier(input.declarationNumber, input.year, input.month);
  let x = `  <ZUSRCA>\n`;
  x += `    <I>\n${el("p1", id, 3)}    </I>\n`;
  x += `    <II>\n${payerBlock(3, input.payer)}    </II>\n`;
  x += `    <III>\n`;
  x += el("p1", person.lastName, 3);
  x += el("p2", person.firstName, 3);
  x += el("p3", person.pesel, 3);
  x += el("p4", person.nip, 3);
  x += el("p7", person.birthDate, 3);
  x += `    </III>\n`;
  x += `    <IVA>\n`;
  x += el("p1", person.titleCode, 3);
  x += el("p2", amountText(person.pensionDisabilityBaseMinor), 3);
  x += el("p3", amountText(person.pensionEmployeeMinor), 3);
  x += el("p4", amountText(person.pensionEmployerMinor), 3);
  x += el("p5", amountText(person.pensionDisabilityBaseMinor), 3);
  x += el("p6", amountText(person.disabilityEmployeeMinor), 3);
  x += el("p7", amountText(person.disabilityEmployerMinor), 3);
  x += el("p8", amountText(person.sicknessBaseMinor), 3);
  x += el("p9", amountText(person.sicknessMinor), 3);
  x += el("p10", amountText(person.accidentBaseMinor), 3);
  x += el("p11", amountText(person.accidentMinor), 3);
  x += el("p12", amountText(person.healthBaseMinor), 3);
  x += el("p13", amountText(person.healthMinor), 3);
  x += `    </IVA>\n`;
  x += `  </ZUSRCA>\n`;
  return x;
}

function rzaXml(input: DraInput, person: DraInsuredInput): string {
  const id = draIdentifier(input.declarationNumber, input.year, input.month);
  let x = `  <ZUSRZA>\n`;
  x += `    <I>\n${el("p1", id, 3)}    </I>\n`;
  x += `    <II>\n${payerBlock(3, input.payer)}    </II>\n`;
  x += `    <III>\n`;
  x += el("p1", person.lastName, 3);
  x += el("p2", person.firstName, 3);
  x += el("p3", person.pesel, 3);
  x += el("p4", person.nip, 3);
  x += el("p7", person.birthDate, 3);
  x += `    </III>\n`;
  x += `    <IV>\n`;
  x += el("p1", person.titleCode, 3);
  x += el("p2", amountText(person.healthBaseMinor), 3);
  x += el("p3", amountText(person.healthMinor), 3);
  x += `    </IV>\n`;
  x += `  </ZUSRZA>\n`;
  return x;
}

function rsaXml(input: DraInput, person: DraInsuredInput): string {
  const id = draIdentifier(input.declarationNumber, input.year, input.month);
  let x = `  <ZUSRSA>\n`;
  x += `    <I>\n${el("p1", id, 3)}    </I>\n`;
  x += `    <II>\n${payerBlock(3, input.payer)}    </II>\n`;
  x += `    <III>\n`;
  x += el("p1", person.lastName, 3);
  x += el("p2", person.firstName, 3);
  x += el("p3", person.pesel, 3);
  x += `    </III>\n`;
  person.benefits.forEach((benefit, i) => {
    const block = String.fromCharCode(65 + i); // A, B, C...
    x += `    <III${block}>\n`;
    x += el("p1", person.titleCode, 3);
    x += el("p2", benefit.code, 3);
    x += el("p3", benefit.periodFrom, 3);
    x += el("p4", benefit.periodTo, 3);
    x += el("p5", benefit.days, 3);
    x += el("p6", amountText(benefit.amountMinor), 3);
    x += `    </III${block}>\n`;
  });
  x += `  </ZUSRSA>\n`;
  return x;
}

export function generateDra(input: DraInput): GeneratedFiling {
  const validation = validateDra(input);
  const totals = aggregateDra(input);
  let xml: string | null = null;
  if (validation.ok) {
    let body = draXml(input, totals);
    for (const person of input.insured) {
      body += person.healthOnly ? rzaXml(input, person) : rcaXml(input, person);
      if (person.benefits.length > 0) body += rsaXml(input, person);
    }
    xml = xmlDocument(
      `<KEDU wersja_schemy="${KEDU_SCHEMA_VERSION}">\n${body}</KEDU>\n`,
    );
  }
  return {
    form: "ZUS DRA",
    schema: {
      form: "ZUS DRA",
      variant: input.declarationNumber,
      structureVersion: `KEDU ${KEDU_SCHEMA_VERSION}`,
      validFrom: "2024-01-01",
      validTo: null,
      source: DRA_SOURCE,
    },
    validation,
    xml,
    channelPl:
      "Import pliku KEDU w programie Płatnik albo eZUS/PUE ZUS; ZUS nie udostępnia API składania programom księgowym.",
    deadline: {
      date: draDeadline(input.year, input.month, input.paymentTerm),
      kind: "statutory",
      legalBasisPl: DRA_SOURCE.legalBasisPl,
    },
    notePl:
      input.declarationNumber > 1
        ? "Korekta deklaracji rozliczeniowej — identyfikator deklaracji ma kolejny numer; różnice składek rozlicza się z odsetkami wg zasad ZUS."
        : "Deklaracja pierwotna. Walidacja SALDO jest strukturalna (układ KEDU, sumy kontrolne, cyfry kontrolne NIP/PESEL) — ostateczną walidację wykonuje Płatnik/eZUS przy imporcie.",
  };
}
