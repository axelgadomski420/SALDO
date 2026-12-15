/**
 * Czat sterujący SALDO przez mózg CORE (PROGRAM PRODUKCYJNY,
 * migracja 0059, docs/PRODUCTION_PROGRAM.md).
 *
 * Zasady warstwy (kontrakt okna rozmowy):
 *  - klasyfikacja polecenia jest deterministyczna (reguły słów
 *    kluczowych z dowodami dopasowań, jak klasyfikator spraw) —
 *    żaden model językowy nie decyduje, co jest pytaniem, a co akcją;
 *  - zapytanie tylko-do-odczytu odpowiada wprost, ale WYŁĄCZNIE
 *    liczbami i pozycjami z danych SALDO przekazanych przez serwer —
 *    kompozycja odpowiedzi poniżej składa zdania z tych wierszy,
 *    nie ma gotowych odpowiedzi na pytania o stan organizacji;
 *  - polecenie akcji NIGDY nie wykonuje akcji: trafia do mózgu CORE
 *    jako zadanie, a jego wynik wraca jako propozycja do kolejki
 *    akceptacji; bez skonfigurowanego CORE akcje są niedostępne
 *    z jawnym powodem, a zapytania działają lokalnie;
 *  - okno nie wysyła niczego podczas pisania: wysyłka następuje
 *    wyłącznie jawnym przyciskiem/Enterem po stronie klienta.
 */
import type { DayBriefItem } from "./dayBrief.ts";

export type ChatReadQuery =
  | "approvals"
  | "overdue"
  | "deadlines"
  | "forecast"
  | "cases"
  | "focus";

export type ChatIntent =
  | { readonly kind: "read"; readonly query: ChatReadQuery; readonly evidence: readonly string[] }
  | { readonly kind: "action"; readonly evidence: readonly string[] }
  | { readonly kind: "unknown"; readonly evidence: readonly string[] };

function normalize(text: string): string {
  return ` ${text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l")} `;
}

interface ReadRule {
  readonly query: ChatReadQuery;
  readonly keywords: readonly string[];
}

const READ_RULES: readonly ReadRule[] = [
  {
    query: "approvals",
    keywords: [
      "co czeka na akceptacje",
      "co czeka na akceptację",
      "oczekujace akceptacje",
      "oczekujące akceptacje",
      "kolejka akceptacji",
      "kolejka zatwierdzen",
      "co mam zatwierdzic",
      "co mam zatwierdzić",
      "ile akceptacji",
      "akceptacje",
      "akceptacji",
    ],
  },
  {
    query: "overdue",
    keywords: [
      "zaleglosci",
      "zaległości",
      "przeterminowane",
      "kto mi zalega",
      "niezaplacone faktury",
      "niezapłacone faktury",
      "zalega",
      "windykacj",
    ],
  },
  {
    query: "deadlines",
    keywords: [
      "terminy",
      "terminow",
      "terminów",
      "najblizsze terminy",
      "najbliższe terminy",
      "co mam zlozyc",
      "co mam złożyć",
      "deadline",
    ],
  },
  {
    query: "forecast",
    keywords: [
      "prognoz",
      "saldo konta",
      "ile mam pieniedzy",
      "ile mam pieniędzy",
      "plynnosc",
      "płynność",
      "stan konta",
      "cashflow",
      "cash flow",
    ],
  },
  {
    query: "cases",
    keywords: [
      "aktywne sprawy",
      "moje sprawy",
      "jakie sprawy",
      "otwarte sprawy",
      "sprawy w toku",
    ],
  },
  {
    query: "focus",
    keywords: [
      "co dzis",
      "co dziś",
      "co najwazniejsze",
      "co najważniejsze",
      "co mam dzis zrobic",
      "co mam dziś zrobić",
      "dzien w saldo",
      "dzień w saldo",
    ],
  },
];

