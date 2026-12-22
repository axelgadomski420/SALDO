/**
 * DOCUMENT TEMPLATES (WZORY DOKUMENTÓW): one categorized registry of
 * every document template SALDO can generate in the app — contracts
 * (reusing the versioned CONTRACT_TEMPLATES), letters and protocols.
 * Each template lives where its data lives: fields declare their
 * auto-fill source (organization, counterparty from CRM, invoice,
 * contract, manual). Data SALDO does not hold is NEVER invented: a
 * missing value renders as an explicit [DO UZUPEŁNIENIA: …] slot and
 * is reported in the missing-fields list. Every generated document
 * carries the working-template clause — a template is a draft for
 * verification, never legal advice. Analysis and per-application map:
 * workspace/wzory-dokumentow-2026-12-22/ANALIZA-WZOROW.md.
 */

import {
  CONTRACT_TEMPLATES,
  CONTRACT_TYPE_LABELS_PL,
  type ContractTemplate,
  type ContractType,
} from "./contracts.ts";

/* ------------------------------ categories ----------------------------- */

export const DOCUMENT_TEMPLATE_CATEGORIES = [
  "umowy",
  "pisma",
  "kadry",
  "finanse",
] as const;
export type DocumentTemplateCategory =
  (typeof DOCUMENT_TEMPLATE_CATEGORIES)[number];

export const DOCUMENT_TEMPLATE_CATEGORY_LABELS_PL: Record<
  DocumentTemplateCategory,
  string
> = {
  umowy: "Umowy",
  pisma: "Pisma",
  kadry: "Kadry i płace",
  finanse: "Finanse",
};

export const DOCUMENT_TEMPLATE_CATEGORY_DESCRIPTIONS_PL: Record<
  DocumentTemplateCategory,
  string
> = {
  umowy:
    "Umowy generowane z rejestru szablonów umów SALDO — z analizą ryzyk i ścieżką podpisu po zapisaniu w rejestrze umów.",
  pisma:
    "Pisma firmowe wypełniane z danych organizacji, kontrahentów, faktur i umów, które SALDO już posiada.",
  kadry:
    "Wzory kadrowe. SALDO nie prowadzi akt osobowych, dlatego te wzory czekają na moduł ludzi — katalog pokazuje je jako zaplanowane, z opisanymi polami.",
  finanse:
    "Dokumenty finansowe i protokoły. Faktura VAT żyje w module faktur (KSeF) — katalog do niego odsyła, nie dubluje.",
};

/* -------------------------------- fields ------------------------------- */

export type TemplateFieldSource =
  | "organization"
  | "counterparty"
  | "invoice"
  | "contract"
  | "manual";

export const TEMPLATE_FIELD_SOURCE_LABELS_PL: Record<
  TemplateFieldSource,
  string
> = {
  organization: "z danych organizacji",
  counterparty: "z CRM (kontrahent)",
  invoice: "z faktur",
  contract: "z rejestru umów",
  manual: "do wpisania",
};

export interface DocumentTemplateField {
  readonly key: string;
  readonly labelPl: string;
  readonly required: boolean;
  readonly source: TemplateFieldSource;
  readonly hintPl?: string;
}

/* ------------------------------- templates ----------------------------- */

export type DocumentTemplateStatus = "available" | "planned";

export interface DocumentTemplate {
  readonly id: string;
  readonly title: string;
  readonly category: DocumentTemplateCategory;
  readonly descriptionPl: string;
  readonly legalBasis: string | null;
  readonly status: DocumentTemplateStatus;
  /** Set for contract templates rendered from CONTRACT_TEMPLATES. */
  readonly contractType?: ContractType;
  /** Set when the document lives in another SALDO module (link only). */
  readonly externalModule?: "invoices";
  readonly fields: readonly DocumentTemplateField[];
}

const ORG_FIELD: DocumentTemplateField = {
  key: "partyA",
  labelPl: "Twoja organizacja (strona)",
  required: true,
  source: "organization",
};
const CP_FIELD: DocumentTemplateField = {
  key: "partyB",
  labelPl: "Kontrahent (druga strona)",
  required: true,
  source: "counterparty",
};

