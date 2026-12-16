/**
 * SALDO FILINGS — PCC-3 and SD-Z2/SD-3 (transaction taxes).
 *
 * Audit positions 21 (P1) and 22 (P2): two whole taxes were absent —
 * PCC on everyday events (used-car purchase, family loan, company
 * deed) and inheritance/donation tax. This module implements both
 * deterministically: activity catalogue with rates, market-value
 * base, statutory exemptions, the SD tax-group scale with free
 * amounts and the art. 4a closest-family exemption, plus the
 * e-Deklaracje-style XML for PCC-3, SD-Z2 and SD-3.
 *
 * Legal sources:
 * - PCC: ustawa z 9.09.2000 r. o podatku od czynności cywilnoprawnych
 *   — rates art. 7, base = market value art. 6, declaration and
 *   payment within 14 days art. 10 ust. 1, exemptions art. 9
 *   (pkt 6: movables with base ≤ 1 000 zł; pkt 10 lit. b: family
 *   loans up to 36 120 zł per person over 5 years).
 * - SD: ustawa z 28.07.1983 r. o podatku od spadków i darowizn —
 *   groups art. 14, free amounts art. 9 ust. 1 (from 1.07.2023:
 *   36 120 / 27 090 / 5 733 zł), scale art. 15 ust. 1, closest-family
 *   exemption art. 4a conditional on SD-Z2 within 6 months,
 *   SD-3 within 1 month (art. 17a).
 *
 * Amounts are grosze; the SD scale fixed amounts are the published
 * table values (in grosze below). Final tax is rounded to full złoty
 * per art. 63 § 1 Ordynacji. Validation is structural — the
 * e-Deklaracje gateway remains the XSD authority.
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
  type FormSchema,
  type GeneratedFiling,
  type LegalSource,
  type ValidationIssue,
  type ValidationResult,
} from "./common.ts";
import { roundToFullZloty, applyRateBps } from "../tax/calculations.ts";
import { addDays } from "../tax/calendar.ts";
import { addMonthsDate } from "./dates.ts";

export const PCC_SOURCE: LegalSource = {
  legalBasisPl:
    "ustawa z 9.09.2000 r. o podatku od czynności cywilnoprawnych (art. 6, 7, 9, 10)",
  sourceUrl: FILING_SOURCES.pcc,
  verifiedAt: FILINGS_VERIFIED_AT,
};

export const SD_SOURCE: LegalSource = {
  legalBasisPl:
    "ustawa z 28.07.1983 r. o podatku od spadków i darowizn (art. 4a, 9, 14, 15, 17a)",
  sourceUrl: FILING_SOURCES.spadkiDarowizny,
  verifiedAt: FILINGS_VERIFIED_AT,
};

/* ---------------------------------- PCC ---------------------------------- */

export interface PccActivity {
  readonly id: string;
  readonly labelPl: string;
  /** Rate in basis points; null when a fixed fee applies. */
  readonly rateBps: number | null;
  /** Fixed fee in grosze (hipoteka na wierzytelność o wysokości nieustalonej). */
  readonly fixedFeeMinor: number | null;
  /** Who pays: buyer/borrower/etc. — plain-language role. */
  readonly taxpayerPl: string;
  readonly legalBasisPl: string;
}

