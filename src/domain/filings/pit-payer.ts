/**
 * SALDO FILINGS — PIT-11 and PIT-4R payer declarations, e-Deklaracje XML.
 *
 * Audit position 13 (P1): payroll produced preparatory CSV/JSON rows
 * for PIT-11/PIT-4R but no e-Deklaracje XML. This module generates
 * both documents in the MF e-Deklaracje envelope (Naglowek /
 * Podmiot1 / PozycjeSzczegolowe), with field positions held in a
 * versioned map per form variant.
 *
 * Legal basis: art. 39 ust. 1 and art. 42 ust. 2 ustawy z 26.07.1991 r.
 * o podatku dochodowym od osób fizycznych (PIT-11: to the tax office
 * electronically by the end of January, to the taxpayer by the end of
 * February) and art. 38 ust. 1a (PIT-4R: annual payer declaration by
 * the end of January). Amounts are full złoty per art. 63 § 1
 * Ordynacji podatkowej; advances are aggregated from payroll results,
 * never retyped.
 *
 * Validation is structural (envelope, checksums, cross-sums between
 * PIT-11 rows and the PIT-4R annual total). The MF XSD schemas are
 * not embedded, so the e-Deklaracje gateway remains the final
 * authority (see filings/common.ts). SALDO does not transmit the
 * files itself — e-Deklaracje requires the payer's qualified
 * signature / trusted profile authorisation.
 */
import {
  checkDate,
  checkNip,
  checkPesel,
  el,
  fullZlotyText,
  issue,
  validationResult,
  xmlDocument,
  FILINGS_VERIFIED_AT,
  FILING_SOURCES,
  type AddressData,
  type FormSchema,
  type GeneratedFiling,
  type LegalSource,
  type TaxpayerIdentity,
  type ValidationIssue,
  type ValidationResult,
} from "./common.ts";
import { roundToFullZloty } from "../tax/calculations.ts";
import { adjustDueDate } from "../tax/calendar.ts";

export const PIT11_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 39 ust. 1 i art. 42 ust. 2 ustawy z 26.07.1991 r. o podatku dochodowym od osób fizycznych",
  sourceUrl: FILING_SOURCES.pit,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const PIT4R_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 38 ust. 1a ustawy z 26.07.1991 r. o podatku dochodowym od osób fizycznych",
  sourceUrl: FILING_SOURCES.pit,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const PIT11_SCHEMA: FormSchema = {
  form: "PIT-11",
  variant: 29,
  structureVersion: "2-0E",
  validFrom: "2024-01-01",
  validTo: null,
  source: PIT11_SOURCE,
};

export const PIT4R_SCHEMA: FormSchema = {
  form: "PIT-4R",
  variant: 15,
  structureVersion: "2-0E",
  validFrom: "2024-01-01",
  validTo: null,
  source: PIT4R_SOURCE,
};

export type Pit11SourceKind =
  | "employment" // stosunek pracy (wiersz 1)
  | "pension-pl" // emerytury i renty krajowe (wiersz 2)
  | "activity" // działalność wykonywana osobiście: umowy zlecenia/o dzieło (wiersz 5)
  | "copyright" // prawa autorskie 50% KUP (wiersz 7)
  | "other"; // inne źródła (wiersz 10)

export interface Pit11Row {
  readonly source: Pit11SourceKind;
  readonly revenueMinor: number;
  readonly kupMinor: number;
  readonly exemptRevenueMinor: number;
  readonly advanceMinor: number;
}

export interface Pit11Input {
  readonly payer: TaxpayerIdentity & { readonly address: AddressData };
  readonly taxpayer: TaxpayerIdentity & {
    readonly address: AddressData;
    readonly taxOfficeName: string;
  };
  readonly year: number;
  /** 1 = złożenie, 2 = korekta. */
  readonly purpose: 1 | 2;
  readonly taxOfficeCode: string;
  readonly rows: readonly Pit11Row[];
  /** Składki społeczne podlegające odliczeniu (część E), grosze. */
  readonly socialDeductibleMinor: number;
  /** Składka zdrowotna podlegająca odliczeniu (część E), grosze. */
  readonly healthDeductibleMinor: number;
  readonly youthExemptionUsed: boolean;
}

/**
 * Field positions of PIT-11(29) PozycjeSzczegolowe per income-source
 * row (przychód, koszty, dochód, dochód zwolniony, zaliczka).
 * Dochód is computed (przychód − koszty), never taken from input.
 */
export const PIT11_ROW_POSITIONS: Readonly<
  Record<Pit11SourceKind, readonly [number, number, number, number, number]>