const CONTRACT_FIELD_SOURCES: Record<string, TemplateFieldSource> = {
  partyA: "organization",
  partyB: "counterparty",
  subject: "manual",
  value: "manual",
  startDate: "manual",
  endDate: "manual",
  noticeDays: "manual",
  paymentTerms: "manual",
  penalty: "manual",
  extra: "manual",
};

const CONTRACT_DESCRIPTIONS_PL: Partial<Record<ContractType, string>> = {
  b2b: "Współpraca B2B z niezależnym wykonawcą — usługi, rozliczenia, brak cech stosunku pracy.",
  mandate: "Umowa zlecenia na określone czynności, z rozliczeniem wydatków i wypowiedzeniem z art. 746 KC.",
  "specific-task": "Umowa o dzieło — zobowiązanie rezultatu z odbiorem i rękojmią za wady.",
  nda: "Zachowanie poufności informacji ujawnianych we współpracy.",
  "power-of-attorney": "Pełnomocnictwo do czynności w zakresie wskazanym w dokumencie.",
  termination: "Wypowiedzenie umowy z rejestru — z okresem wypowiedzenia i rozliczeniem świadczeń.",
  lease: "Najem lokalu lub rzeczy z kaucją i zasadami wypowiedzenia.",
  sale: "Kupno-sprzedaż rzeczy z rękojmią za wady.",
  loan: "Pożyczka pieniężna ze zwrotem w oznaczonym terminie.",
  employment:
    "Umowa o pracę (art. 29 KP). Dane pracownika wpisujesz ręcznie — SALDO nie prowadzi akt osobowych.",
  commercial: "Współpraca handlowa z terminami płatności z ustawy o opóźnieniach w transakcjach handlowych.",
  leasing: "Leasing z ratami i kosztami utrzymania rzeczy po stronie korzystającego.",
  annex: "Aneks zmieniający umowę z rejestru; pozostałe postanowienia bez zmian.",
};

function contractTemplateEntry(tpl: ContractTemplate): DocumentTemplate {
  return {
    id: `umowa-${tpl.type}`,
    title: CONTRACT_TYPE_LABELS_PL[tpl.type],
    category: "umowy",
    descriptionPl:
      CONTRACT_DESCRIPTIONS_PL[tpl.type] ?? "Szablon umowy z rejestru SALDO.",
    legalBasis: tpl.legalBasis,
    status: "available",
    contractType: tpl.type,
    fields: tpl.fields.map((field) => ({
      key: field.key,
      labelPl: field.labelPl,
      required: field.required,
      source: CONTRACT_FIELD_SOURCES[field.key] ?? "manual",
    })),
  };
}