export const PCC_ACTIVITIES: readonly PccActivity[] = [
  { id: "sprzedaz-nieruchomosci", labelPl: "Sprzedaż nieruchomości / użytkowania wieczystego", rateBps: 200, fixedFeeMinor: null, taxpayerPl: "kupujący", legalBasisPl: "art. 7 ust. 1 pkt 1 lit. a ustawy o PCC" },
  { id: "sprzedaz-ruchomosci", labelPl: "Sprzedaż rzeczy ruchomych (np. samochód)", rateBps: 200, fixedFeeMinor: null, taxpayerPl: "kupujący", legalBasisPl: "art. 7 ust. 1 pkt 1 lit. a ustawy o PCC" },
  { id: "sprzedaz-praw", labelPl: "Sprzedaż innych praw majątkowych", rateBps: 100, fixedFeeMinor: null, taxpayerPl: "kupujący", legalBasisPl: "art. 7 ust. 1 pkt 1 lit. b ustawy o PCC" },
  { id: "pozyczka", labelPl: "Umowa pożyczki / depozytu nieprawidłowego", rateBps: 50, fixedFeeMinor: null, taxpayerPl: "pożyczkobiorca", legalBasisPl: "art. 7 ust. 1 pkt 4 ustawy o PCC" },
  { id: "hipoteka-ustalona", labelPl: "Ustanowienie hipoteki na zabezpieczenie wierzytelności istniejącej", rateBps: 10, fixedFeeMinor: null, taxpayerPl: "składający oświadczenie o ustanowieniu hipoteki", legalBasisPl: "art. 7 ust. 1 pkt 6 lit. a ustawy o PCC" },
  { id: "hipoteka-nieustalona", labelPl: "Ustanowienie hipoteki na zabezpieczenie wierzytelności o wysokości nieustalonej", rateBps: null, fixedFeeMinor: 1900, taxpayerPl: "składający oświadczenie o ustanowieniu hipoteki", legalBasisPl: "art. 7 ust. 1 pkt 6 lit. b ustawy o PCC" },
  { id: "umowa-spolki", labelPl: "Umowa spółki / zmiana umowy spółki (podwyższenie kapitału)", rateBps: 50, fixedFeeMinor: null, taxpayerPl: "spółka", legalBasisPl: "art. 7 ust. 1 pkt 9 ustawy o PCC" },
  { id: "zamiana", labelPl: "Umowa zamiany", rateBps: 200, fixedFeeMinor: null, taxpayerPl: "strony czynności (solidarnie)", legalBasisPl: "art. 7 ust. 1 pkt 3 ustawy o PCC" },
];

/** Art. 9 pkt 10 lit. b: family-loan exemption cap per lender over 5 years. */
export const PCC_FAMILY_LOAN_LIMIT_MINOR = 3_612_000;
/** Art. 9 pkt 6: movables sale exempt when the base does not exceed 1 000 zł. */
export const PCC_MOVABLES_EXEMPTION_LIMIT_MINOR = 100_000;

export interface PccInput {
  readonly activityId: string;
  /** Wartość rynkowa przedmiotu czynności, grosze (art. 6). */
  readonly marketValueMinor: number;
  readonly activityDate: string; // YYYY-MM-DD
  readonly taxpayerNip: string | null;
  readonly taxpayerPesel: string | null;
  readonly taxpayerName: string;
  readonly taxOfficeCode: string;
  readonly purpose: 1 | 2;
  /** Pożyczka od osoby z najbliższej rodziny (art. 9 pkt 10 lit. b). */
  readonly familyLoan: boolean;
  /** Suma pożyczek od tej samej osoby z 5 lat poprzedzających, grosze. */
  readonly familyLoansPriorMinor: number;
}

export interface PccComputation {
  readonly activity: PccActivity;
  readonly baseMinor: number;
  readonly taxMinor: number;
  readonly exempt: boolean;
  readonly exemptionBasisPl: string | null;
  readonly deadlineDate: string;
}

export function pccActivity(id: string): PccActivity | null {
  return PCC_ACTIVITIES.find((a) => a.id === id) ?? null;
}

