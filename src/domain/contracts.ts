/**
 * CONTRACT INTELLIGENCE domain: contract registry types, versioned
 * draft templates, deterministic risk analysis with a quote and
 * paragraph from the document itself, notice deadlines and contract
 * obligations. Templates are drafts for lawyer verification, never a
 * substitute for legal advice. Risk rules only report what the text
 * actually contains; a missing protective clause is an observation,
 * not a claim about the document. Sources: docs/CONTRACTS.md.
 */

export const CONTRACT_TYPES = [
  "lease",
  "sale",
  "loan",
  "employment",
  "mandate",
  "specific-task",
  "b2b",
  "commercial",
  "leasing",
  "nda",
  "power-of-attorney",
  "annex",
  "termination",
] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const CONTRACT_TYPE_LABELS_PL: Record<ContractType, string> = {
  lease: "Umowa najmu",
  sale: "Umowa kupna-sprzedaży",
  loan: "Umowa pożyczki",
  employment: "Umowa o pracę",
  mandate: "Umowa zlecenia",
  "specific-task": "Umowa o dzieło",
  b2b: "Umowa B2B",
  commercial: "Umowa handlowa",
  leasing: "Umowa leasingu",
  nda: "Umowa o zachowaniu poufności (NDA)",
  "power-of-attorney": "Pełnomocnictwo",
  annex: "Aneks",
  termination: "Wypowiedzenie",
};

export const CONTRACT_STATUSES = [
  "draft",
  "negotiation",
  "accepted",
  "signed",
  "active",
  "expiring",
  "terminated",
  "archived",
] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const CONTRACT_STATUS_LABELS_PL: Record<ContractStatus, string> = {
  draft: "szkic",
  negotiation: "negocjacje",
  accepted: "zaakceptowana",
  signed: "podpisana",
  active: "aktywna",
  expiring: "wygasa",
  terminated: "rozwiązana",
  archived: "zarchiwizowana",
};

/** Allowed lifecycle transitions; signing requires evidence (service). */
export const CONTRACT_TRANSITIONS: Record<ContractStatus, readonly ContractStatus[]> = {
  draft: ["negotiation", "accepted", "archived"],
  negotiation: ["draft", "accepted", "archived"],
  accepted: ["signed", "negotiation", "archived"],
  signed: ["active", "terminated"],
  active: ["expiring", "terminated"],
  expiring: ["active", "terminated"],
  terminated: ["archived"],
  archived: [],
};

export function canTransition(from: ContractStatus, to: ContractStatus): boolean {
  return CONTRACT_TRANSITIONS[from].includes(to);
}

/* ------------------------------- templates ------------------------------ */

export interface ContractTemplateField {
  readonly key: string;
  readonly labelPl: string;
  readonly required: boolean;
}

export interface ContractTemplate {
  readonly id: string;
  readonly type: ContractType;
  readonly version: number;
  readonly legalBasis: string;
  readonly fields: readonly ContractTemplateField[];
  readonly clauses: readonly string[];
}

const BASE_FIELDS: readonly ContractTemplateField[] = [
  { key: "partyA", labelPl: "Strona A (nazwa i dane)", required: true },
  { key: "partyB", labelPl: "Strona B (nazwa i dane)", required: true },
  { key: "subject", labelPl: "Przedmiot umowy", required: true },
  { key: "value", labelPl: "Wartość / wynagrodzenie", required: true },
  { key: "startDate", labelPl: "Data rozpoczęcia", required: true },
  { key: "endDate", labelPl: "Data zakończenia", required: false },
  { key: "noticeDays", labelPl: "Okres wypowiedzenia (dni)", required: false },
  { key: "paymentTerms", labelPl: "Warunki płatności", required: false },
  { key: "penalty", labelPl: "Kara umowna (opcjonalnie)", required: false },
  { key: "extra", labelPl: "Postanowienia dodatkowe", required: false },
];

function template(
  type: ContractType,
  legalBasis: string,
  clauses: readonly string[],
): ContractTemplate {
  return {
    id: `tpl-${type}`,
    type,
    version: 1,
    legalBasis,
    fields: BASE_FIELDS,
    clauses,
  };
}

