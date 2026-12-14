/**
 * SALDO LEGAL — compliance calendar and legal-change registry (Etap III).
 *
 * Informational only: LEGAL is NOT legal advice. Every obligation
 * carries its legal basis and, where verified, an official source link;
 * messages recommend consulting a professional. Deadlines are computed
 * deterministically from the fiscal-year end (parameterized) and shifted
 * to the next working day when they fall on a Saturday or a Polish
 * public holiday (same calendar as the Tax Engine). Tax deadlines owned
 * by the Tax Engine (JPK_V7, ZUS amounts) are referenced, not duplicated.
 */
import type { FindingDraft } from "./agents.ts";
import type { OrganizationKind, TaxRegime } from "./organizations.ts";
import {
  addDays,
  adjustDueDate,
  diffDays,
  isValidDate,
} from "./tax/calendar.ts";

export const LEGAL_DISCLAIMER =
  "SALDO LEGAL ma charakter informacyjny i nie jest poradą prawną ani podatkową. Terminy i obowiązki zweryfikuj z księgowym lub prawnikiem przed działaniem.";

export type LegalObligationKind =
  | "financial-statement-prepare"
  | "financial-statement-approve"
  | "financial-statement-file-krs"
  | "financial-statement-file-kas"
  | "cit-8"
  | "pit-annual"
  | "opp-report-publish"
  | "crbr-update"
  | "krs-changes"
  | "jpk-v7-reference"
  | "zus-reference"
  | "ksef-obligation"
  | "gdpr-basics"
  | "payroll-payer";

export type LegalObligationStatus =
  | "overdue"
  | "due-soon"
  | "upcoming"
  | "standing"
  | "active";

export interface LegalObligation {
  readonly kind: LegalObligationKind;
  readonly title: string;
  readonly legalBasis: string;
  readonly appliesTo: string;
  /** Fiscal year the obligation closes, when applicable. */
  readonly fiscalYearLabel: string | null;
  readonly statutoryDate: string | null;
  readonly dueDate: string | null;
  readonly status: LegalObligationStatus;
  readonly note: string;
  readonly sourceUrl: string | null;
}

export interface LegalProfile {
  /** Month (1-12) in which the fiscal year ends; 12 = calendar year. */
  readonly fiscalYearEndMonth: number;
  /** NGO with public-benefit status (OPP) — extra reporting duties. */
  readonly oppStatus: boolean;
}

export const DEFAULT_LEGAL_PROFILE: LegalProfile = {
  fiscalYearEndMonth: 12,
  oppStatus: false,
};