export function computePcc(input: PccInput): PccComputation | null {
  const activity = pccActivity(input.activityId);
  if (!activity) return null;
  let exempt = false;
  let exemptionBasisPl: string | null = null;
  if (
    input.activityId === "sprzedaz-ruchomosci" &&
    input.marketValueMinor <= PCC_MOVABLES_EXEMPTION_LIMIT_MINOR
  ) {
    exempt = true;
    exemptionBasisPl =
      "art. 9 pkt 6 ustawy o PCC — sprzedaż rzeczy ruchomych o podstawie nieprzekraczającej 1 000 zł";
  }
  // Pożyczka rodzinna: zwolnienie obejmuje pożyczki do łącznej kwoty
  // 36 120 zł od jednej osoby w ciągu 5 lat; opodatkowana jest tylko
  // nadwyżka ponad niewykorzystaną część limitu.
  let taxableBaseMinor = input.marketValueMinor;
  if (input.activityId === "pozyczka" && input.familyLoan) {
    const remainingLimit = Math.max(
      0,
      PCC_FAMILY_LOAN_LIMIT_MINOR - input.familyLoansPriorMinor,
    );
    taxableBaseMinor = Math.max(0, input.marketValueMinor - remainingLimit);
    if (taxableBaseMinor === 0) {
      exempt = true;
      exemptionBasisPl =
        "art. 9 pkt 10 lit. b ustawy o PCC — pożyczka od najbliższej rodziny do 36 120 zł od jednej osoby w ciągu 5 lat";
    } else if (remainingLimit > 0) {
      exemptionBasisPl =
        "art. 9 pkt 10 lit. b ustawy o PCC — zwolnienie do limitu 36 120 zł; podatek wyłącznie od nadwyżki";
    }
  }
  let tax = 0;
  if (!exempt) {
    tax =
      activity.fixedFeeMinor != null
        ? activity.fixedFeeMinor
        : roundToFullZloty(applyRateBps(taxableBaseMinor, activity.rateBps ?? 0));
  }
  return {
    activity,
    baseMinor: taxableBaseMinor,
    taxMinor: tax,
    exempt,
    exemptionBasisPl,
    deadlineDate: addDays(input.activityDate, 14),
  };
}

export function validatePcc(input: PccInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!pccActivity(input.activityId)) {
    issues.push(issue("activityId", "invalid_format", "Nieznany rodzaj czynności cywilnoprawnej."));
  }
  checkDate(issues, "activityDate", input.activityDate, "data czynności");
  if (input.marketValueMinor <= 0) {
    issues.push(issue("marketValueMinor", "out_of_range", "Wartość rynkowa czynności musi być dodatnia."));
  }
  if (input.taxpayerNip == null && input.taxpayerPesel == null) {
    issues.push(issue("taxpayer", "required", "Podaj NIP albo PESEL podatnika PCC."));
  }
  if (input.taxpayerNip != null) checkNip(issues, "taxpayerNip", input.taxpayerNip, "NIP podatnika");
  if (input.taxpayerPesel != null) checkPesel(issues, "taxpayerPesel", input.taxpayerPesel, "PESEL podatnika");
  return validationResult(issues);
}

const PCC3_SCHEMA: FormSchema = {
  form: "PCC-3",
  variant: 6,
  structureVersion: "2-0E",
  validFrom: "2023-01-01",
  validTo: null,
  source: PCC_SOURCE,
};

export function generatePcc3(input: PccInput): GeneratedFiling {
  const validation = validatePcc(input);
  const computation = computePcc(input);
  let xml: string | null = null;
  if (validation.ok && computation) {
    let x = `<Deklaracja>\n  <Naglowek>\n`;
    x += `    <KodFormularza kodSystemowy="PCC-3 (6)" kodPodatku="PCC" rodzajZobowiazania="Z" wersjaSchemy="2-0E">PCC-3</KodFormularza>\n`;
    x += el("WariantFormularza", 6, 2);
    x += el("CelZlozenia", input.purpose, 2);
    x += el("KodUrzedu", input.taxOfficeCode, 2);
    x += `  </Naglowek>\n  <Podmiot1 rola="Podatnik">\n`;
    x += el("NIP", input.taxpayerNip, 2);
    x += el("PESEL", input.taxpayerPesel, 2);
    x += el("PelnaNazwaNazwisko", input.taxpayerName, 2);
    x += `  </Podmiot1>\n  <PozycjeSzczegolowe>\n`;
    x += el("P_DataCzynnosci", input.activityDate, 2);
    x += el("P_RodzajCzynnosci", computation.activity.id, 2);
    x += el("P_Podstawa", fullZlotyText(roundToFullZloty(computation.baseMinor)), 2);
    x += el("P_Podatek", fullZlotyText(computation.taxMinor), 2);
    x += el("P_Zwolnienie", computation.exempt ? 1 : 2, 2);
    x += `  </PozycjeSzczegolowe>\n</Deklaracja>\n`;
    xml = xmlDocument(x);
  }
  return {
    form: "PCC-3",
    schema: PCC3_SCHEMA,
    validation,
    xml,
    channelPl:
      "e-Deklaracje / Twój e-PIT (PCC-3) z zapłatą na mikrorachunek podatkowy; SALDO nie wysyła samo.",
    deadline: computation
      ? { date: computation.deadlineDate, kind: "statutory", legalBasisPl: "art. 10 ust. 1 ustawy o PCC — 14 dni od powstania obowiązku podatkowego" }
      : null,
    notePl: computation?.exempt
      ? `Czynność zwolniona z PCC: ${computation.exemptionBasisPl}. Deklaracji PCC-3 przy zwolnieniu co do zasady się nie składa (wyjątek: notariusz).`
      : "Podatek PCC płatny bez wezwania w terminie 14 dni wraz z deklaracją PCC-3. Podstawa = wartość rynkowa (art. 6); urząd może ją zweryfikować.",
  };
}