export const CONTRACT_TEMPLATES: readonly ContractTemplate[] = [
  template("lease", "art. 659–692 KC; ustawa o ochronie praw lokatorów (kaucja art. 6, wypowiedzenie art. 11, podwyżka czynszu art. 8a)", [
    "Wynajmujący oddaje Najemcy do używania przedmiot najmu określony w § 1, a Najemca zobowiązuje się płacić czynsz w wysokości i terminach określonych w § 3.",
    "Kaucja, jeżeli została zastrzeżona, podlega zwrotowi w terminie miesiąca od opróżnienia lokalu, po potrąceniu należności wynajmującego (art. 6 ust. 4 ustawy o ochronie praw lokatorów).",
    "Wypowiedzenie umowy wymaga formy pisemnej i wskazania przyczyny w zakresie wymaganym przepisami o ochronie praw lokatorów.",
  ]),
  template("sale", "art. 535–602 KC (sprzedaż, rękojmia za wady)", [
    "Sprzedawca przenosi na Kupującego własność rzeczy określonej w § 1, a Kupujący zobowiązuje się zapłacić cenę określoną w § 3.",
    "Sprzedawca odpowiada z tytułu rękojmi za wady fizyczne i prawne rzeczy na zasadach Kodeksu cywilnego.",
  ]),
  template("loan", "art. 720–724 KC (pożyczka; zwrot po wypowiedzeniu art. 723 KC)", [
    "Pożyczkodawca przenosi na własność Pożyczkobiorcy kwotę określoną w § 3, a Pożyczkobiorca zobowiązuje się zwrócić tę samą kwotę w terminie określonym w umowie.",
    "Jeżeli termin zwrotu nie jest oznaczony, dłużnik obowiązany jest zwrócić pożyczkę w ciągu sześciu tygodni po wypowiedzeniu przez dającego pożyczkę (art. 723 KC).",
  ]),
  template("employment", "art. 22, 25, 29 KP (treść umowy o pracę); zakaz konkurencji art. 101¹–101⁴ KP", [
    "Pracodawca zatrudnia Pracownika na stanowisku i w wymiarze określonym w § 1, a Pracownik zobowiązuje się do wykonywania pracy pod kierownictwem Pracodawcy.",
    "Wynagrodzenie, miejsce pracy i dzień rozpoczęcia pracy określają postanowienia § 3. Umowa określa strony, rodzaj umowy i datę jej zawarcia (art. 29 KP).",
  ]),
  template("mandate", "art. 734–751 KC (zlecenie; wypowiedzenie art. 746 KC)", [
    "Zleceniobiorca zobowiązuje się wykonać czynności określone w § 1 ze starannością wymaganą przy czynnościach tego rodzaju.",
    "Każda ze stron może wypowiedzieć umowę w każdym czasie na zasadach art. 746 KC, z rozliczeniem dotychczasowych czynności.",
  ]),
  template("specific-task", "art. 627–646 KC (dzieło — zobowiązanie rezultatu)", [
    "Wykonawca zobowiązuje się wykonać dzieło określone w § 1 i oddać je Zamawiającemu, a Zamawiający zobowiązuje się odebrać dzieło i zapłacić wynagrodzenie z § 3.",
    "Zamawiającemu przysługują uprawnienia z tytułu rękojmi za wady dzieła na zasadach Kodeksu cywilnego.",
  ]),
  template("b2b", "art. 353¹ KC (swoboda umów); art. 750 KC odpowiednio do usług", [
    "Wykonawca, jako niezależny przedsiębiorca, zobowiązuje się świadczyć usługi określone w § 1, a Zamawiający zobowiązuje się płacić wynagrodzenie z § 3.",
    "Strony potwierdzają, że współpraca nie ma cech stosunku pracy; Wykonawca organizuje pracę samodzielnie i ponosi ryzyko gospodarcze.",
  ]),
  template("commercial", "art. 353¹ KC; ustawa o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych", [
    "Strony zobowiązują się do współpracy handlowej w zakresie określonym w § 1 na warunkach niniejszej umowy.",
    "Terminy płatności określają postanowienia § 3; za opóźnienie przysługują odsetki na zasadach ustawowych.",
  ]),
  template("leasing", "art. 709¹–709¹⁸ KC (leasing)", [
    "Finansujący zobowiązuje się nabyć rzecz określoną w § 1 i oddać ją Korzystającemu do używania, a Korzystający zobowiązuje się płacić raty leasingowe z § 3.",
    "Korzystający ponosi koszty utrzymania rzeczy i ubezpieczenia w zakresie określonym w umowie.",
  ]),
  template("nda", "art. 353¹ KC; ustawa o zwalczaniu nieuczciwej konkurencji (tajemnica przedsiębiorstwa)", [
    "Strony zobowiązują się zachować w poufności informacje poufne drugiej strony ujawnione w związku ze współpracą określoną w § 1.",
    "Obowiązek poufności nie dotyczy informacji powszechnie znanych ani ujawnianych na podstawie przepisów prawa lub orzeczenia organu.",
  ]),
  template("power-of-attorney", "art. 98–109 KC (pełnomocnictwo)", [
    "Mocodawca udziela Pełnomocnikowi pełnomocnictwa do czynności określonych w § 1, w zakresie i na czas określony w niniejszym dokumencie.",
    "Pełnomocnictwo może zostać odwołane w każdym czasie, chyba że z treści stosunku prawnego wynika co innego (art. 101 KC).",
  ]),
  template("annex", "art. 77 KC (forma zmiany umowy)", [
    "Strony zgodnie zmieniają umowę wskazaną w § 1 w zakresie określonym w niniejszym aneksie; pozostałe postanowienia pozostają bez zmian.",
    "Aneks wchodzi w życie z dniem podpisania przez obie strony, chyba że strony postanowią inaczej.",
  ]),
  template("termination", "art. 77 KC; przepisy szczególne dla rodzaju umowy", [
    "Strona składająca oświadczenie wypowiada umowę wskazaną w § 1 z zachowaniem okresu wypowiedzenia określonego w umowie i przepisach.",
    "Strony rozliczą świadczenia spełnione do dnia rozwiązania umowy w terminie określonym w § 3.",
  ]),
];