const LETTER_AND_FINANCE_TEMPLATES: readonly DocumentTemplate[] = [
  {
    id: "wezwanie-do-zaplaty",
    title: "Wezwanie do zapłaty",
    category: "pisma",
    descriptionPl:
      "Przedsądowe wezwanie kontrahenta do zapłaty faktur po terminie — z zestawieniem należności z modułu faktur.",
    legalBasis:
      "art. 476 KC (opóźnienie dłużnika); odsetki ustawowe za opóźnienie (w transakcjach handlowych — ustawa o przeciwdziałaniu nadmiernym opóźnieniom)",
    status: "available",
    fields: [
      { key: "creditor", labelPl: "Wierzyciel (Twoja organizacja)", required: true, source: "organization" },
      { key: "debtor", labelPl: "Dłużnik (kontrahent)", required: true, source: "counterparty" },
      { key: "invoicesList", labelPl: "Zestawienie faktur po terminie (numer, kwota, termin płatności)", required: true, source: "invoice" },
      { key: "totalAmount", labelPl: "Łączna kwota do zapłaty", required: true, source: "invoice" },
      { key: "bankAccount", labelPl: "Numer rachunku do wpłaty", required: true, source: "manual", hintPl: "SALDO nie wybiera rachunku za Ciebie — wpisz numer konta, na które ma wpłynąć zapłata." },
      { key: "additionalDays", labelPl: "Dodatkowy termin zapłaty (dni)", required: false, source: "manual", hintPl: "Propozycja: 7 dni od doręczenia wezwania." },
      { key: "place", labelPl: "Miejscowość", required: false, source: "organization" },
      { key: "date", labelPl: "Data pisma", required: true, source: "manual" },
    ],
  },
  {
    id: "pismo-przewodnie",
    title: "Pismo przewodnie",
    category: "pisma",
    descriptionPl:
      "Uniwersalne pismo firmowe do kontrahenta lub urzędu — ze sprawą, treścią i wykazem załączników.",
    legalBasis: null,
    status: "available",
    fields: [
      { key: "sender", labelPl: "Nadawca (Twoja organizacja)", required: true, source: "organization" },
      { key: "recipient", labelPl: "Adresat", required: true, source: "counterparty" },
      { key: "subject", labelPl: "Sprawa (tytuł pisma)", required: true, source: "manual" },
      { key: "bodyText", labelPl: "Treść pisma", required: true, source: "manual" },
      { key: "attachments", labelPl: "Załączniki (po jednym w linii)", required: false, source: "manual" },
      { key: "place", labelPl: "Miejscowość", required: false, source: "organization" },
      { key: "date", labelPl: "Data pisma", required: true, source: "manual" },
    ],
  },
  {
    id: "protokol-zdawczo-odbiorczy",
    title: "Protokół zdawczo-odbiorczy",
    category: "finanse",
    descriptionPl:
      "Przekazanie rzeczy, dokumentów lub prac między stronami — z podstawą (umowa), pozycjami i stanem przy przekazaniu.",
    legalBasis: "art. 353¹ KC (swoboda umów); podstawa przekazania — umowa wskazana w protokole",
    status: "available",
    fields: [
      { key: "partyA", labelPl: "Strona przekazująca", required: true, source: "organization" },
      { key: "partyB", labelPl: "Strona przejmująca", required: true, source: "counterparty" },
      { key: "contractRef", labelPl: "Podstawa przekazania (umowa, data)", required: false, source: "contract" },
      { key: "items", labelPl: "Przedmiot przekazania (pozycje, ilości, numery)", required: true, source: "manual" },
      { key: "condition", labelPl: "Stan przy przekazaniu i uwagi", required: false, source: "manual" },
      { key: "place", labelPl: "Miejscowość", required: false, source: "organization" },
      { key: "date", labelPl: "Data protokołu", required: true, source: "manual" },
    ],
  },
];

const PLANNED_TEMPLATES: readonly DocumentTemplate[] = [
  {
    id: "reklamacja",
    title: "Reklamacja / odpowiedź na reklamację",
    category: "pisma",
    descriptionPl:
      "Zaplanowane: reklamacja z referencją do faktury lub umowy z rejestru. Wymaga modułu spraw (cases) jako źródła przebiegu reklamacji.",
    legalBasis: "rękojmia art. 556–576 KC; ustawa o prawach konsumenta (dla B2C)",
    status: "planned",
    fields: [],
  },
  {
    id: "nota-korygujaca",
    title: "Nota korygująca do faktury",
    category: "pisma",
    descriptionPl:
      "Zaplanowane: korekta danych formalnych faktury (nigdy kwot ani stawek — te koryguje faktura korygująca w module faktur).",
    legalBasis: "art. 106k ustawy o VAT (zakres noty korygującej)",
    status: "planned",
    fields: [],
  },
  {
    id: "skierowanie-na-badania",
    title: "Skierowanie na badania lekarskie",
    category: "kadry",
    descriptionPl:
      "Zaplanowane: wstępne/okresowe badania pracownika. Czeka na moduł akt osobowych — SALDO nie trzyma danych pracowników (PESEL, adres).",
    legalBasis: "art. 229 KP; rozporządzenie w sprawie badań lekarskich pracowników",
    status: "planned",
    fields: [],
  },
  {
    id: "wniosek-urlopowy",
    title: "Wniosek urlopowy",
    category: "kadry",
    descriptionPl:
      "Zaplanowane: wniosek o urlop wypoczynkowy i okolicznościowy — po module akt osobowych.",
    legalBasis: "art. 152–173 KP",
    status: "planned",
    fields: [],
  },
  {
    id: "lista-obecnosci",
    title: "Lista obecności (miesięczna)",
    category: "kadry",
    descriptionPl:
      "Zaplanowane: miesięczna lista obecności do druku i podpisów — po module akt osobowych.",
    legalBasis: "art. 149 KP (ewidencja czasu pracy)",
    status: "planned",
    fields: [],
  },
  {
    id: "swiadectwo-pracy",
    title: "Świadectwo pracy (formularz)",
    category: "kadry",
    descriptionPl:
      "Zaplanowane jako formularz do wypełnienia: SALDO nie prowadzi historii zatrudnienia, więc generator nie ma z czego wypełnić tego dokumentu uczciwie.",
    legalBasis: "art. 97 KP; rozporządzenie w sprawie świadectwa pracy",
    status: "planned",
    fields: [],
  },
  {
    id: "potwierdzenie-zaplaty",
    title: "Potwierdzenie zapłaty",
    category: "finanse",
    descriptionPl:
      "Zaplanowane: potwierdzenie z transakcji bankowej lub faktury — po wyborze źródła kwoty w module bankowości.",
    legalBasis: null,
    status: "planned",
    fields: [],
  },
  {
    id: "protokol-kasowy",
    title: "Protokół kasowy (KP/KW)",
    category: "finanse",
    descriptionPl:
      "Zaplanowane: dokumenty kasowe z sekwencyjną numeracją — po module kasy w SALDO.",
    legalBasis: null,
    status: "planned",
    fields: [],
  },
];