> = {
  employment: [29, 30, 31, 32, 33],
  "pension-pl": [37, 38, 39, 40, 41],
  activity: [53, 54, 55, 56, 57],
  copyright: [61, 62, 63, 64, 65],
  other: [77, 78, 79, 80, 81],
};

export const PIT11_SOCIAL_POSITION = 70;
export const PIT11_HEALTH_POSITION = 71;

export function pit11RowIncomeMinor(row: Pit11Row): number {
  return Math.max(0, row.revenueMinor - row.kupMinor);
}

export function validatePit11(input: Pit11Input): ValidationResult {
  const issues: ValidationIssue[] = [];
  checkNip(issues, "payer.nip", input.payer.nip, "NIP płatnika");
  if (input.taxpayer.naturalPerson) {
    checkPesel(issues, "taxpayer.pesel", input.taxpayer.pesel, "PESEL podatnika");
    checkDate(issues, "taxpayer.birthDate", input.taxpayer.birthDate, "data urodzenia podatnika");
  }
  if (input.rows.length === 0) {
    issues.push(issue("rows", "required", "PIT-11 musi zawierać co najmniej jeden wiersz przychodów."));
  }
  const seen = new Set<string>();
  input.rows.forEach((row, i) => {
    if (seen.has(row.source)) {
      issues.push(issue(`rows[${i}].source`, "inconsistent", "Każde źródło przychodu występuje w PIT-11 w jednym wierszu — zsumuj pozycje przed generowaniem."));
    }
    seen.add(row.source);
    if (row.kupMinor > row.revenueMinor) {
      issues.push(issue(`rows[${i}].kupMinor`, "inconsistent", "Koszty uzyskania przychodów nie mogą przekraczać przychodu w wierszu."));
    }
    if (row.exemptRevenueMinor > row.revenueMinor) {
      issues.push(issue(`rows[${i}].exemptRevenueMinor`, "inconsistent", "Przychód zwolniony nie może przekraczać przychodu w wierszu."));
    }
    if (row.advanceMinor < 0 || row.revenueMinor < 0 || row.kupMinor < 0) {
      issues.push(issue(`rows[${i}]`, "out_of_range", "Kwoty wiersza PIT-11 nie mogą być ujemne."));
    }
  });
  return validationResult(issues);
}

function addressXml(indent: number, a: AddressData): string {
  let x = "";
  x += el("KodKraju", a.countryCode, indent);
  x += el("Wojewodztwo", a.voivodeship, indent);
  x += el("Powiat", a.county, indent);
  x += el("Gmina", a.commune, indent);
  x += el("KodPocztowy", a.postalCode, indent);
  x += el("Miejscowosc", a.city, indent);
  x += el("Ulica", a.street, indent);
  x += el("NrDomu", a.houseNumber, indent);
  x += el("NrLokalu", a.flatNumber, indent);
  return x;
}

function podmiotXml(
  indent: number,
  role: string,
  person: TaxpayerIdentity & { readonly address: AddressData },
  element = "Podmiot1",
): string {
  let x = `${"  ".repeat(indent)}<${element} rola="${role}">\n`;
  if (person.naturalPerson) {
    x += `${"  ".repeat(indent + 1)}<OsobaFizyczna>\n`;
    x += el("NIP", person.nip, indent + 2);
    x += el("ImiePierwsze", person.firstName, indent + 2);
    x += el("Nazwisko", person.lastName, indent + 2);
    x += el("DataUrodzenia", person.birthDate, indent + 2);
    x += el("PESEL", person.pesel, indent + 2);
    x += `${"  ".repeat(indent + 1)}</OsobaFizyczna>\n`;
  } else {
    x += `${"  ".repeat(indent + 1)}<OsobaNiefizyczna>\n`;
    x += el("NIP", person.nip, indent + 2);
    x += el("PelnaNazwa", person.fullName, indent + 2);
    x += el("REGON", person.regon, indent + 2);
    x += `${"  ".repeat(indent + 1)}</OsobaNiefizyczna>\n`;
  }
  x += `${"  ".repeat(indent + 1)}<AdresZamieszkaniaSiedziby rodzajAdresu="1">\n`;
  x += addressXml(indent + 2, person.address);
  x += `${"  ".repeat(indent + 1)}</AdresZamieszkaniaSiedziby>\n`;
  x += `${"  ".repeat(indent)}</${element}>\n`;
  return x;
}