/* ----------------------------------- SD ----------------------------------- */

export type SdGroup = 1 | 2 | 3;

export const SD_GROUP_LABELS_PL: Readonly<Record<SdGroup, string>> = {
  1: "Grupa I — małżonek, zstępni, wstępni, pasierb, zięć, synowa, rodzeństwo, ojczym, macocha, teściowie",
  2: "Grupa II — zstępni rodzeństwa, rodzeństwo rodziców, zstępni i małżonkowie pasierbów, małżonkowie rodzeństwa, rodzeństwo małżonków, małżonkowie innych zstępnych",
  3: "Grupa III — pozostali nabywcy",
};

/** Art. 9 ust. 1 ustawy o SD, kwoty od 1.07.2023, w groszach. */
export const SD_FREE_AMOUNT_MINOR: Readonly<Record<SdGroup, number>> = {
  1: 3_612_000,
  2: 2_709_000,
  3: 573_300,
};

interface SdScaleStep {
  readonly upToMinor: number | null; // null = above the last threshold
  readonly fixedMinor: number; // stała kwota z tabeli, grosze
  readonly rateBps: number; // stawka od nadwyżki ponad poprzedni próg
  readonly overMinor: number; // próg, od którego liczona jest nadwyżka
}

const T1 = 1_183_300; // 11 833 zł
const T2 = 2_366_500; // 23 665 zł

/** Art. 15 ust. 1 ustawy o SD — tabela skal (kwoty stałe z obwieszczenia MF). */
export const SD_SCALE: Readonly<Record<SdGroup, readonly SdScaleStep[]>> = {
  1: [
    { upToMinor: T1, fixedMinor: 0, rateBps: 300, overMinor: 0 },
    { upToMinor: T2, fixedMinor: 35_500, rateBps: 500, overMinor: T1 },
    { upToMinor: null, fixedMinor: 94_660, rateBps: 700, overMinor: T2 },
  ],
  2: [
    { upToMinor: T1, fixedMinor: 0, rateBps: 700, overMinor: 0 },
    { upToMinor: T2, fixedMinor: 82_840, rateBps: 900, overMinor: T1 },
    { upToMinor: null, fixedMinor: 189_330, rateBps: 1200, overMinor: T2 },
  ],
  3: [
    { upToMinor: T1, fixedMinor: 0, rateBps: 1200, overMinor: 0 },
    { upToMinor: T2, fixedMinor: 142_000, rateBps: 1600, overMinor: T1 },
    { upToMinor: null, fixedMinor: 331_320, rateBps: 2000, overMinor: T2 },
  ],
};

export function sdTaxForExcess(group: SdGroup, excessMinor: number): number {
  if (excessMinor <= 0) return 0;
  for (const step of SD_SCALE[group]) {
    if (step.upToMinor == null || excessMinor <= step.upToMinor) {
      const tax =
        step.fixedMinor + applyRateBps(Math.max(0, excessMinor - step.overMinor), step.rateBps);
      return roundToFullZloty(tax);
    }
  }
  return 0;
}

