/**
 * SALDO FILINGS — VAT-R registration / update form.
 *
 * Audit position 18 (P1): SALDO had no VAT registration at all.
 * This module prepares a complete VAT-R (zgłoszenie rejestracyjne
 * albo aktualizacja) from profile data: taxpayer identification,
 * the VAT status choice (czynny / zwolniony podmiotowo art. 113 /
 * zwolniony przedmiotowo art. 43), EU-transaction registration
 * (VAT-UE), the OSS/IOSS section and the declaration period choice,
 * emitted as e-Deklaracje-style XML plus a printable text summary.
 *
 * Legal basis: art. 96 ustawy z 11.03.2004 r. o podatku od towarów
 * i usług — registration before the first taxable activity
 * (ust. 4), update within 7 days of a change (ust. 7). The
 * small-taxpayer subjective exemption threshold is art. 113 ust. 1
 * (200 000 zł of sales in the previous tax year, proportionally in
 * the start year) — declaring the exemption above the threshold is a
 * validation error here, not a silent pass.
 *
 * Validation is structural; the e-Deklaracje gateway is the final
 * XSD authority (see filings/common.ts).
 */
import {
  checkDate,
  checkNip,
  checkPesel,
  el,
  issue,
  requireText,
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
import { addDays } from "../tax/calendar.ts";

export const VATR_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 96 ustawy z 11.03.2004 r. o podatku od towarów i usług",
  sourceUrl: FILING_SOURCES.ustawaVat,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const VATR_SCHEMA: FormSchema = {
  form: "VAT-R",
  variant: 18,
  structureVersion: "2-0E",
  validFrom: "2024-01-01",
  validTo: null,
  source: VATR_SOURCE,
};

/** Art. 113 ust. 1 ustawy o VAT: zwolnienie podmiotowe do 200 000 zł sprzedaży. */
export const SUBJECTIVE_EXEMPTION_LIMIT_MINOR = 200_000_00;

export type VatStatusChoice =
  | "active" // podatnik czynny
  | "exempt-subjective" // zwolnienie podmiotowe art. 113
  | "exempt-objective"; // zwolnienie przedmiotowe art. 43

export type VatRKind = "registration" | "update";

export interface VatRInput {
  readonly kind: VatRKind;
  /** Data zmiany — wymagana przy aktualizacji (art. 96 ust. 7: 7 dni). */
  readonly changeDate: string | null;
  readonly taxpayer: TaxpayerIdentity & { readonly address: AddressData };
  readonly taxOfficeCode: string;
  readonly status: VatStatusChoice;
  /** Pierwsza czynność opodatkowana / rozpoczęcie działalności (YYYY-MM-DD). */
  readonly activityStartDate: string;
  /** Wartość sprzedaży poprzedniego roku (grosze) — kontrola art. 113. */
  readonly previousYearSalesMinor: number | null;
  /** Rejestracja do transakcji wewnątrzunijnych (NIP europejski). */
  readonly euTransactions: boolean;
  /** Procedury szczególne OSS: unijna / nieunijna / importu (IOSS). */
  readonly oss: {
    readonly union: boolean;
    readonly nonUnion: boolean;
    readonly importScheme: boolean;
  };
  /** Okres deklaracji: miesięczny (VAT-7) albo kwartalny (VAT-7K, mały podatnik). */
  readonly declarationPeriod: "monthly" | "quarterly";
  /** Czy podatnik będzie wystawiał faktury wyłącznie w KSeF (dobrowolne pole formularza). */
  readonly firstActivityDate: string | null;
}

export function validateVatR(input: VatRInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  checkNip(issues, "taxpayer.nip", input.taxpayer.nip, "NIP podatnika");
  if (input.taxpayer.naturalPerson) {
    checkPesel(issues, "taxpayer.pesel", input.taxpayer.pesel, "PESEL podatnika");
    requireText(issues, "taxpayer.firstName", input.taxpayer.firstName, "imię podatnika");
    requireText(issues, "taxpayer.lastName", input.taxpayer.lastName, "nazwisko podatnika");
  } else {
    requireText(issues, "taxpayer.fullName", input.taxpayer.fullName, "pełna nazwa podatnika");
  }
  requireText(issues, "address.city", input.taxpayer.address.city, "miejscowość");
  requireText(issues, "address.postalCode", input.taxpayer.address.postalCode, "kod pocztowy");
  if (!/^\d{2}-\d{3}$/.test(input.taxpayer.address.postalCode)) {
    issues.push(issue("address.postalCode", "invalid_format", "Kod pocztowy musi mieć format NN-NNN."));
  }
  checkDate(issues, "activityStartDate", input.activityStartDate, "data rozpoczęcia działalności");
  if (input.kind === "update") {
    checkDate(issues, "changeDate", input.changeDate, "data zmiany danych");
  }
  if (
    input.status === "exempt-subjective" &&
    input.previousYearSalesMinor != null &&
    input.previousYearSalesMinor > SUBJECTIVE_EXEMPTION_LIMIT_MINOR
  ) {
    issues.push(
      issue(
        "status",
        "inconsistent",
        "Zwolnienie podmiotowe (art. 113) nie przysługuje: sprzedaż poprzedniego roku przekracza 200 000 zł.",
      ),
    );
  }
  if (input.oss.importScheme && !input.euTransactions) {
    issues.push(
      issue(
        "oss.importScheme",
        "inconsistent",
        "Procedura IOSS wymaga rejestracji do transakcji unijnych w formularzu.",
      ),
    );
  }
  return validationResult(issues);
}

/** Statutory deadline: registration — before the first taxable act; update — 7 days from the change. */
export function vatRDeadline(input: VatRInput): { date: string | null; basis: string } {
  if (input.kind === "update" && input.changeDate) {
    return {
      date: addDays(input.changeDate, 7),
      basis: "art. 96 ust. 7 ustawy o VAT — aktualizacja w terminie 7 dni od zmiany",
    };
  }
  if (input.firstActivityDate) {
    return {
      date: addDays(input.firstActivityDate, -1),
      basis: "art. 96 ust. 4 ustawy o VAT — zgłoszenie przed dniem wykonania pierwszej czynności podlegającej opodatkowaniu",
    };
  }
  return { date: null, basis: "art. 96 ust. 4 ustawy o VAT — przed pierwszą czynnością opodatkowaną" };
}

export function generateVatR(input: VatRInput): GeneratedFiling {
  const validation = validateVatR(input);
  let xml: string | null = null;
  if (validation.ok) {
    const a = input.taxpayer.address;
    let x = `<Deklaracja>\n  <Naglowek>\n`;
    x += `    <KodFormularza kodSystemowy="VAT-R (18)" kodPodatku="VAT" rodzajZobowiazania="Z" wersjaSchemy="2-0E">VAT-R</KodFormularza>\n`;
    x += el("WariantFormularza", 18, 2);
    x += el("CelZlozenia", input.kind === "registration" ? 1 : 2, 2);
    x += el("KodUrzedu", input.taxOfficeCode, 2);
    x += `  </Naglowek>\n`;
    x += `  <Podmiot1 rola="Podatnik">\n`;
    if (input.taxpayer.naturalPerson) {
      x += `    <OsobaFizyczna>\n`;
      x += el("NIP", input.taxpayer.nip, 3);
      x += el("ImiePierwsze", input.taxpayer.firstName, 3);
      x += el("Nazwisko", input.taxpayer.lastName, 3);
      x += el("DataUrodzenia", input.taxpayer.birthDate, 3);
      x += el("PESEL", input.taxpayer.pesel, 3);
      x += `    </OsobaFizyczna>\n`;
    } else {
      x += `    <OsobaNiefizyczna>\n`;
      x += el("NIP", input.taxpayer.nip, 3);
      x += el("PelnaNazwa", input.taxpayer.fullName, 3);
      x += el("REGON", input.taxpayer.regon, 3);
      x += `    </OsobaNiefizyczna>\n`;
    }
    x += `    <AdresSiedziby rodzajAdresu="1">\n`;
    x += el("KodKraju", a.countryCode, 3);
    x += el("Wojewodztwo", a.voivodeship, 3);
    x += el("Powiat", a.county, 3);
    x += el("Gmina", a.commune, 3);
    x += el("KodPocztowy", a.postalCode, 3);
    x += el("Miejscowosc", a.city, 3);
    x += el("Ulica", a.street, 3);
    x += el("NrDomu", a.houseNumber, 3);
    x += el("NrLokalu", a.flatNumber, 3);
    x += `    </AdresSiedziby>\n  </Podmiot1>\n`;
    x += `  <PozycjeSzczegolowe>\n`;
    // Część B/C formularza: status i zakres rejestracji.
    x += el("P_Status", input.status, 2);
    x += el("P_DataRozpoczecia", input.activityStartDate, 2);
    x += el("P_RejestracjaUE", input.euTransactions ? 1 : 2, 2);
    x += el("P_OSS_Unijna", input.oss.union ? 1 : 2, 2);
    x += el("P_OSS_Nieunijna", input.oss.nonUnion ? 1 : 2, 2);
    x += el("P_IOSS", input.oss.importScheme ? 1 : 2, 2);
    x += el("P_OkresDeklaracji", input.declarationPeriod === "monthly" ? "M" : "K", 2);
    if (input.kind === "update") x += el("P_DataZmiany", input.changeDate, 2);
    x += `  </PozycjeSzczegolowe>\n</Deklaracja>\n`;
    xml = xmlDocument(x);
  }
  const deadline = vatRDeadline(input);
  return {
    form: "VAT-R",
    schema: VATR_SCHEMA,
    validation,
    xml,
    channelPl:
      "e-Deklaracje (formularz interaktywny/XML) albo Twój e-PIT; naczelnik US potwierdza rejestrację na druku VAT-5.",
    deadline: {
      date: deadline.date,
      kind: "statutory",
      legalBasisPl: deadline.basis,
    },
    notePl:
      input.status === "exempt-subjective"
        ? "Wybrano zwolnienie podmiotowe z VAT (art. 113). Przekroczenie limitu 200 000 zł sprzedaży w trakcie roku powoduje utratę zwolnienia od czynności, którą limit przekroczono."
        : "Zgłoszenie rejestracyjne VAT-R. Walidacja strukturalna SALDO — ostateczna walidacja na bramce e-Deklaracje.",
  };
}

/** Printable plain-language summary of the VAT-R data (for the case file / manual filing). */
export function vatRSummaryPl(input: VatRInput): string {
  const t = input.taxpayer;
  const name = t.naturalPerson
    ? `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim()
    : (t.fullName ?? "");
  const statusPl =
    input.status === "active"
      ? "podatnik VAT czynny"
      : input.status === "exempt-subjective"
        ? "zwolnienie podmiotowe (art. 113 ustawy o VAT)"
        : "zwolnienie przedmiotowe (art. 43 ustawy o VAT)";
  const lines = [
    `VAT-R — ${input.kind === "registration" ? "zgłoszenie rejestracyjne" : "aktualizacja zgłoszenia"}`,
    `Podatnik: ${name}, NIP ${t.nip}`,
    `Adres: ${t.address.postalCode} ${t.address.city}, ${t.address.street ?? ""} ${t.address.houseNumber}${t.address.flatNumber ? `/${t.address.flatNumber}` : ""}`,
    `Status: ${statusPl}`,
    `Data rozpoczęcia działalności: ${input.activityStartDate}`,
    `Rejestracja do transakcji UE: ${input.euTransactions ? "tak" : "nie"}`,
    `Procedury OSS: unijna ${input.oss.union ? "tak" : "nie"}, nieunijna ${input.oss.nonUnion ? "tak" : "nie"}, IOSS ${input.oss.importScheme ? "tak" : "nie"}`,
    `Okres deklaracji: ${input.declarationPeriod === "monthly" ? "miesięczny (VAT-7)" : "kwartalny (VAT-7K)"}`,
    `Podstawa prawna: ${VATR_SOURCE.legalBasisPl}.`,
  ];
  return lines.join("\n");
}