function monthEnd(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** Add calendar months, clamping the day to the target month's end. */
export function addMonthsClamped(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const total = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(total / 12);
  const targetMonth = (total % 12) + 1;
  const lastDay = Number(monthEnd(targetYear, targetMonth).slice(8, 10));
  const targetDay = Math.min(day, lastDay);
  return `${targetYear}-${String(targetMonth).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`;
}

function statusFor(dueDate: string, asOf: string): LegalObligationStatus {
  const days = diffDays(asOf, dueDate);
  if (days < 0) return "overdue";
  if (days <= 30) return "due-soon";
  return "upcoming";
}

function dated(
  input: Omit<LegalObligation, "dueDate" | "status"> & {
    statutoryDate: string;
  },
  asOf: string,
): LegalObligation {
  const dueDate = adjustDueDate(input.statutoryDate);
  return { ...input, dueDate, status: statusFor(dueDate, asOf) };
}

/**
 * Compliance calendar for the organization kind. Dated obligations are
 * generated for the fiscal years whose deadlines are recent or upcoming
 * (due within the last 45 days or the next 400), so the calendar shows
 * what needs action instead of ancient history. Standing duties (CRBR,
 * KRS changes, GDPR) have no fixed date — their statutory window runs
 * from an event SALDO cannot see, and that limitation is stated.
 */
export function legalObligations(input: {
  kind: OrganizationKind;
  taxRegime: TaxRegime;
  asOf: string;
  profile?: LegalProfile;
}): LegalObligation[] {
  if (input.kind === "personal") {
    // Private person: annual PIT is the standing statutory deadline;
    // case-specific deadlines live in the cases system with typed kinds.
    const year = Number(input.asOf.slice(0, 4));
    return [year - 1, year].map((taxYear) =>
      dated(
        {
          kind: "pit-annual",
          title: "Zeznanie roczne PIT",
          legalBasis: "art. 45 ust. 1 ustawy o PIT (do 30 kwietnia roku następnego)",
          appliesTo: "osoba prywatna (podatnik PIT)",
          fiscalYearLabel: `${taxYear}`,
          statutoryDate: `${taxYear + 1}-04-30`,
          note: "Formularz zależy od źródeł przychodu (np. PIT-37, PIT-36, PIT-38, PIT-39). SALDO pomaga ustalić właściwy formularz i ulgi; wysyłka oficjalnym kanałem po zatwierdzeniu.",
          sourceUrl: "https://www.podatki.gov.pl/pit/",
        },
        input.asOf,
      ),
    );
  }
  const profile = input.profile ?? DEFAULT_LEGAL_PROFILE;
  const endMonth = Math.min(12, Math.max(1, profile.fiscalYearEndMonth));
  const asOfYear = Number(input.asOf.slice(0, 4));
  const obligations: LegalObligation[] = [];
  const fullAccounting = input.taxRegime === "full-accounting";

  // Fiscal years ending in asOfYear-1 .. asOfYear+1 cover every deadline
  // that can be recent or upcoming relative to asOf.
  for (const endYear of [asOfYear - 1, asOfYear, asOfYear + 1]) {
    const yearEnd = monthEnd(endYear, endMonth);
    const label =
      endMonth === 12 ? `${endYear}` : `rok obrotowy do ${yearEnd}`;
    const cycle: LegalObligation[] = [];

    if (fullAccounting) {
      cycle.push(
        dated(
          {
            kind: "financial-statement-prepare",
            title: "Sporządzenie rocznego sprawozdania finansowego",
            legalBasis: "art. 52 ust. 1 ustawy o rachunkowości (3 miesiące od dnia bilansowego)",
            appliesTo: "jednostki prowadzące księgi rachunkowe",
            fiscalYearLabel: label,
            statutoryDate: addMonthsClamped(yearEnd, 3),
            note: "Kierownik jednostki zapewnia sporządzenie i przedstawienie sprawozdania właściwym organom.",
            sourceUrl: null,
          },
          input.asOf,
        ),
        dated(
          {
            kind: "financial-statement-approve",
            title: "Zatwierdzenie rocznego sprawozdania finansowego",
            legalBasis: "art. 53 ust. 1 ustawy o rachunkowości (6 miesięcy od dnia bilansowego)",
            appliesTo: "jednostki prowadzące księgi rachunkowe",
            fiscalYearLabel: label,
            statutoryDate: addMonthsClamped(yearEnd, 6),
            note: "Zatwierdza organ zatwierdzający (np. zgromadzenie wspólników, walne zebranie).",
            sourceUrl: null,
          },
          input.asOf,
        ),
      );
      if (input.kind === "company" || input.kind === "ngo") {
        cycle.push(
          dated(
            {
              kind: "financial-statement-file-krs",
              title: "Złożenie sprawozdania finansowego do KRS (RDF)",
              legalBasis: "art. 69 ust. 1 ustawy o rachunkowości (15 dni od zatwierdzenia)",
              appliesTo: "podmioty wpisane do KRS",
              fiscalYearLabel: label,
              statutoryDate: addDays(addMonthsClamped(yearEnd, 6), 15),
              note: "Termin liczony od faktycznego zatwierdzenia; pokazana data to najpóźniejszy termin przy zatwierdzeniu w ostatnim dniu ustawowym. Brak zatwierdzenia w terminie nie zwalnia ze złożenia (art. 69 ust. 2).",
              sourceUrl: null,
            },
            input.asOf,
          ),
        );
      }
      if (input.kind === "jdg") {
        cycle.push(
          dated(
            {
              kind: "financial-statement-file-kas",
              title: "Przekazanie sprawozdania finansowego Szefowi KAS",
              legalBasis: "art. 45 ust. 5 ustawy o PIT (przed terminem zeznania rocznego)",
              appliesTo: "JDG prowadząca księgi rachunkowe",
              fiscalYearLabel: label,
              statutoryDate: `${endYear + 1}-04-30`,
              note: "Dotyczy JDG, która dobrowolnie prowadzi księgi rachunkowe zamiast KPiR/ryczałtu.",
              sourceUrl: null,
            },
            input.asOf,
          ),
        );
      }
    }

    if (input.kind === "company" || input.kind === "ngo") {
      cycle.push(
        dated(
          {
            kind: "cit-8",
            title: "Zeznanie CIT-8 i zapłata podatku rocznego",
            legalBasis: "art. 27 ust. 1 ustawy o CIT (koniec 3. miesiąca po roku podatkowym)",
            appliesTo: "podatnicy CIT (spółki, fundacje, stowarzyszenia)",
            fiscalYearLabel: label,
            statutoryDate: monthEnd(
              Number(addMonthsClamped(yearEnd, 3).slice(0, 4)),
              Number(addMonthsClamped(yearEnd, 3).slice(5, 7)),
            ),
            note: "Składane wyłącznie elektronicznie; w tym samym terminie płaci się podatek lub różnicę względem zaliczek. Kwoty liczy Tax Engine jako szacunki.",
            sourceUrl:
              "https://podatki.gov.pl/en/information-for-entrepreneurs/corporate-income-tax",
          },
          input.asOf,
        ),
      );
    }

    if (input.kind === "jdg" && endMonth === 12) {
      cycle.push(
        dated(
          {
            kind: "pit-annual",
            title: "Zeznanie roczne PIT",
            legalBasis: "art. 45 ust. 1 ustawy o PIT (do 30 kwietnia roku następnego)",
            appliesTo: "JDG (podatnik PIT)",
            fiscalYearLabel: label,
            statutoryDate: `${endYear + 1}-04-30`,
            note: "Formularz zależy od formy opodatkowania (PIT-36 / PIT-36L / PIT-28).",
            sourceUrl: null,
          },
          input.asOf,
        ),
      );
    }

    if (input.kind === "ngo" && profile.oppStatus) {
      cycle.push(
        dated(
          {
            kind: "opp-report-publish",
            title: "Publikacja sprawozdań OPP (finansowego i merytorycznego) w BIP NIW",
            legalBasis:
              endMonth === 12
                ? "art. 23 ust. 6 ustawy o działalności pożytku publicznego i o wolontariacie (do 15 lipca)"
                : "art. 23 ust. 6b ustawy o działalności pożytku publicznego i o wolontariacie (do 30 listopada)",
            appliesTo: "organizacje pożytku publicznego (status OPP oznaczony w profilu prawnym)",
            fiscalYearLabel: label,
            statutoryDate:
              endMonth === 12 ? `${endYear + 1}-07-15` : `${endYear + 1}-11-30`,
            note: "Brak publikacji w terminie oznacza pominięcie w wykazie OPP uprawnionych do 1,5% podatku (art. 23 ust. 6a).",
            sourceUrl: null,
          },
          input.asOf,
        ),
      );
    }

    for (const obligation of cycle) {
      if (!obligation.dueDate) continue;
      const days = diffDays(input.asOf, obligation.dueDate);
      if (days >= -45 && days <= 400) obligations.push(obligation);
    }
  }

  // Monthly references owned by the Tax Engine (not duplicated amounts).
  const [asOfY, asOfM] = input.asOf.split("-").map(Number);
  const nextMonth = addMonthsClamped(`${asOfY}-${String(asOfM).padStart(2, "0")}-01`, 1);
  const jpkStatutory = `${nextMonth.slice(0, 7)}-25`;
  obligations.push(
    dated(
      {
        kind: "jpk-v7-reference",
        title: "JPK_V7 (ewidencja i deklaracja VAT) — odniesienie do Tax Engine",
        legalBasis: "art. 99 ust. 1 i art. 103 ust. 1 ustawy o VAT (25. dzień miesiąca po okresie)",
        appliesTo: "czynni podatnicy VAT",
        fiscalYearLabel: null,
        statutoryDate: jpkStatutory,
        note: "Termin i szacunkową kwotę prowadzi Tax Engine (ekran Podatki); LEGAL nie duplikuje obliczeń. Podatnicy zwolnieni z VAT co do zasady nie składają JPK_V7.",
        sourceUrl:
          "https://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat-z-deklaracja/jpk_vat-z-deklaracja",
      },
      input.asOf,
    ),
  );
  const zusDay = input.kind === "jdg" ? 20 : 15;
  obligations.push(
    dated(
      {
        kind: "zus-reference",
        title: "Składki i dokumenty rozliczeniowe ZUS — odniesienie do Tax Engine",
        legalBasis:
          input.kind === "jdg"
            ? "art. 47 ustawy o systemie ubezpieczeń społecznych (do 20. dnia następnego miesiąca)"
            : "art. 47 ustawy o systemie ubezpieczeń społecznych (płatnicy z osobowością prawną: do 15. dnia następnego miesiąca)",
        appliesTo:
          input.kind === "jdg"
            ? "JDG i pozostali płatnicy bez osobowości prawnej"
            : "spółki kapitałowe, fundacje i stowarzyszenia (osobowość prawna)",
        fiscalYearLabel: null,
        statutoryDate: `${nextMonth.slice(0, 7)}-${String(zusDay).padStart(2, "0")}`,
        note: "Kwoty składek liczy Tax Engine; LEGAL pokazuje tylko termin prawny. Termin przypadający w sobotę lub święto przesuwa się na następny dzień roboczy.",
        sourceUrl:
          "https://www.zus.pl/en/-/jak-sporzadzic-dokumenty-rozliczeniowe-deklaracje-rozliczeniowe-i-lub-imienne-raporty-miesieczne-",
      },
      input.asOf,
    ),
  );

  // KSeF obligation state by the official MF schedule.
  obligations.push({
    kind: "payroll-payer",
    title: "Płatnik wynagrodzeń: DRA, zaliczka PIT, PIT-4R i PIT-11",
    legalBasis:
      "art. 47 ustawy o systemie ubezpieczeń społecznych; art. 38, 39 i 42 ustawy o PIT",
    appliesTo: "Organizacje zatrudniające pracowników lub zleceniobiorców",
    fiscalYearLabel: null,
    statutoryDate: null,
    dueDate: null,
    status: "standing",
    note: "DRA i składki do 15. dnia (osoby prawne) albo 20. dnia (pozostali płatnicy) następnego miesiąca; zaliczka PIT płatnika do 20. dnia; PIT-4R i PIT-11 do urzędu skarbowego do końca stycznia, PIT-11 do pracownika do końca lutego. Konkretne terminy i kwoty z list płac pokazuje kalendarz podatkowy; SALDO nie wysyła deklaracji.",
    sourceUrl: "https://www.zus.pl/firmy/rozliczenia-z-zus/platnosci/terminy",
  });
  const ksefMain = "2026-04-01";
  const ksefSmallest = "2027-01-01";
  obligations.push({
    kind: "ksef-obligation",
    title:
      input.asOf >= ksefMain
        ? "Obowiązkowy KSeF: wystawianie faktur ustrukturyzowanych"
        : "Obowiązkowy KSeF od 1 kwietnia 2026 r.",
    legalBasis: "ustawa o VAT (nowelizacja wprowadzająca obowiązkowy KSeF); harmonogram MF",
    appliesTo: "podatnicy wystawiający faktury w Polsce",
    fiscalYearLabel: null,
    statutoryDate: ksefMain,
    dueDate: ksefMain,
    status: input.asOf >= ksefMain ? "active" : statusFor(ksefMain, input.asOf),
    note:
      input.asOf >= ksefMain
        ? `Obowiązek wystawiania w KSeF obowiązuje od 1 kwietnia 2026 r. (największe podmioty od 1 lutego 2026 r.; odbieranie faktur z KSeF dotyczy wszystkich od 1 lutego 2026 r.). Najmniejsze podmioty (sprzedaż dokumentowana fakturami do 10 000 zł miesięcznie) dołączają od ${ksefSmallest}.`
        : "Przygotuj integrację KSeF przed terminem; odbieranie faktur z KSeF będzie obowiązkowe dla wszystkich od 1 lutego 2026 r.",
    sourceUrl:
      "https://www.gov.pl/web/ias-opole/ostatni-etap-wdrozenia-ksef--zmiany-od-1-stycznia-2027-r",
  });

  // Standing duties — the statutory window runs from an event.
  if (input.kind === "company" || input.kind === "ngo") {
    obligations.push(
      {
        kind: "crbr-update",
        title: "CRBR: zgłoszenie i aktualizacja beneficjentów rzeczywistych",
        legalBasis: "art. 58 i art. 60 ustawy o przeciwdziałaniu praniu pieniędzy oraz finansowaniu terroryzmu (14 dni od wpisu do KRS / od zmiany)",
        appliesTo: "spółki, fundacje i stowarzyszenia wpisane do KRS",
        fiscalYearLabel: null,
        statutoryDate: null,
        dueDate: null,
        status: "standing",
        note: "Termin biegnie od zdarzenia (wpis/zmiana danych), którego SALDO nie obserwuje — po każdej zmianie wspólników, zarządu lub beneficjentów zgłoś aktualizację w ciągu 14 dni przez crbr.podatki.gov.pl.",
        sourceUrl: "https://www.gov.pl/web/finanse/zgloszenie-informacji-o-beneficjentach",
      },
      {
        kind: "krs-changes",
        title: "KRS: zgłaszanie zmian danych rejestrowych",
        legalBasis: "art. 22 ust. 1 ustawy o Krajowym Rejestrze Sądowym (7 dni od zdarzenia)",
        appliesTo: "podmioty wpisane do KRS",
        fiscalYearLabel: null,
        statutoryDate: null,
        dueDate: null,
        status: "standing",
        note: "Zmiany zarządu, wspólników, adresu, PKD itp. zgłasza się elektronicznie przez Portal Rejestrów Sądowych w ciągu 7 dni od zdarzenia (np. uchwały). SALDO nie monitoruje KRS automatycznie.",
        sourceUrl: null,
      },
    );
  }
  obligations.push({
    kind: "gdpr-basics",
    title: "RODO: podstawowe obowiązki administratora danych",
    legalBasis: "rozporządzenie (UE) 2016/679 (RODO), m.in. art. 13–14, 24, 28, 30, 32–33",
    appliesTo: "każda organizacja przetwarzająca dane osobowe",
    fiscalYearLabel: null,
    statutoryDate: null,
    dueDate: null,
    status: "standing",
    note: "Klauzule informacyjne, rejestr czynności przetwarzania (gdy wymagany), umowy powierzenia, środki bezpieczeństwa i procedura naruszeń (zgłoszenie do UODO co do zasady w 72 h). Zakres zależy od procesów organizacji — zweryfikuj z IOD/prawnikiem.",
    sourceUrl: null,
  });

  const order: Record<LegalObligationStatus, number> = {
    overdue: 0,
    "due-soon": 1,
    active: 2,
    upcoming: 3,
    standing: 4,
  };
  return obligations.sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      (a.dueDate ?? "9999-12-31").localeCompare(b.dueDate ?? "9999-12-31"),
  );
}