export interface SdInput {
  readonly group: SdGroup;
  /** Wartość nabytych rzeczy/praw od jednego zbywcy (czysta wartość, po długach i ciężarach), grosze. */
  readonly valueMinor: number;
  /** Wartość nabyć od tej samej osoby w ciągu 5 lat poprzedzających, grosze (art. 9 ust. 2). */
  readonly priorFromSamePersonMinor: number;
  /** Podatek zapłacony od nabyć wcześniejszych od tej samej osoby, grosze. */
  readonly priorTaxPaidMinor: number;
  readonly acquisitionDate: string; // powstanie obowiązku podatkowego
  readonly acquirerName: string;
  readonly acquirerPesel: string | null;
  readonly acquirerNip: string | null;
  readonly taxOfficeCode: string;
  /** Nabywca z kręgu art. 4a (małżonek, zstępni, wstępni, pasierb, rodzeństwo, ojczym, macocha). */
  readonly closestFamily: boolean;
  /** Środki pieniężne udokumentowane przelewem na rachunek (warunek art. 4a dla darowizn pieniężnych). */
  readonly moneyDocumentedByTransfer: boolean;
  readonly isMoneyGift: boolean;
}

export interface SdComputation {
  readonly group: SdGroup;
  readonly freeAmountMinor: number;
  readonly combinedValueMinor: number;
  readonly excessMinor: number;
  readonly taxMinor: number;
  readonly art4aExempt: boolean;
  readonly art4aNotePl: string;
  readonly sdZ2Deadline: string;
  readonly sd3Deadline: string;
}

export function computeSd(input: SdInput): SdComputation {
  const free = SD_FREE_AMOUNT_MINOR[input.group];
  const combined = input.valueMinor + input.priorFromSamePersonMinor;
  const excess = Math.max(0, combined - free);
  const grossTax = sdTaxForExcess(input.group, excess);
  const tax = Math.max(0, grossTax - input.priorTaxPaidMinor);
  const art4aPossible = input.closestFamily && (!input.isMoneyGift || input.moneyDocumentedByTransfer);
  return {
    group: input.group,
    freeAmountMinor: free,
    combinedValueMinor: combined,
    excessMinor: excess,
    taxMinor: art4aPossible ? 0 : tax,
    art4aExempt: art4aPossible,
    art4aNotePl: art4aPossible
      ? "Zwolnienie z art. 4a ustawy o SD pod warunkiem zgłoszenia SD-Z2 w ciągu 6 miesięcy od powstania obowiązku (dla spadku: od uprawomocnienia się postanowienia sądu)."
      : input.closestFamily && input.isMoneyGift && !input.moneyDocumentedByTransfer
        ? "Brak zwolnienia z art. 4a: darowizna pieniężna od najbliższej rodziny wymaga udokumentowania przelewem na rachunek nabywcy."
        : "Zwolnienie z art. 4a nie dotyczy tego nabywcy (spoza kręgu najbliższej rodziny).",
    sdZ2Deadline: addMonthsDate(input.acquisitionDate, 6),
    sd3Deadline: addMonthsDate(input.acquisitionDate, 1),
  };
}

export function validateSd(input: SdInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  checkDate(issues, "acquisitionDate", input.acquisitionDate, "data nabycia");
  if (input.valueMinor <= 0) {
    issues.push(issue("valueMinor", "out_of_range", "Wartość nabycia musi być dodatnia."));
  }
  if (input.acquirerPesel == null && input.acquirerNip == null) {
    issues.push(issue("acquirer", "required", "Podaj PESEL albo NIP nabywcy."));
  }
  if (input.acquirerPesel != null) checkPesel(issues, "acquirerPesel", input.acquirerPesel, "PESEL nabywcy");
  if (input.acquirerNip != null) checkNip(issues, "acquirerNip", input.acquirerNip, "NIP nabywcy");
  return validationResult(issues);
}