const ACTION_KEYWORDS: readonly string[] = [
  "wystaw fakture",
  "wystaw fakturę",
  "wystaw ",
  "zamknij miesiac",
  "zamknij miesiąc",
  "zamknij okres",
  "utworz sprawe",
  "utwórz sprawę",
  "zaloz sprawe",
  "założ sprawę",
  "dodaj zadanie",
  "przypomnij klient",
  "wyslij przypomnienie",
  "wyślij przypomnienie",
  "przygotuj ",
  "sprawdz firme",
  "sprawdź firmę",
  "zbadaj ",
  "przeanalizuj ",
];

/**
 * Klasyfikacja polecenia czatu. Kolejność jest decyzją produktową:
 * najpierw pytania tylko-do-odczytu (bezpieczne, odpowiadane z
 * danych), potem czasowniki akcji (propozycja, nigdy wykonanie),
 * na końcu uczciwe „nie rozpoznano” z dowodem pustym.
 */
export function classifyChatCommand(rawText: string): ChatIntent {
  const text = normalize(rawText);
  let best: { query: ChatReadQuery; evidence: string[] } | null = null;
  for (const rule of READ_RULES) {
    const evidence = rule.keywords.filter((keyword) =>
      text.includes(` ${keyword}`) || text.includes(keyword),
    );
    if (evidence.length > 0 && (!best || evidence.length > best.evidence.length)) {
      best = { query: rule.query, evidence };
    }
  }
  if (best) return { kind: "read", query: best.query, evidence: best.evidence };
  const actionEvidence = ACTION_KEYWORDS.filter((keyword) =>
    text.includes(keyword),
  );
  if (actionEvidence.length > 0) {
    return { kind: "action", evidence: actionEvidence };
  }
  return { kind: "unknown", evidence: [] };
}

/* ------------------------- tryb Spokój ------------------------- */

/**
 * Tryb Spokój pokazuje DOKŁADNIE JEDNĄ główną rzecz: pierwszą
 * pozycję briefu dnia (reguły priorytetu z dayBrief.ts rozstrzygają,
 * która to jest). Brak pozycji = stan spokoju, nie lista zastępcza.
 */
export function pickFocusItem(
  items: readonly DayBriefItem[],
): DayBriefItem | null {
  return items[0] ?? null;
}

/* ------------------- kompozycja odpowiedzi ------------------- */

export interface ChatApprovalFigure {
  readonly title: string;
  readonly source: string;
  readonly state: string;
}

export interface ChatOverdueFigure {
  readonly count: number;
  readonly totalOpenMinor: number;
}

export interface ChatDeadlineFigure {
  readonly title: string;
  readonly dueDate: string;
  readonly kind: string;
  readonly caseNumber: string;
}

export interface ChatForecastFigure {
  readonly startingKnown: boolean;
  readonly freeCashMinor: number | null;
  readonly baseEndingMinor: number | null;
  readonly firstNegativeDate: string | null;
}

export interface ChatCaseFigure {
  readonly number: string;
  readonly title: string;
  readonly status: string;
}

export interface ChatReadFigures {
  readonly approvals: readonly ChatApprovalFigure[];
  readonly overdue: ChatOverdueFigure;
  readonly deadlines: readonly ChatDeadlineFigure[];
  readonly forecast: ChatForecastFigure | null;
  readonly cases: readonly ChatCaseFigure[];
  readonly focus: DayBriefItem | null;
}

function zl(minor: number): string {
  return new Intl.NumberFormat("pl-PL", {
    style: "currency",
    currency: "PLN",
  }).format(minor / 100);
}

const MAX_LISTED = 5;

/**
 * Odpowiedź na zapytanie tylko-do-odczytu, składana wyłącznie z
 * przekazanych figur (wierszy z bazy SALDO). Pusty stan jest mówiony
 * wprost; liczby pochodzą z figur, nie z tekstu użytkownika.
 */