export function templateForType(type: ContractType): ContractTemplate {
  const found = CONTRACT_TEMPLATES.find((item) => item.type === type);
  if (!found) throw new Error(`Brak szablonu dla typu umowy: ${type}`);
  return found;
}

export interface TemplateRenderInput {
  readonly type: ContractType;
  readonly data: Readonly<Record<string, string>>;
}

export interface TemplateRenderResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly body: string;
  readonly templateId: string;
  readonly templateVersion: number;
}

/**
 * Render a draft contract from a versioned template. Missing required
 * data is an explicit error list — the generator never invents party
 * data, amounts or dates.
 */
export function renderContractTemplate(
  input: TemplateRenderInput,
): TemplateRenderResult {
  const tpl = templateForType(input.type);
  const errors: string[] = [];
  for (const field of tpl.fields) {
    if (field.required && !(input.data[field.key] ?? "").trim()) {
      errors.push(`Brak wymaganego pola: ${field.labelPl}.`);
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors, body: "", templateId: tpl.id, templateVersion: tpl.version };
  }
  const d = (key: string) => (input.data[key] ?? "").trim();
  const lines: string[] = [
    CONTRACT_TYPE_LABELS_PL[input.type].toUpperCase(),
    "(szkic do weryfikacji prawnika)",
    "",
    `Strona A: ${d("partyA")}`,
    `Strona B: ${d("partyB")}`,
    "",
    "§ 1. Przedmiot umowy",
    d("subject"),
    "",
    "§ 2. Postanowienia podstawowe",
    ...tpl.clauses,
    "",
    "§ 3. Wartość i płatności",
    `Wartość / wynagrodzenie: ${d("value")}.`,
  ];
  if (d("paymentTerms")) lines.push(`Warunki płatności: ${d("paymentTerms")}.`);
  lines.push("", "§ 4. Czas obowiązywania i wypowiedzenie");
  lines.push(
    `Umowa obowiązuje od ${d("startDate")}${d("endDate") ? ` do ${d("endDate")}` : " na czas nieokreślony"}.`,
  );
  if (d("noticeDays")) {
    lines.push(`Okres wypowiedzenia wynosi ${d("noticeDays")} dni.`);
  }
  let paragraph = 5;
  if (d("penalty")) {
    lines.push(
      "",
      `§ ${paragraph}. Kara umowna`,
      `Za niewykonanie lub nienależyte wykonanie zobowiązania niepieniężnego strona zobowiązana zapłaci karę umowną: ${d("penalty")} (art. 483 KC).`,
    );
    paragraph += 1;
  }
  if (d("extra")) {
    lines.push("", `§ ${paragraph}. Postanowienia dodatkowe`, d("extra"));
    paragraph += 1;
  }
  lines.push(
    "",
    `§ ${paragraph}. Postanowienia końcowe`,
    "Zmiany umowy wymagają formy pisemnej pod rygorem nieważności, jeżeli przepisy lub umowa tak stanowią. W sprawach nieuregulowanych stosuje się przepisy prawa polskiego.",
    `Podstawa prawna szablonu: ${tpl.legalBasis}.`,
  );
  return {
    ok: true,
    errors: [],
    body: lines.join("\n"),
    templateId: tpl.id,
    templateVersion: tpl.version,
  };
}