/* ------------------------- Legal change registry ---------------------- */

export interface LegalChange {
  readonly id: string | null;
  readonly title: string;
  readonly description: string;
  readonly legalBasis: string;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly effectiveDate: string;
  readonly appliesTo: readonly OrganizationKind[];
  readonly impact: string;
  readonly origin: "seed" | "manual";
  readonly createdAt: string | null;
}

/**
 * Seed entries verified against official sources on 2026-12-12.
 * A change without a verifiable source does not enter the registry.
 */
export const LEGAL_CHANGE_SEED: readonly Omit<
  LegalChange,
  "id" | "createdAt" | "origin"
>[] = [
  {
    title: "KSeF obowiązkowy dla pozostałych przedsiębiorców",
    description:
      "Od 1 kwietnia 2026 r. obowiązek wystawiania faktur w KSeF obejmuje pozostałych przedsiębiorców (największe podmioty, sprzedaż powyżej 200 mln zł, od 1 lutego 2026 r.; odbieranie faktur z KSeF dotyczy wszystkich od 1 lutego 2026 r.).",
    legalBasis: "ustawa o VAT; harmonogram wdrożenia KSeF Ministerstwa Finansów",
    sourceName: "Ministerstwo Finansów / KAS (gov.pl)",
    sourceUrl:
      "https://www.gov.pl/web/ias-opole/ostatni-etap-wdrozenia-ksef--zmiany-od-1-stycznia-2027-r",
    effectiveDate: "2026-04-01",
    appliesTo: ["jdg", "company", "ngo"],
    impact:
      "Faktury sprzedażowe muszą być wystawiane jako ustrukturyzowane w KSeF; SALDO wysyła je przez adapter KSeF po podłączeniu tokenu.",
  },
  {
    title: "KSeF: ostatni etap — najmniejsze podmioty od 1 stycznia 2027 r.",
    description:
      "Od 1 stycznia 2027 r. obowiązkowe wystawianie faktur w KSeF obejmie także przedsiębiorców, których sprzedaż dokumentowana fakturami nie przekracza 10 000 zł miesięcznie, oraz wystawiających faktury przy użyciu kas rejestrujących.",
    legalBasis: "ustawa o VAT; harmonogram wdrożenia KSeF Ministerstwa Finansów",
    sourceName: "Izba Administracji Skarbowej w Opolu (gov.pl)",
    sourceUrl:
      "https://www.gov.pl/web/ias-opole/ostatni-etap-wdrozenia-ksef--zmiany-od-1-stycznia-2027-r",
    effectiveDate: "2027-01-01",
    appliesTo: ["jdg", "company", "ngo"],
    impact:
      "Po tym terminie wyjątek dla najmniejszych podmiotów przestaje działać — integracja KSeF staje się konieczna dla każdego wystawiającego faktury.",
  },
  {
    title: "JPK_V7: struktury JPK_V7M(3) i JPK_V7K(3) od lutego 2026 r.",
    description:
      "Od 1 lutego 2026 r. obowiązują nowe wersje struktur logicznych JPK_V7M(3) i JPK_V7K(3) dla ewidencji VAT z deklaracją.",
    legalBasis: "ustawa o VAT; struktury logiczne MF",
    sourceName: "Ministerstwo Finansów (podatki.gov.pl)",
    sourceUrl:
      "https://podatki.gov.pl/podatki-firmowe/jednolity-plik-kontrolny/jpk_vat-z-deklaracja/jpk_vat-z-deklaracja",
    effectiveDate: "2026-02-01",
    appliesTo: ["jdg", "company", "ngo"],
    impact:
      "Program księgowy musi generować JPK_V7 w nowej strukturze; SALDO liczy VAT w Tax Engine, generowanie pliku JPK jest poza zakresem tego przyrostu.",
  },
];

