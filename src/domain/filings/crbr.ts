/**
 * SALDO FILINGS — CRBR beneficial-owner filing preparation.
 *
 * Audit position 37 (P1): SALDO at most tracked a governance
 * deadline; the filing data itself was not prepared. The Central
 * Register of Beneficial Owners has no filing API — zgłoszenie goes
 * through the CRBR portal signed with a qualified signature or
 * trusted profile — so, like every other filing in this package,
 * SALDO prepares the complete, validated data set plus the case
 * deadline and the official channel.
 *
 * Legal basis: ustawa z 1.03.2018 r. o przeciwdziałaniu praniu
 * pieniędzy oraz finansowaniu terroryzmu — beneficial owner
 * definition art. 2 ust. 2 pkt 1 (>25% of shares or voting rights,
 * control by other means; when no such person can be identified,
 * a senior managing official), filing content art. 59, deadline
 * art. 60: 14 days from the KRS entry, and 14 days from a change
 * for updates. Failure to file carries a fine of up to
 * 1 000 000 zł (art. 153) — named here because it is the reason the
 * deadline is typed statutory, not internal.
 */
import {
  checkDate,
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

export const CRBR_SOURCE: LegalSource = {
  legalBasisPl:
    "art. 2 ust. 2 pkt 1, art. 59 i art. 60 ustawy z 1.03.2018 r. o przeciwdziałaniu praniu pieniędzy oraz finansowaniu terroryzmu",
  sourceUrl: FILING_SOURCES.aml,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const CRBR_DEADLINE_DAYS = 14;

export interface CrbrEntity {
  readonly name: string;
  readonly legalFormPl: string; // np. spółka z ograniczoną odpowiedzialnością
  readonly seatAddressLine: string;
  readonly krs: string;
  readonly nip: string;
}

export type CrbrControlKind =
  | "shares-over-25" // >25% udziałów/akcji
  | "votes-over-25" // >25% głosów
  | "control-other" // kontrola innymi środkami (umowa, powiązania)
  | "senior-official"; // wyższe stanowisko kierownicze (gdy nie ustalono beneficjenta)

export interface CrbrOwnerInput {
  readonly firstName: string;
  readonly lastName: string;
  readonly citizenship: string;
  readonly countryOfResidence: string;
  readonly pesel: string | null;
  readonly birthDate: string | null; // gdy brak PESEL
  /** Udział w kapitale / prawach głosu, w punktach bazowych (2500 = 25%). */
  readonly shareBps: number;
  readonly votesBps: number;
  readonly controlKinds: readonly CrbrControlKind[];
  /** Opis charakteru uprawnień, np. "wspólnik — 60% udziałów i głosów". */
  readonly rightsDescriptionPl: string;
}

export interface CrbrInput {
  readonly kind: "initial" | "update";
  readonly entity: CrbrEntity;
  readonly owners: readonly CrbrOwnerInput[];
  /** Data wpisu do KRS (zgłoszenie) albo data zaistnienia zmiany (aktualizacja). */
  readonly triggerDate: string;
  readonly filedByName: string;
}

export interface CrbrFiling {
  readonly validation: ValidationResult;
  readonly source: LegalSource;
  /** Owners after the >25% determination, with the resulting status per person. */
  readonly determination: readonly {
    readonly owner: CrbrOwnerInput;
    readonly isBeneficialOwner: boolean;
    readonly basisPl: string;
  }[];
  readonly deadline: {
    readonly date: string;
    readonly kind: DeadlineKind;
    readonly legalBasisPl: string;
  };
  readonly channelPl: string;
  readonly summaryText: string | null;
  readonly notePl: string;
}

const CONTROL_BASIS_PL: Readonly<Record<CrbrControlKind, string>> = {
  "shares-over-25": "ponad 25% udziałów/akcji (art. 2 ust. 2 pkt 1 lit. a ustawy AML)",
  "votes-over-25": "ponad 25% ogólnej liczby głosów (art. 2 ust. 2 pkt 1 lit. a ustawy AML)",
  "control-other": "kontrola sprawowana innymi środkami (art. 2 ust. 2 pkt 1 lit. b ustawy AML)",
  "senior-official": "wyższe stanowisko kierownicze — nie udało się ustalić beneficjenta wg kryteriów własnościowych (art. 2 ust. 2 pkt 1 ustawy AML)",
};

export function determineBeneficialOwners(
  owners: readonly CrbrOwnerInput[],
): CrbrFiling["determination"] {
  return owners.map((owner) => {
    const kinds = owner.controlKinds.filter((k) => k !== "senior-official");
    const byShares = owner.shareBps > 2500 || owner.votesBps > 2500;
    const isBeneficialOwner = byShares || kinds.length > 0;
    const basis = isBeneficialOwner
      ? [
          ...(owner.shareBps > 2500 ? [CONTROL_BASIS_PL["shares-over-25"]] : []),
          ...(owner.votesBps > 2500 ? [CONTROL_BASIS_PL["votes-over-25"]] : []),
          ...kinds.map((k) => CONTROL_BASIS_PL[k]),
        ].join("; ")
      : "udział nie przekracza 25% i brak innych środków kontroli — osoba nie jest beneficjentem rzeczywistym";
    return { owner, isBeneficialOwner, basisPl: basis };
  });
}

export function prepareCrbrFiling(input: CrbrInput): CrbrFiling {
  const issues: ValidationIssue[] = [];
  requireText(issues, "entity.name", input.entity.name, "nazwa podmiotu");
  if (!/^\d{10}$/.test(input.entity.krs)) {
    issues.push(issue("entity.krs", "invalid_format", "Numer KRS musi mieć 10 cyfr."));
  }
  checkNip(issues, "entity.nip", input.entity.nip, "NIP podmiotu");
  checkDate(issues, "triggerDate", input.triggerDate, input.kind === "initial" ? "data wpisu do KRS" : "data zmiany");
  if (input.owners.length === 0) {
    issues.push(issue("owners", "required", "Zgłoszenie CRBR musi wskazywać co najmniej jednego beneficjenta rzeczywistego."));
  }
  input.owners.forEach((owner, i) => {
    requireText(issues, `owners[${i}].firstName`, owner.firstName, "imię beneficjenta");
    requireText(issues, `owners[${i}].lastName`, owner.lastName, "nazwisko beneficjenta");
    requireText(issues, `owners[${i}].citizenship`, owner.citizenship, "obywatelstwo beneficjenta");
    requireText(issues, `owners[${i}].countryOfResidence`, owner.countryOfResidence, "państwo zamieszkania beneficjenta");
    if (owner.pesel == null && owner.birthDate == null) {
      issues.push(issue(`owners[${i}]`, "required", "Beneficjent musi mieć PESEL albo datę urodzenia (gdy PESEL nie nadano)."));
    }
    if (owner.shareBps < 0 || owner.shareBps > 10000 || owner.votesBps < 0 || owner.votesBps > 10000) {
      issues.push(issue(`owners[${i}].shareBps`, "out_of_range", "Udziały/głosy muszą być z zakresu 0–100%."));
    }
  });
  const determination = determineBeneficialOwners(input.owners);
  const hasSeniorFallback = input.owners.some((o) => o.controlKinds.includes("senior-official"));
  if (
    determination.length > 0 &&
    !determination.some((d) => d.isBeneficialOwner) &&
    !hasSeniorFallback
  ) {
    issues.push(
      issue(
        "owners",
        "inconsistent",
        "Żadna osoba nie spełnia kryterium beneficjenta (>25% udziałów/głosów albo inna kontrola). Wskaż osobę zajmującą wyższe stanowisko kierownicze jako beneficjenta (art. 2 ust. 2 pkt 1 ustawy AML).",
      ),
    );
  }
  const validation = validationResult(issues);
  const deadlineDate = addDays(input.triggerDate, CRBR_DEADLINE_DAYS);
  const summary = validation.ok
    ? [
        `CRBR — ${input.kind === "initial" ? "zgłoszenie beneficjenta rzeczywistego" : "aktualizacja zgłoszenia beneficjenta rzeczywistego"}`,
        `Podmiot: ${input.entity.name} (${input.entity.legalFormPl}), siedziba: ${input.entity.seatAddressLine}`,
        `KRS: ${input.entity.krs}, NIP: ${input.entity.nip}`,
        `Beneficjenci rzeczywiści:`,
        ...determination
          .filter((d) => d.isBeneficialOwner || d.owner.controlKinds.includes("senior-official"))
          .map(
            (d) =>
              `- ${d.owner.firstName} ${d.owner.lastName}, obywatelstwo: ${d.owner.citizenship}, państwo zamieszkania: ${d.owner.countryOfResidence}, ${d.owner.pesel ? `PESEL: ${d.owner.pesel}` : `data urodzenia: ${d.owner.birthDate}`}; uprawnienia: ${d.owner.rightsDescriptionPl} [${d.basisPl}]`,
          ),
        `Termin zgłoszenia: ${deadlineDate} (14 dni od ${input.kind === "initial" ? "wpisu do KRS" : "zmiany"}, art. 60 ustawy AML).`,
        `Zgłaszający: ${input.filedByName}.`,
      ].join("\n")
    : null;
  return {
    validation,
    source: CRBR_SOURCE,
    determination,
    deadline: {
      date: deadlineDate,
      kind: "statutory",
      legalBasisPl:
        "art. 60 ustawy AML — 14 dni od wpisu do KRS (zgłoszenie) albo od dnia zmiany (aktualizacja); brak zgłoszenia grozi karą do 1 000 000 zł (art. 153)",
    },
    channelPl:
      "Portal CRBR (crbr.podatki.gov.pl) — zgłoszenie podpisuje osoba uprawniona do reprezentacji podpisem kwalifikowanym albo profilem zaufanym. Rejestr nie ma API składania.",
    summaryText: summary,
    notePl:
      "Dane CRBR są jawne i bezpłatne. Zmiana beneficjenta lub jego danych wymaga aktualizacji w tym samym 14-dniowym terminie.",
  };
}