/* ----------------------------- risk analysis ---------------------------- */

export type RiskLevel = "high" | "medium" | "low" | "observation";

export interface ContractRisk {
  readonly code: string;
  readonly level: RiskLevel;
  readonly title: string;
  /** Exact fragment of the document; empty only for observations. */
  readonly quote: string;
  readonly paragraph: string | null;
  readonly recommendation: string;
  readonly legalBasis: string;
}

interface RiskRule {
  readonly code: string;
  readonly level: RiskLevel;
  readonly title: string;
  readonly pattern: RegExp;
  readonly recommendation: string;
  readonly legalBasis: string;
}

const RISK_RULES: readonly RiskRule[] = [
  {
    code: "contractual-penalty",
    level: "high",
    title: "Kara umowna",
    pattern: /kar[ayę]\s+umown/i,
    recommendation:
      "Sprawdź wysokość kary względem wartości umowy; rażąco wygórowana kara może zostać zmniejszona przez sąd (art. 484 § 2 KC), ale spór kosztuje. Kara za zobowiązanie pieniężne jest co do zasady niedopuszczalna.",
    legalBasis: "art. 483–484 KC",
  },
  {
    code: "auto-renewal",
    level: "medium",
    title: "Automatyczne przedłużenie umowy",
    pattern: /automatyczn\w+\s+przedłuż|przedłuża\s+się\s+automatycznie|milczące\s+przedłużenie/i,
    recommendation:
      "Ustaw alert przed terminem wypowiedzenia, aby umowa nie przedłużyła się bez decyzji. W umowach konsumenckich klauzula może być niedozwolona.",
    legalBasis: "art. 385¹ i art. 385³ KC; rejestr klauzul niedozwolonych UOKiK",
  },
  {
    code: "indexation",
    level: "low",
    title: "Klauzula waloryzacyjna",
    pattern: /waloryz/i,
    recommendation:
      "Sprawdź wskaźnik, datę waloryzacji i limit podwyżki; uwzględnij wzrost w prognozie płatności cyklicznych.",
    legalBasis: "art. 358¹ KC; art. 8a ustawy o ochronie praw lokatorów (najem)",
  },
  {
    code: "non-compete",
    level: "high",
    title: "Zakaz konkurencji",
    pattern: /zakaz\w*\s+konkurencji|działalnoś\w+\s+konkurencyjn/i,
    recommendation:
      "Sprawdź zakres, czas i terytorium zakazu oraz wynagrodzenie/odszkodowanie. Po ustaniu zatrudnienia zakaz wymaga odrębnej umowy i odszkodowania min. 25% wynagrodzenia.",
    legalBasis: "art. 101¹–101⁴ KP; art. 353¹ KC (B2B/zlecenie)",
  },
  {
    code: "liability-exclusion",
    level: "high",
    title: "Wyłączenie lub ograniczenie odpowiedzialności",
    pattern: /nie\s+ponosi\s+odpowiedzialności|wyłącza\s+się\s+odpowiedzialność|odpowiedzialność\s+ograniczona\s+do/i,
    recommendation:
      "Sprawdź, czy ograniczenie nie wyłącza odpowiedzialności za szkodę wyrządzoną umyślnie (nieważne) ani za niewykonanie zobowiązania wobec konsumenta.",
    legalBasis: "art. 473 § 2 KC; art. 385³ KC",
  },
  {
    code: "payment-terms",
    level: "medium",
    title: "Termin płatności i odsetki",
    pattern: /termin\w*\s+płatności|płatne\s+w\s+terminie|odsetki\s+za\s+opóźnienie/i,
    recommendation:
      "Zweryfikuj termin płatności względem limitów transakcji handlowych i wpisz płatności cykliczne do prognozy płynności.",
    legalBasis: "art. 481 KC; ustawa o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych",
  },
  {
    code: "gdpr-processing",
    level: "medium",
    title: "Powierzenie przetwarzania danych (RODO)",
    pattern: /powierzeni\w+\s+przetwarzania|przetwarzani\w+\s+danych\s+osobowych|administrator\w*\s+danych/i,
    recommendation:
      "Umowa powierzenia musi określać przedmiot, czas, charakter i cel przetwarzania oraz obowiązki procesora; sprawdź podprocesorów i transfery poza EOG.",
    legalBasis: "art. 28 RODO",
  },
  {
    code: "jurisdiction",
    level: "medium",
    title: "Właściwość sądu / jurysdykcja",
    pattern: /sąd\w*\s+właściw|jurysdykcj|prawo\s+właściwe/i,
    recommendation:
      "Sprawdź, czy sąd właściwy nie utrudnia dochodzenia praw; w umowach konsumenckich narzucenie sądu może być klauzulą niedozwoloną.",
    legalBasis: "art. 385³ KC; art. 46 KPC (umowa prorogacyjna)",
  },
  {
    code: "unilateral-change",
    level: "high",
    title: "Jednostronna zmiana umowy",
    pattern: /jednostronn\w+\s+zmian|zastrzega\s+sobie\s+prawo\s+do\s+zmiany|może\s+zmienić\s+(warunki|regulamin|cennik)/i,
    recommendation:
      "Jednostronna zmiana bez ważnej przyczyny i prawa odstąpienia jest typową klauzulą niedozwoloną w umowach konsumenckich; negocjuj przyczyny i wypowiedzenie.",
    legalBasis: "art. 385¹ i art. 385³ KC; rejestr klauzul niedozwolonych UOKiK",
  },
  {
    code: "confidentiality-penalty",
    level: "medium",
    title: "Poufność z sankcją",
    pattern: /poufnoś|tajemnic\w+\s+przedsiębiorstwa/i,
    recommendation:
      "Sprawdź definicję informacji poufnych, wyjątki (informacje publiczne, obowiązek prawny) i czas obowiązywania po zakończeniu umowy.",
    legalBasis: "ustawa o zwalczaniu nieuczciwej konkurencji; art. 353¹ KC",
  },
];