const INVOICE_MODULE_ENTRY: DocumentTemplate = {
  id: "faktura-vat",
  title: "Faktura VAT / proforma / zaliczkowa",
  category: "finanse",
  descriptionPl:
    "Faktury wystawia moduł faktur SALDO (numeracja, kontrahenci z CRM, stawki z Tax Engine, KSeF) — ten wpis tylko do niego odsyła.",
  legalBasis: "art. 106a–106q ustawy o VAT; KSeF",
  status: "available",
  externalModule: "invoices",
  fields: [],
};

export const DOCUMENT_TEMPLATES: readonly DocumentTemplate[] = [
  ...CONTRACT_TEMPLATES.map(contractTemplateEntry),
  ...LETTER_AND_FINANCE_TEMPLATES,
  INVOICE_MODULE_ENTRY,
  ...PLANNED_TEMPLATES,
];

export function documentTemplateById(id: string): DocumentTemplate | null {
  return DOCUMENT_TEMPLATES.find((item) => item.id === id) ?? null;
}

export function templatesByCategory(
  category: DocumentTemplateCategory,
): readonly DocumentTemplate[] {
  return DOCUMENT_TEMPLATES.filter((item) => item.category === category);
}

/* -------------------- dopasowanie z opisu słownego -------------------- */

/**
 * Metadane dopasowania „Stwórz z opisu": deterministyczne sygnały
 * słowne per wzór. `strong` = sygnał sam wystarcza do dopasowania
 * (nazwa typu dokumentu albo charakterystyczna fraza); `weak` =
 * sygnał pomocniczy — dopasowanie wymaga co najmniej dwóch słabych
 * sygnałów tego samego wzoru. Dopasowywane są wyłącznie wzory
 * dostępne do generowania (status available, bez modułów
 * zewnętrznych): wzór zaplanowany NIE jest dopasowaniem — opis
 * trafia wtedy na ścieżkę generowania szkicu. Porównanie jest
 * odporne na polskie znaki diakrytyczne i wielkość liter.
 */
export interface DocumentTemplateMatchSignals {
  readonly strong: readonly string[];
  readonly weak: readonly string[];
}

export const DOCUMENT_TEMPLATE_MATCH_SIGNALS: Readonly<
  Record<string, DocumentTemplateMatchSignals>