function sdXml(
  form: "SD-Z2" | "SD-3",
  variant: number,
  input: SdInput,
  computation: SdComputation,
): string {
  let x = `<Deklaracja>\n  <Naglowek>\n`;
  x += `    <KodFormularza kodSystemowy="${form} (${variant})" kodPodatku="SD" rodzajZobowiazania="Z" wersjaSchemy="2-0E">${form}</KodFormularza>\n`;
  x += el("WariantFormularza", variant, 2);
  x += el("CelZlozenia", 1, 2);
  x += el("KodUrzedu", input.taxOfficeCode, 2);
  x += `  </Naglowek>\n  <Podmiot1 rola="Nabywca">\n`;
  x += el("NIP", input.acquirerNip, 2);
  x += el("PESEL", input.acquirerPesel, 2);
  x += el("PelnaNazwaNazwisko", input.acquirerName, 2);
  x += `  </Podmiot1>\n  <PozycjeSzczegolowe>\n`;
  x += el("P_DataNabycia", input.acquisitionDate, 2);
  x += el("P_GrupaPodatkowa", input.group, 2);
  x += el("P_WartoscNabycia", fullZlotyText(roundToFullZloty(input.valueMinor)), 2);
  x += el("P_KwotaWolna", fullZlotyText(computation.freeAmountMinor), 2);
  x += el("P_Podstawa", fullZlotyText(roundToFullZloty(computation.excessMinor)), 2);
  x += el("P_Podatek", fullZlotyText(computation.taxMinor), 2);
  x += el("P_ZwolnienieArt4a", computation.art4aExempt ? 1 : 2, 2);
  x += `  </PozycjeSzczegolowe>\n</Deklaracja>\n`;
  return xmlDocument(x);
}

const SDZ2_SCHEMA: FormSchema = {
  form: "SD-Z2",
  variant: 6,
  structureVersion: "2-0E",
  validFrom: "2023-01-01",
  validTo: null,
  source: SD_SOURCE,
};

const SD3_SCHEMA: FormSchema = {
  form: "SD-3",
  variant: 6,
  structureVersion: "2-0E",
  validFrom: "2023-01-01",
  validTo: null,
  source: SD_SOURCE,
};

export function generateSdZ2(input: SdInput): GeneratedFiling {
  const validation = validateSd(input);
  const computation = computeSd(input);
  return {
    form: "SD-Z2",
    schema: SDZ2_SCHEMA,
    validation,
    xml: validation.ok ? sdXml("SD-Z2", 6, input, computation) : null,
    channelPl:
      "e-Deklaracje / Twój e-PIT albo papierowo do naczelnika US właściwego dla nabywcy; SALDO nie wysyła samo.",
    deadline: {
      date: computation.sdZ2Deadline,
      kind: "statutory",
      legalBasisPl: "art. 4a ust. 1 pkt 1 ustawy o SD — zgłoszenie w ciągu 6 miesięcy od powstania obowiązku podatkowego",
    },
    notePl: computation.art4aNotePl,
  };
}

export function generateSd3(input: SdInput): GeneratedFiling {
  const validation = validateSd(input);
  const computation = computeSd(input);
  return {
    form: "SD-3",
    schema: SD3_SCHEMA,
    validation,
    xml: validation.ok ? sdXml("SD-3", 6, input, computation) : null,
    channelPl:
      "e-Deklaracje / Twój e-PIT albo papierowo do naczelnika US; podatek płatny w 14 dni od doręczenia decyzji ustalającej (dla darowizn — wg zasad z deklaracji).",
    deadline: {
      date: computation.sd3Deadline,
      kind: "statutory",
      legalBasisPl: "art. 17a ustawy o SD — zeznanie w ciągu miesiąca od powstania obowiązku podatkowego",
    },
    notePl:
      "Kwota wolna liczona łącznie dla nabyć od tej samej osoby z 5 lat (art. 9 ust. 2); podatek od nadwyżki wg skali art. 15, pomniejszony o podatek od nabyć wcześniejszych.",
  };
}