export function composeReadAnswer(
  query: ChatReadQuery,
  figures: ChatReadFigures,
): string {
  switch (query) {
    case "approvals": {
      if (figures.approvals.length === 0) {
        return "Kolejka akceptacji jest pusta — nic nie czeka na Twoją decyzję.";
      }
      const lines = [
        `Na akceptację czeka pozycji: ${figures.approvals.length}.`,
        ...figures.approvals
          .slice(0, MAX_LISTED)
          .map((item) => `• ${item.title} (${item.source} · ${item.state})`),
      ];
      if (figures.approvals.length > MAX_LISTED) {
        lines.push(`…i jeszcze ${figures.approvals.length - MAX_LISTED} w kolejce akceptacji.`);
      }
      lines.push("Decyzję podejmujesz w kolejce akceptacji — czat niczego nie zatwierdza.");
      return lines.join("\n");
    }
    case "overdue": {
      if (figures.overdue.count === 0 || figures.overdue.totalOpenMinor <= 0) {
        return "Brak przeterminowanych należności — wszystkie faktury sprzedaży są opłacone albo nieprzekroczone terminem.";
      }
      return [
        `Przeterminowane należności: ${figures.overdue.count}, otwarte saldo po terminie: ${zl(figures.overdue.totalOpenMinor)}.`,
        "Szczegóły i kroki windykacji znajdziesz w module Windykacja.",
      ].join("\n");
    }
    case "deadlines": {
      if (figures.deadlines.length === 0) {
        return "Brak otwartych terminów w sprawach tej organizacji.";
      }
      const lines = ["Najbliższe otwarte terminy:"];
      for (const deadline of figures.deadlines.slice(0, MAX_LISTED)) {
        lines.push(
          `• ${deadline.dueDate} — ${deadline.caseNumber}: ${deadline.title} (rodzaj: ${deadline.kind})`,
        );
      }
      return lines.join("\n");
    }
    case "forecast": {
      const forecast = figures.forecast;
      if (!forecast || !forecast.startingKnown) {
        return "Prognoza płynności nie ma jeszcze salda początkowego — wgraj wyciąg albo podłącz bank, aby Twin mógł liczyć z prawdziwych danych.";
      }
      const lines = [
        `Wolne środki dziś: ${zl(forecast.freeCashMinor ?? 0)}. Prognoza bazowa na koniec horyzontu: ${forecast.baseEndingMinor === null ? "brak danych" : zl(forecast.baseEndingMinor)}.`,
      ];
      if (forecast.firstNegativeDate) {
        lines.push(`Uwaga: pierwsze ujemne saldo w prognozie bazowej: ${forecast.firstNegativeDate}.`);
      }
      lines.push("Pełna prognoza: ekran Future (Digital Twin).");
      return lines.join("\n");
    }
    case "cases": {
      if (figures.cases.length === 0) {
        return "Brak aktywnych spraw w tej organizacji.";
      }
      const lines = [`Aktywne sprawy: ${figures.cases.length}.`];
      for (const item of figures.cases.slice(0, MAX_LISTED)) {
        lines.push(`• ${item.number}: ${item.title} (${item.status})`);
      }
      return lines.join("\n");
    }
    case "focus": {
      if (!figures.focus) {
        return "Dziś bez pilnych pozycji: brak terminów ustawowych, oczekujących akceptacji, ryzyka płynności i przeterminowanych należności.";
      }
      return `Najważniejsze dziś: ${figures.focus.titlePl}. ${figures.focus.detailPl} (źródło: ${figures.focus.sourcePl}).`;
    }
  }
}

/* --------------------- szybkie polecenia --------------------- */

export interface ChatQuickCommand {
  readonly id: string;
  readonly labelPl: string;
  /** Tekst pytania wstawiany do okna — pytanie, nigdy odpowiedź. */
  readonly text: string;
}

/** Przyciski-skróty prowadzą do PYTAŃ, nie do gotowych odpowiedzi. */
export const CHAT_QUICK_COMMANDS: readonly ChatQuickCommand[] = [
  { id: "focus", labelPl: "Co dziś najważniejsze?", text: "Co mam dziś zrobić?" },
  { id: "approvals", labelPl: "Co czeka na akceptację?", text: "Co czeka na akceptację?" },
  { id: "overdue", labelPl: "Pokaż zaległości", text: "Pokaż zaległości" },
  { id: "deadlines", labelPl: "Najbliższe terminy", text: "Jakie są najbliższe terminy?" },
  { id: "forecast", labelPl: "Jak wygląda płynność?", text: "Jak wygląda płynność?" },
] as const;