const PROTECTIVE_CHECKS: readonly {
  code: string;
  title: string;
  pattern: RegExp;
  recommendation: string;
  legalBasis: string;
}[] = [
  {
    code: "missing-termination",
    title: "Brak klauzuli wypowiedzenia (obserwacja)",
    pattern: /wypowiedzeni|rozwiązani\w+\s+umowy|odstąpieni/i,
    recommendation:
      "W treści nie znaleziono zasad wypowiedzenia/rozwiązania. Sprawdź, czy przepisy szczególne wystarczą, albo dodaj klauzulę aneksem.",
    legalBasis: "art. 77 KC i przepisy szczególne dla rodzaju umowy",
  },
  {
    code: "missing-written-form",
    title: "Brak klauzuli formy pisemnej zmian (obserwacja)",
    pattern: /form\w+\s+pisemn/i,
    recommendation:
      "W treści nie znaleziono wymogu formy pisemnej zmian. Bez niego zmiany mogą być dokonywane ustnie, co utrudnia dowód.",
    legalBasis: "art. 77 KC",
  },
];

function paragraphAt(text: string, index: number): string | null {
  const before = text.slice(0, index);
  const matches = [...before.matchAll(/§\s*\d+[a-z]?(?:\s+ust\.\s*\d+)?/g)];
  const last = matches[matches.length - 1];
  return last ? last[0].replace(/\s+/g, " ") : null;
}

function quoteAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + length + 90);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

/**
 * Deterministic clause scan. Every finding quotes the exact fragment
 * and the nearest paragraph marker; nothing is inferred beyond the
 * text. Missing protective clauses are observations with no quote.
 */
export function analyzeContractRisks(body: string): ContractRisk[] {
  const text = body ?? "";
  const risks: ContractRisk[] = [];
  for (const rule of RISK_RULES) {
    // Prefer the operative sentence over a bare heading: score every
    // match by nearby amount/obligation words.
    const globalPattern = new RegExp(rule.pattern.source, "gi");
    let match: RegExpExecArray | null = null;
    let bestScore = -1;
    for (const candidate of text.matchAll(globalPattern)) {
      const window = text.slice(candidate.index, candidate.index + 80);
      const score =
        (/zł|%/i.test(window) ? 3 : 0) +
        (/zapłaci|zobowiąz|wynosi/i.test(window) ? 1 : 0) +
        (candidate[0].length > 12 ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        match = candidate as RegExpExecArray;
      }
    }
    if (!match) continue;
    risks.push({
      code: rule.code,
      level: rule.level,
      title: rule.title,
      quote: quoteAround(text, match.index, match[0].length),
      paragraph: paragraphAt(text, match.index),
      recommendation: rule.recommendation,
      legalBasis: rule.legalBasis,
    });
  }
  if (text.trim().length >= 200) {
    for (const check of PROTECTIVE_CHECKS) {
      if (check.pattern.test(text)) continue;
      risks.push({
        code: check.code,
        level: "observation",
        title: check.title,
        quote: "",
        paragraph: null,
        recommendation: check.recommendation,
        legalBasis: check.legalBasis,
      });
    }
  }
  const order: Record<RiskLevel, number> = {
    high: 0,
    medium: 1,
    low: 2,
    observation: 3,
  };
  return risks.sort((a, b) => order[a.level] - order[b.level]);
}

/* --------------------------- dates & obligations ------------------------ */

function parseDate(value: string): Date {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const parsed = parseDate(date);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return formatDate(parsed);
}

/** Last day to serve notice so the contract ends on endDate. */
export function noticeDeadline(
  endDate: string | null,
  noticePeriodDays: number | null,
): string | null {
  if (!endDate || noticePeriodDays === null) return null;
  return addDays(endDate, -noticePeriodDays);
}

export type ContractObligationKind = "payment" | "notice" | "expiry" | "review";

export interface ContractObligationDraft {
  readonly kind: ContractObligationKind;
  readonly title: string;
  readonly amountMinor: number | null;
  readonly currency: string;
  readonly dueDate: string;
  readonly recurrence: "monthly" | "quarterly" | "yearly" | null;
  readonly dedupeKey: string;
}

export interface ContractTerms {
  readonly id: string;
  readonly title: string;
  readonly status: ContractStatus;
  readonly endDate: string | null;
  readonly noticePeriodDays: number | null;
  readonly recurringAmountMinor: number | null;
  readonly recurringPeriod: "monthly" | "quarterly" | "yearly" | null;
  readonly paymentDay: number | null;
  readonly currency: string;
}

/**
 * Obligations derived deterministically from contract terms: notice
 * deadline, expiry, and the next recurring payment (the forecast
 * expands recurrences). Terminated/archived contracts produce none.
 */