export type LegalChangeValidation =
  | {
      readonly ok: true;
      readonly value: Omit<LegalChange, "id" | "createdAt" | "origin">;
    }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

const KINDS: readonly string[] = ["jdg", "company", "ngo"];

/** Manual registry entries require a source link — no source, no entry. */
export function validateLegalChangeInput(input: {
  title?: unknown;
  description?: unknown;
  legalBasis?: unknown;
  sourceName?: unknown;
  sourceUrl?: unknown;
  effectiveDate?: unknown;
  appliesTo?: unknown;
  impact?: unknown;
}): LegalChangeValidation {
  const errors: Record<string, string> = {};
  const text = (value: unknown, field: string, label: string, max = 1000) => {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed.length < 3) errors[field] = `Podaj: ${label}.`;
    if (trimmed.length > max) errors[field] = `${label} może mieć najwyżej ${max} znaków.`;
    return trimmed;
  };
  const title = text(input.title, "title", "tytuł zmiany", 200);
  const description = text(input.description, "description", "opis zmiany");
  const legalBasis = text(input.legalBasis, "legalBasis", "podstawa prawna", 300);
  const sourceName = text(input.sourceName, "sourceName", "nazwa źródła", 200);
  const impact = text(input.impact, "impact", "wpływ na organizację");
  const sourceUrl = typeof input.sourceUrl === "string" ? input.sourceUrl.trim() : "";
  if (!/^https:\/\/[^\s]+$/.test(sourceUrl)) {
    errors.sourceUrl =
      "Podaj link https do oficjalnego źródła — wpis bez źródła nie trafia do rejestru.";
  }
  const effectiveDate =
    typeof input.effectiveDate === "string" ? input.effectiveDate : "";
  if (!isValidDate(effectiveDate)) {
    errors.effectiveDate = "Podaj datę wejścia w życie (RRRR-MM-DD).";
  }
  const appliesTo = Array.isArray(input.appliesTo)
    ? [...new Set(input.appliesTo.filter((k): k is OrganizationKind =>
        typeof k === "string" && KINDS.includes(k),
      ))]
    : [];
  if (appliesTo.length === 0) {
    errors.appliesTo = "Wskaż, których rodzajów organizacji dotyczy zmiana.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      title,
      description,
      legalBasis,
      sourceName,
      sourceUrl,
      effectiveDate,
      appliesTo,
      impact,
    },
  };
}