> = {
  "umowa-b2b": {
    strong: ["b2b", "umowa b2b", "wspolpraca b2b"],
    weak: ["wspolpraca", "wykonawca", "uslugi"],
  },
  "umowa-mandate": {
    strong: ["umowa zlecenia", "zlecenie", "zlecenia", "umowe zlecenia"],
    weak: ["czynnosci", "zleceniobiorca"],
  },
  "umowa-specific-task": {
    strong: ["umowa o dzielo", "o dzielo", "umowe o dzielo"],
    weak: ["dzielo", "rezultat", "odbior dziela"],
  },
  "umowa-nda": {
    strong: [
      "nda",
      "zachowaniu poufnosci",
      "poufnosci",
      "poufnosc",
      "umowa nda",
      "klauzula poufnosci",
    ],
    weak: ["poufne", "poufnych", "tajemnica przedsiebiorstwa"],
  },
  "umowa-power-of-attorney": {
    strong: ["pelnomocnictwo", "pelnomocnictwa", "pelnomocnik"],
    weak: ["reprezentowania", "upowaznienie"],
  },
  "umowa-termination": {
    strong: ["wypowiedzenie umowy", "wypowiedziec umowe", "wypowiedzenia umowy"],
    weak: ["wypowiedzenie", "rozwiazanie umowy", "okres wypowiedzenia"],
  },
  "umowa-lease": {
    strong: ["umowa najmu", "najmu lokalu", "najem lokalu", "umowe najmu"],
    weak: ["najem", "wynajem", "lokalu", "czynsz"],
  },
  "umowa-sale": {
    strong: [
      "kupna-sprzedazy",
      "umowa sprzedazy",
      "umowe sprzedazy",
      "sprzedazy rzeczy",
      "sprzedazy samochodu",
    ],
    weak: ["sprzedaz", "sprzedazy", "kupno"],
  },
  "umowa-loan": {
    strong: ["umowa pozyczki", "pozyczka", "pozyczki", "umowe pozyczki"],
    weak: ["pozyczyc", "zwrot pozyczki"],
  },
  "umowa-employment": {
    strong: ["umowa o prace", "umowe o prace", "o prace", "zatrudnienia pracownika"],
    weak: ["pracownika", "pracownik", "etat"],
  },
  "umowa-commercial": {
    strong: ["umowa handlowa", "wspolpraca handlowa", "umowe handlowa"],
    weak: ["handlowa", "warunki handlowe", "dostawy"],
  },
  "umowa-leasing": {
    strong: ["leasing", "leasingu", "umowa leasingu"],
    weak: ["rata leasingowa", "korzystajacy"],
  },
  "umowa-annex": {
    strong: ["aneks do umowy", "aneks", "aneksu"],
    weak: ["zmiana umowy", "zmiane umowy"],
  },
  "wezwanie-do-zaplaty": {
    strong: ["wezwanie do zaplaty", "wezwanie do zapłaty"],
    weak: [
      "wezwanie",
      "niezaplacona faktura",
      "niezapłacona faktura",
      "faktura po terminie",
      "fakture po terminie",
      "przeterminowana faktura",
      "windykacja",
    ],
  },
  "pismo-przewodnie": {
    strong: ["pismo przewodnie"],
    weak: ["pismo firmowe", "pismo do urzedu", "pismo do kontrahenta", "pismo do"],
  },
  "protokol-zdawczo-odbiorczy": {
    strong: [
      "protokol zdawczo-odbiorczy",
      "zdawczo-odbiorczy",
      "protokol odbioru",
      "protokol przekazania",
      "protokół zdawczo-odbiorczy",
    ],
    weak: ["protokol", "przekazania", "odbioru"],
  },
};

/** Normalizacja do dopasowania: małe litery, bez znaków diakrytycznych. */
export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface DocumentTemplateMatch {
  readonly template: DocumentTemplate;
  readonly score: number;
  readonly strongSignals: readonly string[];
  readonly weakSignals: readonly string[];
}

/**
 * Dopasowanie listy sygnałów do znormalizowanego opisu. Sygnały
 * jednowyrazowe muszą wystąpić jako osobne słowo (granice słów),
 * frazy wielowyrazowe jako spójny fragment. Sygnał będący
 * podciągiem dłuższego dopasowanego sygnału nie liczy się drugi
 * raz (np. „pracownik" w „pracownika" to jeden sygnał, nie dwa).
 */