export function contractObligations(
  contract: ContractTerms,
  asOf: string,
): ContractObligationDraft[] {
  if (contract.status === "terminated" || contract.status === "archived") {
    return [];
  }
  const drafts: ContractObligationDraft[] = [];
  const deadline = noticeDeadline(contract.endDate, contract.noticePeriodDays);
  if (deadline && deadline >= asOf) {
    drafts.push({
      kind: "notice",
      title: `Ostatni dzień wypowiedzenia: ${contract.title}`,
      amountMinor: null,
      currency: contract.currency,
      dueDate: deadline,
      recurrence: null,
      dedupeKey: `contract:${contract.id}:notice:${deadline}`,
    });
  }
  if (contract.endDate && contract.endDate >= asOf) {
    drafts.push({
      kind: "expiry",
      title: `Wygaśnięcie umowy: ${contract.title}`,
      amountMinor: null,
      currency: contract.currency,
      dueDate: contract.endDate,
      recurrence: null,
      dedupeKey: `contract:${contract.id}:expiry:${contract.endDate}`,
    });
  }
  if (
    contract.recurringAmountMinor !== null &&
    contract.recurringAmountMinor > 0 &&
    contract.recurringPeriod &&
    (contract.status === "signed" ||
      contract.status === "active" ||
      contract.status === "expiring")
  ) {
    const day = contract.paymentDay ?? 1;
    const base = parseDate(asOf);
    let due = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), day));
    if (formatDate(due) < asOf) {
      due = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, day));
    }
    const dueDate = formatDate(due);
    if (!contract.endDate || dueDate <= contract.endDate) {
      drafts.push({
        kind: "payment",
        title: `Płatność cykliczna z umowy: ${contract.title}`,
        amountMinor: contract.recurringAmountMinor,
        currency: contract.currency,
        dueDate,
        recurrence: contract.recurringPeriod,
        dedupeKey: `contract:${contract.id}:payment:${dueDate}`,
      });
    }
  }
  return drafts;
}

/** Expand a recurring obligation into forecast outflows within horizon. */
export function expandRecurringObligation(
  obligation: {
    dueDate: string;
    amountMinor: number;
    recurrence: "monthly" | "quarterly" | "yearly" | null;
    title: string;
  },
  asOf: string,
  horizonDays: number,
  endDate: string | null,
): { date: string; label: string; amountMinor: number }[] {
  const stepMonths =
    obligation.recurrence === "monthly"
      ? 1
      : obligation.recurrence === "quarterly"
        ? 3
        : obligation.recurrence === "yearly"
          ? 12
          : 0;
  const horizon = addDays(asOf, horizonDays);
  const out: { date: string; label: string; amountMinor: number }[] = [];
  let cursor = parseDate(obligation.dueDate);
  for (let i = 0; i < 40; i += 1) {
    const date = formatDate(cursor);
    if (date > horizon) break;
    if (endDate && date > endDate) break;
    if (date >= asOf) {
      out.push({ date, label: obligation.title, amountMinor: obligation.amountMinor });
    }
    if (stepMonths === 0) break;
    cursor = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + stepMonths, cursor.getUTCDate()),
    );
  }
  return out;
}

/* ------------------------------- SignProvider --------------------------- */

export interface SignProviderStatus {
  readonly provider: "autosignly";
  readonly status: "IMPLEMENTED_BUT_UNVERIFIED";
  readonly configured: boolean;
  readonly note: string;
}

/**
 * SALDO SIGN (Etap D): the AutoSignly adapter exists; without the
 * owner's keys it is explicitly not configured and signing is
 * recorded manually only with an evidence document. A contract is
 * never marked signed by a provider confirmation that did not
 * happen — signed only with the downloaded PDF and its Evidence ID.
 */
export function signProviderStatus(configured = false): SignProviderStatus {
  return {
    provider: "autosignly",
    status: "IMPLEMENTED_BUT_UNVERIFIED",
    configured,
    note: configured
      ? "Adapter AutoSignly (SALDO SIGN) jest skonfigurowany. Umowa staje się podpisana dopiero po pobraniu podpisanego PDF od dostawcy i zapisaniu go z Evidence ID."
      : "Adapter AutoSignly (SALDO SIGN) istnieje, ale nie jest skonfigurowany (brak kluczy AUTOSIGNLY_*). Podpis oznaczasz ręcznie, wyłącznie z dokumentem dowodowym (Evidence ID). SALDO nie oznacza umowy jako podpisanej bez potwierdzenia dostawcy albo dowodu.",
  };
}

export const CONTRACT_DISCLAIMER =
  "Szablony umów są szkicami do weryfikacji prawnika, a analiza ryzyk jest deterministycznym skanem klauzul z cytatami z dokumentu — nie jest poradą prawną ani reprezentacją.";