/* --------------------- Document risk flags (data-bound) ---------------- */

export interface LegalDocumentInput {
  readonly id: string;
  readonly evidenceId: string;
  readonly kind: string;
  /** Extracted text when available; null when the document has none. */
  readonly rawText: string | null;
}

export interface DocumentRiskFlag {
  readonly documentId: string;
  readonly evidenceId: string;
  readonly flag: "no-payment-term" | "no-indexation-clause";
  readonly title: string;
  readonly description: string;
}

/**
 * Contract risk flags ONLY from data present in the system: a document
 * classified as a contract (or whose extracted text clearly is one) is
 * checked for a payment term and an indexation clause. Without contract
 * text there are no flags — LEGAL never guesses contract content.
 */
export function documentRiskFlags(
  documents: readonly LegalDocumentInput[],
): DocumentRiskFlag[] {
  const flags: DocumentRiskFlag[] = [];
  for (const doc of documents) {
    const text = (doc.rawText ?? "").toLowerCase();
    const isContract =
      doc.kind === "contract" ||
      doc.kind === "umowa" ||
      (text.includes("umowa") && text.length > 500);
    if (!isContract || text.length === 0) continue;
    const hasPaymentTerm =
      /termin\w* płatności|płatn\w+ w ciągu|płatne w terminie|zapłaty w ciągu/.test(
        text,
      );
    if (!hasPaymentTerm) {
      flags.push({
        documentId: doc.id,
        evidenceId: doc.evidenceId,
        flag: "no-payment-term",
        title: "Umowa bez terminu płatności",
        description: `W treści dokumentu ${doc.evidenceId} nie znaleziono terminu płatności. Bez niego egzekwowanie zapłaty i odsetek jest trudniejsze.`,
      });
    }
    const longTerm =
      /czas nieokreślony|okres obowiązywania|na okres \d+ (lat|miesięcy)/.test(
        text,
      );
    const hasIndexation = /waloryz/.test(text);
    if (longTerm && !hasIndexation) {
      flags.push({
        documentId: doc.id,
        evidenceId: doc.evidenceId,
        flag: "no-indexation-clause",
        title: "Długa umowa bez klauzuli waloryzacyjnej",
        description: `Dokument ${doc.evidenceId} wygląda na umowę długoterminową, ale w treści nie znaleziono klauzuli waloryzacyjnej. Przy inflacji realna wartość wynagrodzenia spada.`,
      });
    }
  }
  return flags;
}