function matchSignals(
  signals: readonly string[],
  normalized: string,
  padded: string,
): string[] {
  const hits = signals.filter((signal) => {
    const sig = normalizeForMatch(signal);
    if (!sig) return false;
    return sig.includes(" ")
      ? normalized.includes(sig)
      : padded.includes(` ${sig} `);
  });
  const byLengthDesc = [...hits].sort(
    (a, b) => normalizeForMatch(b).length - normalizeForMatch(a).length,
  );
  const kept: string[] = [];
  for (const hit of byLengthDesc) {
    const sig = normalizeForMatch(hit);
    if (kept.some((other) => normalizeForMatch(other).includes(sig))) continue;
    kept.push(hit);
  }
  return kept;
}

/**
 * Deterministyczne dopasowanie opisu słownego do rejestru wzorów.
 * Zwraca najlepszy wzór albo null (brak dopasowania = ścieżka
 * generowania szkicu). Reguła: co najmniej jeden sygnał strong
 * ALBO co najmniej dwa sygnały weak tego samego wzoru. Wynik jest
 * w pełni odtwarzalny: remis rozstrzyga kolejność rejestru.
 */
export function matchDocumentTemplate(
  description: string,
): DocumentTemplateMatch | null {
  const normalized = normalizeForMatch(description ?? "");
  if (normalized.length < 3) return null;
  const padded = ` ${normalized} `;
  let best: DocumentTemplateMatch | null = null;
  for (const template of DOCUMENT_TEMPLATES) {
    if (template.status !== "available" || template.externalModule) continue;
    const signals = DOCUMENT_TEMPLATE_MATCH_SIGNALS[template.id];
    if (!signals) continue;
    const strongSignals = matchSignals(signals.strong, normalized, padded);
    const weakSignals = matchSignals(signals.weak, normalized, padded);
    if (strongSignals.length === 0 && weakSignals.length < 2) continue;
    const score =
      strongSignals.length * 100 +
      weakSignals.length * 10 +
      strongSignals.reduce((acc, s) => acc + s.length, 0);
    if (!best || score > best.score) {
      best = { template, score, strongSignals, weakSignals };
    }
  }
  return best;
}

/* ------------------------------ auto-fill ------------------------------ */

export interface OrganizationFillData {
  readonly legalName: string;
  readonly nip: string | null;
  readonly krs: string | null;
  readonly regon: string | null;
  readonly legalForm: string | null;
  readonly addressLine1: string | null;
  readonly addressLine2: string | null;
  readonly kind: string;
}