function headerXml(
  schema: FormSchema,
  year: number,
  purpose: 1 | 2,
  taxOfficeCode: string,
): string {
  let x = `  <Naglowek>\n`;
  x += `    <KodFormularza kodSystemowy="${schema.form} (${schema.variant})" kodPodatku="PIT" rodzajZobowiazania="Z" wersjaSchemy="${schema.structureVersion}">${schema.form}</KodFormularza>\n`;
  x += el("WariantFormularza", schema.variant, 2);
  x += el("CelZlozenia", purpose, 2);
  x += el("Rok", year, 2);
  x += el("KodUrzedu", taxOfficeCode, 2);
  x += `  </Naglowek>\n`;
  return x;
}

export function generatePit11(input: Pit11Input): GeneratedFiling {
  const validation = validatePit11(input);
  let xml: string | null = null;
  if (validation.ok) {
    let positions = "";
    for (const row of input.rows) {
      const [pRev, pKup, pInc, pExempt, pAdv] = PIT11_ROW_POSITIONS[row.source];
      positions += el(`P_${pRev}`, fullZlotyText(roundToFullZloty(row.revenueMinor)), 2);
      positions += el(`P_${pKup}`, fullZlotyText(roundToFullZloty(row.kupMinor)), 2);
      positions += el(`P_${pInc}`, fullZlotyText(roundToFullZloty(pit11RowIncomeMinor(row))), 2);
      positions += el(`P_${pExempt}`, fullZlotyText(roundToFullZloty(row.exemptRevenueMinor)), 2);
      positions += el(`P_${pAdv}`, fullZlotyText(roundToFullZloty(row.advanceMinor)), 2);
    }
    if (input.socialDeductibleMinor > 0) {
      positions += el(`P_${PIT11_SOCIAL_POSITION}`, fullZlotyText(roundToFullZloty(input.socialDeductibleMinor)), 2);
    }
    if (input.healthDeductibleMinor > 0) {
      positions += el(`P_${PIT11_HEALTH_POSITION}`, fullZlotyText(roundToFullZloty(input.healthDeductibleMinor)), 2);
    }
    xml = xmlDocument(
      `<Deklaracja>\n` +
        headerXml(PIT11_SCHEMA, input.year, input.purpose, input.taxOfficeCode) +
        podmiotXml(1, "Płatnik", input.payer) +
        podmiotXml(1, "Podatnik", input.taxpayer, "Podmiot2") +
        `  <PozycjeSzczegolowe>\n${positions}  </PozycjeSzczegolowe>\n` +
        `  <Pouczenie>W przypadku niewpłacenia w obowiązującym terminie kwoty z poz. zaliczek albo wpłacenia jej w niepełnej wysokości niniejsza informacja stanowi podstawę do wystawienia tytułu wykonawczego (art. 26a § 1 pkt 2 Ordynacji podatkowej).</Pouczenie>\n` +
        `</Deklaracja>\n`,
    );
  }
  return {
    form: "PIT-11",
    schema: PIT11_SCHEMA,
    validation,
    xml,
    channelPl:
      "Wysyłka przez e-Deklaracje / Twój e-PIT z podpisem kwalifikowanym albo danymi autoryzującymi; SALDO nie wysyła samo.",
    deadline: {
      date: adjustDueDate(`${input.year + 1}-01-31`),
      kind: "statutory",
      legalBasisPl: PIT11_SOURCE.legalBasisPl,
    },
    notePl:
      "PIT-11 do urzędu skarbowego do końca stycznia (elektronicznie), egzemplarz podatnika do końca lutego. Kwoty w pełnych złotych (art. 63 § 1 Ordynacji). Walidacja strukturalna SALDO — ostateczna walidacja XSD na bramce e-Deklaracje.",
  };
}

/* --------------------------------- PIT-4R -------------------------------- */

export interface Pit4rMonth {
  readonly month: number; // 1-12
  readonly taxpayerCount: number;
  /** Zaliczki pobrane przez płatnika w miesiącu, grosze. */
  readonly advancesMinor: number;
  /** Potrącone wynagrodzenie płatnika (0,6% terminowo wpłaconych zaliczek), grosze. */
  readonly payerRemunerationMinor: number;
}

export interface Pit4rInput {
  readonly payer: TaxpayerIdentity & { readonly address: AddressData };
  readonly year: number;
  readonly purpose: 1 | 2;
  readonly taxOfficeCode: string;
  readonly months: readonly Pit4rMonth[];
}

/** PIT-4R(15) positions per month: (liczba podatników, zaliczki, wynagrodzenie płatnika, do wpłaty). */
export const PIT4R_MONTH_POSITIONS: Readonly<
  Record<number, readonly [number, number, number, number]>