/* ------------------------------ LEGAL findings ------------------------- */

export interface LegalActFindingInput {
  readonly id: string;
  readonly title: string;
  readonly stage: string;
  readonly entryIntoForceDate: string | null;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly displayAddress: string | null;
}

export interface ContractFindingInput {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly endDate: string | null;
  readonly noticeDeadline: string | null;
  readonly highRisks: number;
}

export function legalFindings(input: {
  asOf: string;
  kind: OrganizationKind;
  obligations: readonly LegalObligation[];
  changes: readonly LegalChange[];
  documentFlags: readonly DocumentRiskFlag[];
  /** LEGAL INTELLIGENCE acts affecting this profile (never drafts). */
  acts?: readonly LegalActFindingInput[];
  /** CONTRACT INTELLIGENCE contracts with risks and notice deadlines. */
  contracts?: readonly ContractFindingInput[];
}): FindingDraft[] {
  const findings: FindingDraft[] = [];
  for (const obligation of input.obligations) {
    if (!obligation.dueDate) continue;
    if (obligation.kind === "jpk-v7-reference" || obligation.kind === "zus-reference") {
      continue; // Tax Engine agent owns monthly tax/ZUS warnings.
    }
    const days = diffDays(input.asOf, obligation.dueDate);
    if (days < 0 && days >= -45) {
      findings.push({
        agentId: "legal",
        type: "legal-obligation-overdue",
        severity: "critical",
        title: `Przeterminowany obowiązek prawny: ${obligation.title}`,
        description: `Termin ${obligation.dueDate} minął ${-days} dni temu. Podstawa: ${obligation.legalBasis}. ${obligation.note} ${LEGAL_DISCLAIMER}`,
        evidence: [
          {
            kind: "legal-obligation",
            id: `${obligation.kind}:${obligation.fiscalYearLabel ?? ""}`,
            label: `${obligation.title} — ${obligation.dueDate}`,
          },
        ],
        recommendation:
          "Wykonaj obowiązek niezwłocznie albo potwierdź z księgowym/prawnikiem, że został już zrealizowany.",
        dedupeKey: `legal:overdue:${obligation.kind}:${obligation.fiscalYearLabel ?? obligation.dueDate}`,
      });
    } else if (days >= 0 && days <= 30) {
      findings.push({
        agentId: "legal",
        type: "legal-obligation-due-soon",
        severity: days <= 14 ? "warning" : "info",
        title: `Zbliża się termin prawny: ${obligation.title}`,
        description: `Termin ${obligation.dueDate} (za ${days} dni). Podstawa: ${obligation.legalBasis}. ${obligation.note}`,
        evidence: [
          {
            kind: "legal-obligation",
            id: `${obligation.kind}:${obligation.fiscalYearLabel ?? ""}`,
            label: `${obligation.title} — ${obligation.dueDate}`,
          },
        ],
        recommendation:
          "Przygotuj dokumenty i zaplanuj wykonanie przed terminem; w razie wątpliwości skonsultuj księgowego/prawnika.",
        dedupeKey: `legal:due-soon:${obligation.kind}:${obligation.fiscalYearLabel ?? obligation.dueDate}`,
      });
    }
  }

  for (const change of input.changes) {
    if (!change.appliesTo.includes(input.kind)) continue;
    const days = diffDays(input.asOf, change.effectiveDate);
    if (days < 0 || days > 90) continue;
    findings.push({
      agentId: "legal",
      type: "legal-change-upcoming",
      severity: days <= 30 ? "warning" : "info",
      title: `Zmiana prawna wchodzi w życie ${change.effectiveDate}: ${change.title}`,
      description: `${change.description} Wpływ: ${change.impact} Źródło: ${change.sourceName} (${change.sourceUrl}). Podstawa: ${change.legalBasis}.`,
      evidence: [
        {
          kind: "legal-change",
          id: change.id ?? change.title,
          label: change.title,
        },
      ],
      recommendation:
        "Sprawdź, czy organizacja jest gotowa na zmianę przed datą wejścia w życie.",
      dedupeKey: `legal:change:${change.id ?? change.title}:${change.effectiveDate}`,
    });
  }

  for (const act of input.acts ?? []) {
    if (act.stage === "draft" || !act.entryIntoForceDate) continue;
    const days = diffDays(input.asOf, act.entryIntoForceDate);
    if (days < 0 || days > 90) continue;
    findings.push({
      agentId: "legal",
      type: "legal-act-entry-upcoming",
      severity: days <= 30 ? "warning" : "info",
      title: `Akt wchodzi w życie ${act.entryIntoForceDate}: ${act.title}`,
      description: `${act.displayAddress ?? act.title}. Źródło: ${act.sourceName} (${act.sourceUrl}). Wpływ na profil ustalony regułami słów kluczowych z dowodami w rejestrze LEGAL INTELLIGENCE. ${LEGAL_DISCLAIMER}`,
      evidence: [{ kind: "legal-act", id: act.id, label: act.title }],
      recommendation:
        "Sprawdź zadania alertów 90/30/7/0 dni i przepisy przejściowe przed wejściem w życie.",
      dedupeKey: `legal:act:${act.id}:${act.entryIntoForceDate}`,
    });
  }

  for (const contract of input.contracts ?? []) {
    if (contract.status === "terminated" || contract.status === "archived") {
      continue;
    }
    if (contract.highRisks > 0) {
      findings.push({
        agentId: "legal",
        type: "contract-high-risk",
        severity: "warning",
        title: `Umowa z ryzykiem wysokim: ${contract.title}`,
        description: `Analiza CONTRACT INTELLIGENCE wykryła ${contract.highRisks} klauzul ryzyka wysokiego z cytatami z dokumentu. ${LEGAL_DISCLAIMER}`,
        evidence: [
          { kind: "document", id: contract.id, label: contract.title },
        ],
        recommendation:
          "Przejrzyj cytaty ryzyk na ekranie Umowy i rozważ aneks albo konsultację prawnika przed podpisaniem.",
        dedupeKey: `legal:contract-risk:${contract.id}`,
      });
    }
    if (contract.noticeDeadline) {
      const days = diffDays(input.asOf, contract.noticeDeadline);
      if (days >= 0 && days <= 30) {
        findings.push({
          agentId: "legal",
          type: "contract-notice-deadline",
          severity: days <= 7 ? "warning" : "info",
          title: `Termin wypowiedzenia umowy ${contract.noticeDeadline}: ${contract.title}`,
          description: `Ostatni dzień na wypowiedzenie umowy ${contract.title} to ${contract.noticeDeadline} (za ${days} dni)${contract.endDate ? `, umowa kończy się ${contract.endDate}` : ""}. Po tym dniu umowa może przedłużyć się automatycznie, jeżeli zawiera taką klauzulę.`,
          evidence: [
            { kind: "document", id: contract.id, label: contract.title },
          ],
          recommendation:
            "Zdecyduj o kontynuacji albo wypowiedzeniu przed terminem i zachowaj dowód nadania oświadczenia.",
          dedupeKey: `legal:contract-notice:${contract.id}:${contract.noticeDeadline}`,
        });
      }
    }
  }

  for (const flag of input.documentFlags) {
    findings.push({
      agentId: "legal",
      type: `document-risk-${flag.flag}`,
      severity: "warning",
      title: flag.title,
      description: `${flag.description} Flaga oparta wyłącznie na treści dokumentu w systemie; pełna ocena umowy wymaga prawnika.`,
      evidence: [
        { kind: "document", id: flag.documentId, label: flag.evidenceId },
      ],
      recommendation:
        "Rozważ aneks uzupełniający brakujące postanowienie przy najbliższej okazji negocjacyjnej.",
      dedupeKey: `legal:doc-flag:${flag.documentId}:${flag.flag}`,
    });
  }

  return findings;
}