export interface CounterpartyFillData {
  readonly name: string;
  readonly nip: string | null;
  readonly regon: string | null;
  readonly krs: string | null;
  readonly legalForm: string | null;
  readonly addressLine1: string | null;
  readonly addressLine2: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

/** One-line-per-fact party block; only facts that exist are printed. */
export function organizationBlock(org: OrganizationFillData): string {
  const lines: string[] = [org.legalName];
  const address = [org.addressLine1, org.addressLine2]
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(", ");
  if (address) lines.push(address);
  const ids: string[] = [];
  if (org.nip) ids.push(`NIP: ${org.nip}`);
  if (org.krs) ids.push(`KRS: ${org.krs}`);
  if (org.regon) ids.push(`REGON: ${org.regon}`);
  if (ids.length > 0) lines.push(ids.join(", "));
  return lines.join("\n");
}

export function counterpartyBlock(cp: CounterpartyFillData): string {
  const lines: string[] = [cp.name];
  const addressParts = [cp.addressLine1, cp.addressLine2]
    .map((part) => (part ?? "").trim())
    .filter(Boolean);
  const cityLine = [cp.postalCode, cp.city]
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(" ");
  if (cityLine) addressParts.push(cityLine);
  if (addressParts.length > 0) lines.push(addressParts.join(", "));
  const ids: string[] = [];
  if (cp.nip) ids.push(`NIP: ${cp.nip}`);
  if (cp.krs) ids.push(`KRS: ${cp.krs}`);
  if (cp.regon) ids.push(`REGON: ${cp.regon}`);
  if (ids.length > 0) lines.push(ids.join(", "));
  const contact: string[] = [];
  if (cp.email) contact.push(cp.email);
  if (cp.phone) contact.push(cp.phone);
  if (contact.length > 0) lines.push(contact.join(", "));
  return lines.join("\n");
}

/**
 * Auto-fill values from the data SALDO actually holds. Keys line up
 * with template fields across templates (partyA/creditor/sender share
 * the organization block; partyB/debtor/recipient the counterparty
 * block) so one context fills every template.
 */
export function buildAutoFill(input: {
  organization?: OrganizationFillData | null;
  counterparty?: CounterpartyFillData | null;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (input.organization) {
    const block = organizationBlock(input.organization);
    out.partyA = block;
    out.creditor = block;
    out.sender = block;
  }
  if (input.counterparty) {
    const block = counterpartyBlock(input.counterparty);
    out.partyB = block;
    out.debtor = block;
    out.recipient = block;
  }
  return out;
}

/* ------------------------------ rendering ------------------------------ */

export const DOCUMENT_TEMPLATE_CLAUSE =
  "Wzór roboczy wygenerowany przez SALDO. Dokument nie stanowi porady prawnej — przed podpisaniem zweryfikuj treść z prawnikiem lub doradcą.";

export function placeholderFor(field: DocumentTemplateField): string {
  return `[DO UZUPEŁNIENIA: ${field.labelPl}]`;
}

export interface RenderedDocument {
  readonly templateId: string;
  readonly title: string;
  readonly body: string;
  /** Required fields left as placeholders, in template order. */
  readonly missingFields: readonly DocumentTemplateField[];
  readonly filename: string;
}

function valueOf(
  data: Readonly<Record<string, string>>,
  field: DocumentTemplateField,
): string {
  const raw = (data[field.key] ?? "").trim();
  return raw || placeholderFor(field);
}

function renderContractDocument(
  template: DocumentTemplate,
  data: Readonly<Record<string, string>>,
): string {
  const contract = CONTRACT_TEMPLATES.find(
    (item) => item.type === template.contractType,
  );
  if (!contract) throw new Error(`Brak szablonu umowy: ${template.id}`);
  const fieldByKey = new Map(template.fields.map((f) => [f.key, f]));
  const v = (key: string) => {
    const field = fieldByKey.get(key);
    if (!field) return "";
    return valueOf(data, field);
  };
  const raw = (key: string) => (data[key] ?? "").trim();
  const lines: string[] = [
    template.title.toUpperCase(),
    "(wzór roboczy — do weryfikacji przed podpisaniem)",
    "",
    `Strona A: ${v("partyA")}`,
    `Strona B: ${v("partyB")}`,
    "",
    "§ 1. Przedmiot umowy",
    v("subject"),
    "",
    "§ 2. Postanowienia podstawowe",
    ...contract.clauses,
    "",
    "§ 3. Wartość i płatności",
    `Wartość / wynagrodzenie: ${v("value")}.`,
  ];
  if (raw("paymentTerms")) lines.push(`Warunki płatności: ${raw("paymentTerms")}.`);
  lines.push("", "§ 4. Czas obowiązywania i wypowiedzenie");
  lines.push(
    `Umowa obowiązuje od ${v("startDate")}${raw("endDate") ? ` do ${raw("endDate")}` : " na czas nieokreślony"}.`,
  );
  if (raw("noticeDays")) {
    lines.push(`Okres wypowiedzenia wynosi ${raw("noticeDays")} dni.`);
  }
  let paragraph = 5;
  if (raw("penalty")) {
    lines.push(
      "",
      `§ ${paragraph}. Kara umowna`,
      `Za niewykonanie lub nienależyte wykonanie zobowiązania niepieniężnego strona zobowiązana zapłaci karę umowną: ${raw("penalty")} (art. 483 KC).`,
    );
    paragraph += 1;
  }
  if (raw("extra")) {
    lines.push("", `§ ${paragraph}. Postanowienia dodatkowe`, raw("extra"));
    paragraph += 1;
  }
  lines.push(
    "",
    `§ ${paragraph}. Postanowienia końcowe`,
    "Zmiany umowy wymagają formy pisemnej pod rygorem nieważności, jeżeli przepisy lub umowa tak stanowią. W sprawach nieuregulowanych stosuje się przepisy prawa polskiego.",
    `Podstawa prawna szablonu: ${contract.legalBasis}.`,
    "",
    DOCUMENT_TEMPLATE_CLAUSE,
  );
  return lines.join("\n");
}

function renderLetterDocument(
  template: DocumentTemplate,
  data: Readonly<Record<string, string>>,
): string {
  const fieldByKey = new Map(template.fields.map((f) => [f.key, f]));
  const v = (key: string) => {
    const field = fieldByKey.get(key);
    if (!field) return "";
    return valueOf(data, field);
  };
  const raw = (key: string) => (data[key] ?? "").trim();
  const placeDate = [raw("place"), raw("date")].filter(Boolean).join(", ");
  const lines: string[] = [];
  if (template.id === "wezwanie-do-zaplaty") {
    lines.push(
      v("creditor"),
      "",
      v("debtor"),
      "",
      placeDate || v("date"),
      "",
      "WEZWANIE DO ZAPŁATY",
      "",
      "Wzywam do zapłaty wymagalnych należności z tytułu faktur:",
      v("invoicesList"),
      "",
      `Łączna kwota do zapłaty: ${v("totalAmount")}.`,
      "Do kwoty należności głównej doliczane są odsetki ustawowe za opóźnienie, liczone od dnia następującego po terminie płatności każdej faktury do dnia zapłaty.",
      `Zapłaty należy dokonać na rachunek: ${v("bankAccount")}, w terminie ${raw("additionalDays") ? `${raw("additionalDays")} dni` : "7 dni"} od doręczenia niniejszego wezwania.`,
      "W przypadku braku zapłaty w powyższym terminie sprawa zostanie skierowana na drogę postępowania sądowego bez dodatkowego wezwania, co narazi Państwa na koszty procesu.",
      "",
      DOCUMENT_TEMPLATE_CLAUSE,
    );
  } else if (template.id === "pismo-przewodnie") {
    lines.push(
      v("sender"),
      "",
      v("recipient"),
      "",
      placeDate || v("date"),
      "",
      `Sprawa: ${v("subject")}`,
      "",
      v("bodyText"),
    );
    if (raw("attachments")) {
      lines.push("", "Załączniki:", raw("attachments"));
    }
    lines.push("", DOCUMENT_TEMPLATE_CLAUSE);
  } else if (template.id === "protokol-zdawczo-odbiorczy") {
    lines.push(
      "PROTOKÓŁ ZDAWCZO-ODBIORCZY",
      "(wzór roboczy)",
      "",
      placeDate || v("date"),
      "",
      `Przekazujący: ${v("partyA")}`,
      `Przejmujący: ${v("partyB")}`,
    );
    if (raw("contractRef")) {
      lines.push(`Podstawa przekazania: ${raw("contractRef")}`);
    }
    lines.push(
      "",
      "Przedmiot przekazania:",
      v("items"),
      "",
      `Stan przy przekazaniu: ${raw("condition") || "bez uwag"}.`,
      "Strony potwierdzają, że przekazanie nastąpiło w stanie opisanym powyżej.",
      "",
      "Podpisy:",
      "Przekazujący: ……………………………   Przejmujący: ……………………………",
      "",
      DOCUMENT_TEMPLATE_CLAUSE,
    );
  } else {
    throw new Error(`Wzór nie ma renderera: ${template.id}`);
  }
  return lines.join("\n");
}

/**
 * Render a document from a template. Unlike the contracts registry
 * renderer, missing data does not block the draft: it stays visible
 * as an explicit placeholder and is listed in missingFields. Nothing
 * is ever invented to fill a gap.
 */
export function renderDocumentTemplate(input: {
  templateId: string;
  data: Readonly<Record<string, string>>;
}): RenderedDocument {
  const template = documentTemplateById(input.templateId);
  if (!template) throw new Error(`Nieznany wzór dokumentu: ${input.templateId}`);
  if (template.status !== "available" || template.externalModule) {
    throw new Error(`Wzór nie jest dostępny do generowania: ${template.id}`);
  }
  const missingFields = template.fields.filter(
    (field) => field.required && !(input.data[field.key] ?? "").trim(),
  );
  const body = template.contractType
    ? renderContractDocument(template, input.data)
    : renderLetterDocument(template, input.data);
  return {
    templateId: template.id,
    title: template.title,
    body,
    missingFields,
    filename: `${template.id}.html`,
  };
}