> = {
  1: [28, 29, 30, 31],
  2: [32, 33, 34, 35],
  3: [36, 37, 38, 39],
  4: [40, 41, 42, 43],
  5: [44, 45, 46, 47],
  6: [48, 49, 50, 51],
  7: [52, 53, 54, 55],
  8: [56, 57, 58, 59],
  9: [60, 61, 62, 63],
  10: [64, 65, 66, 67],
  11: [68, 69, 70, 71],
  12: [72, 73, 74, 75],
};
export const PIT4R_TOTAL_POSITION = 76;

export function pit4rTotalMinor(input: Pit4rInput): number {
  return input.months.reduce(
    (s, m) => s + Math.max(0, m.advancesMinor - m.payerRemunerationMinor),
    0,
  );
}

export function validatePit4r(input: Pit4rInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  checkNip(issues, "payer.nip", input.payer.nip, "NIP płatnika");
  const seen = new Set<number>();
  for (const m of input.months) {
    if (m.month < 1 || m.month > 12) {
      issues.push(issue("months", "out_of_range", "Miesiąc PIT-4R musi być z zakresu 1–12."));
    }
    if (seen.has(m.month)) {
      issues.push(issue("months", "inconsistent", `Miesiąc ${m.month} występuje w PIT-4R więcej niż raz.`));
    }
    seen.add(m.month);
    if (m.payerRemunerationMinor > m.advancesMinor) {
      issues.push(issue("months", "inconsistent", "Wynagrodzenie płatnika nie może przekraczać pobranych zaliczek miesiąca."));
    }
    if (m.advancesMinor < 0 || m.taxpayerCount < 0) {
      issues.push(issue("months", "out_of_range", "Kwoty i liczby PIT-4R nie mogą być ujemne."));
    }
  }
  return validationResult(issues);
}

export function generatePit4r(input: Pit4rInput): GeneratedFiling {
  const validation = validatePit4r(input);
  let xml: string | null = null;
  if (validation.ok) {
    let positions = "";
    const sorted = [...input.months].sort((a, b) => a.month - b.month);
    for (const m of sorted) {
      const [pCount, pAdv, pRem, pPay] = PIT4R_MONTH_POSITIONS[m.month];
      const payable = Math.max(0, m.advancesMinor - m.payerRemunerationMinor);
      positions += el(`P_${pCount}`, m.taxpayerCount, 2);
      positions += el(`P_${pAdv}`, fullZlotyText(roundToFullZloty(m.advancesMinor)), 2);
      positions += el(`P_${pRem}`, fullZlotyText(roundToFullZloty(m.payerRemunerationMinor)), 2);
      positions += el(`P_${pPay}`, fullZlotyText(roundToFullZloty(payable)), 2);
    }
    positions += el(
      `P_${PIT4R_TOTAL_POSITION}`,
      fullZlotyText(roundToFullZloty(pit4rTotalMinor(input))),
      2,
    );
    xml = xmlDocument(
      `<Deklaracja>\n` +
        headerXml(PIT4R_SCHEMA, input.year, input.purpose, input.taxOfficeCode) +
        podmiotXml(1, "Płatnik", input.payer) +
        `  <PozycjeSzczegolowe>\n${positions}  </PozycjeSzczegolowe>\n` +
        `</Deklaracja>\n`,
    );
  }
  return {
    form: "PIT-4R",
    schema: PIT4R_SCHEMA,
    validation,
    xml,
    channelPl:
      "Wysyłka przez e-Deklaracje z podpisem kwalifikowanym albo profilem zaufanym; SALDO nie wysyła samo.",
    deadline: {
      date: adjustDueDate(`${input.year + 1}-01-31`),
      kind: "statutory",
      legalBasisPl: PIT4R_SOURCE.legalBasisPl,
    },
    notePl:
      "Roczna deklaracja płatnika do końca stycznia roku następującego po roku podatkowym. Suma roczna musi zgadzać się z sumą zaliczek z informacji PIT-11 podatników.",
  };
}

/** Cross-check: suma zaliczek PIT-4R vs suma zaliczek z zestawu PIT-11. */
export function pit4rMatchesPit11(
  pit4r: Pit4rInput,
  pit11AdvancesMinor: readonly number[],
): boolean {
  const fromPit4r = pit4r.months.reduce((s, m) => s + m.advancesMinor, 0);
  const fromPit11 = pit11AdvancesMinor.reduce((s, v) => s + v, 0);
  return roundToFullZloty(fromPit4r) === roundToFullZloty(fromPit11);
}
