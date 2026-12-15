/**
 * UDOSKONALONY SAMOUK (migracja 0061, docs/TUTORIAL.md).
 *
 * Dyrektywa właściciela 2026-12-15: samouk w aplikacji prowadzi
 * użytkownika KROK PO KROKU ludzkim językiem — od pierwszego logowania
 * do pierwszej wartości. To nie jest dokumentacja funkcji: każdy krok
 * ma jedno zdanie „co się stanie”, jedną akcję i link wprost do ekranu.
 * Instrukcja zadaniowa 1.17 (/help, src/domain/help.ts) pozostaje
 * katalogiem „jak zrobić X”; samouk jest drogą „od zera do wartości”
 * i jej nie dubluje.
 *
 * PRAWDA O POSTĘPIE: status kroku wykrywa serwer z prawdziwych danych
 * organizacji (src/server/tutorial/service.ts) — organizacja z NIP,
 * konto bankowe albo transakcje z wyciągu, pierwsza faktura, pierwsza
 * decyzja człowieka w kolejce PCAFE, terminy i alerty, eksport paczki
 * miesiąca zapisany w dzienniku audytu. W bazie trzymamy wyłącznie to,
 * czego z danych nie widać: kroki świadomie pominięte przez
 * użytkownika i odłożenie samouka na później (migracja 0061). Krok
 * wykonany naprawdę zawsze wygrywa z pominięciem.
 *
 * PRZEKAZ EKOSYSTEMU (dyrektywa właściciela 2026-12-15): sekcja
 * „Jesteś w ekosystemie” mówi wprost — CORE to podstawa i mózg, na
 * którym stoi SALDO (finanse i księgowość), Halo (głosowa sekretarka)
 * i kolejne aplikacje dokładane jak klocki; „mamy tu wszystko”.
 * Bez cen aplikacji poza SALDO i bez obietnic funkcji, których nie
 * ma: Halo istnieje jako zbudowana aplikacja, a jej rozmowy
 * telefoniczne czekają na mostek głosowy — tekst mówi to uczciwie.
 */

export const TUTORIAL_STEP_IDS = [
  "calm-home",
  "organization",
  "bank",
  "first-invoice",
  "first-approval",
  "deadlines",
  "month-package",
] as const;

export type TutorialStepId = (typeof TUTORIAL_STEP_IDS)[number];

export function isTutorialStepId(value: unknown): value is TutorialStepId {
  return (
    typeof value === "string" &&
    (TUTORIAL_STEP_IDS as readonly string[]).includes(value)
  );
}

export interface TutorialStep {
  readonly id: TutorialStepId;
  /** Ekran, do którego prowadzi jedyna akcja kroku. */
  readonly screenPath: string;
  readonly titlePl: string;
  readonly titleEn: string;
  /** Jedno zdanie prostym językiem: co się stanie, gdy zrobisz ten krok. */
  readonly outcomePl: string;
  readonly outcomeEn: string;
  /** Etykieta jedynej akcji kroku. */
  readonly actionPl: string;
  readonly actionEn: string;
}

export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    id: "calm-home",
    screenPath: "/home",
    titlePl: "Poznaj ekran Spokój",
    titleEn: "Meet the Calm screen",
    outcomePl:
      "Po zalogowaniu widzisz jedną linię z pieniędzmi Twojej firmy i jedną najważniejszą sprawę na dziś — reszta aplikacji spokojnie czeka pod przyciskiem „Więcej”.",
    outcomeEn:
      "After signing in you see one line with your company's money and the single most important thing for today — the rest of the app waits quietly behind the “More” button.",
    actionPl: "Zobacz ekran Spokój",
    actionEn: "See the Calm screen",
  },
  {
    id: "organization",
    screenPath: "/onboarding",
    titlePl: "Dodaj swoją firmę",
    titleEn: "Add your company",
    outcomePl:
      "Wpisz tylko NIP — SALDO samo pobierze nazwę i adres firmy z urzędowych rejestrów, a Ty jedynie sprawdzisz, czy wszystko się zgadza.",
    outcomeEn:
      "Type just the tax ID — SALDO fetches the company name and address from official registers by itself, and you only check that everything is right.",
    actionPl: "Dodaj firmę",
    actionEn: "Add the company",
  },
  {
    id: "bank",
    screenPath: "/banking",
    titlePl: "Podepnij bank albo wgraj wyciąg",
    titleEn: "Connect the bank or upload a statement",
    outcomePl:
      "SALDO zobaczy wpływy i wydatki firmy i samo zacznie układać je w obraz Twoich pieniędzy — połączenie z bankiem jest tylko do odczytu, SALDO nigdy nie rusza Twoich środków.",
    outcomeEn:
      "SALDO will see the company's income and spending and start arranging them into a picture of your money — the bank connection is read-only, SALDO never touches your funds.",
    actionPl: "Otwórz bankowość",
    actionEn: "Open banking",
  },
  {
    id: "first-invoice",
    screenPath: "/invoices",
    titlePl: "Wystaw pierwszą fakturę",
    titleEn: "Issue your first invoice",
    outcomePl:
      "Po wpisaniu NIP klienta formularz wypełni się sam danymi z jego karty — terminem płatności, walutą i adresem — a Ty tylko sprawdzisz i wyślesz.",
    outcomeEn:
      "After typing the client's tax ID the form fills itself in from their card — payment term, currency and address — and you only check and send.",
    actionPl: "Wystaw fakturę",
    actionEn: "Issue an invoice",
  },
  {
    id: "first-approval",
    screenPath: "/command",
    titlePl: "Zatwierdź pierwszą propozycję",
    titleEn: "Approve your first proposal",
    outcomePl:
      "Gdy SALDO coś przygotuje, pokaże Ci to w kolejce akceptacji — nic ważnego nie dzieje się bez Twojego „tak”, a każdą propozycję możesz też odrzucić.",
    outcomeEn:
      "When SALDO prepares something, it shows it to you in the approval queue — nothing important happens without your “yes”, and you can reject any proposal too.",
    actionPl: "Zobacz kolejkę akceptacji",
    actionEn: "See the approval queue",
  },
  {
    id: "deadlines",
    screenPath: "/taxes",
    titlePl: "Sprawdź terminy i alerty",
    titleEn: "Check deadlines and alerts",
    outcomePl:
      "Wszystkie terminy podatków i płatności stoją w jednym miejscu, a SALDO przypomni o nich, zanim zrobi się późno.",
    outcomeEn:
      "All tax and payment deadlines stand in one place, and SALDO will remind you about them before it gets late.",
    actionPl: "Zobacz terminy",
    actionEn: "See the deadlines",
  },
  {
    id: "month-package",
    screenPath: "/automation",
    titlePl: "Zamknij miesiąc jedną paczką",
    titleEn: "Close the month with one package",
    outcomePl:
      "Na koniec miesiąca pobierzesz jeden plik ze wszystkim, czego potrzebuje księgowość — fakturami, wyciągami i podsumowaniem podatków.",
    outcomeEn:
      "At the end of the month you download one file with everything accounting needs — invoices, statements and the tax summary.",
    actionPl: "Przygotuj paczkę miesiąca",
    actionEn: "Prepare the month package",
  },
];

/** Fakty o organizacji, z których serwer wykrywa wykonanie kroków. */
export interface TutorialFacts {
  /** Użytkownik ma organizację — ekran Spokój jest jego ekranem startowym. */
  readonly hasOrganization: boolean;
  /** Organizacja ma wpisany NIP (dane pobrane/dodane przy zakładaniu). */
  readonly organizationHasTaxId: boolean;
  /** Jest konto bankowe albo jakakolwiek transakcja z wyciągu/importu. */
  readonly hasBankData: boolean;
  /** Jest co najmniej jedna faktura sprzedaży (poza odrzuconymi). */
  readonly hasInvoice: boolean;
  /** Człowiek podjął co najmniej jedną decyzję w kolejce PCAFE. */
  readonly hasHumanDecision: boolean;
  /** Istnieją terminy podatkowe albo alerty organizacji. */
  readonly hasDeadlines: boolean;
  /** Paczka miesiąca została wyeksportowana (wpis w dzienniku audytu). */
  readonly hasMonthPackage: boolean;
}

export const EMPTY_TUTORIAL_FACTS: TutorialFacts = {
  hasOrganization: false,
  organizationHasTaxId: false,
  hasBankData: false,
  hasInvoice: false,
  hasHumanDecision: false,
  hasDeadlines: false,
  hasMonthPackage: false,
};

/** Który fakt wykrywa wykonanie kroku — jedna prawda dla serwera i testów. */
export const TUTORIAL_STEP_FACT: Readonly<Record<TutorialStepId, keyof TutorialFacts>> = {
  "calm-home": "hasOrganization",
  organization: "organizationHasTaxId",
  bank: "hasBankData",
  "first-invoice": "hasInvoice",
  "first-approval": "hasHumanDecision",
  deadlines: "hasDeadlines",
  "month-package": "hasMonthPackage",
};

export type TutorialStepStatus = "done" | "skipped" | "todo";

export interface TutorialStepState extends TutorialStep {
  readonly status: TutorialStepStatus;
}

export interface TutorialProgress {
  readonly steps: readonly TutorialStepState[];
  readonly doneCount: number;
  readonly skippedCount: number;
  /** Udział kroków wykonanych naprawdę (pominięte nie liczą się jako zrobione). */
  readonly percent: number;
  /** Pierwszy krok, który nie jest ani zrobiony, ani pominięty. */
  readonly nextStep: TutorialStepState | null;
  readonly complete: boolean;
}

/**
 * Czysta funkcja postępu: fakty z bazy + świadome pominięcia.
 * Krok zrobiony naprawdę wygrywa z pominięciem (jeśli użytkownik
 * pominął krok, a potem go jednak wykonał, liczy się jako zrobiony).
 */
export function tutorialProgress(
  facts: TutorialFacts,
  skippedSteps: readonly string[],
): TutorialProgress {
  const skipped = new Set(skippedSteps.filter(isTutorialStepId));
  const steps: TutorialStepState[] = TUTORIAL_STEPS.map((step) => {
    const done = facts[TUTORIAL_STEP_FACT[step.id]] === true;
    const status: TutorialStepStatus = done
      ? "done"
      : skipped.has(step.id)
        ? "skipped"
        : "todo";
    return { ...step, status };
  });
  const doneCount = steps.filter((s) => s.status === "done").length;
  const skippedCount = steps.filter((s) => s.status === "skipped").length;
  return {
    steps,
    doneCount,
    skippedCount,
    percent: Math.round((doneCount / steps.length) * 100),
    nextStep: steps.find((s) => s.status === "todo") ?? null,
    complete: doneCount + skippedCount === steps.length,
  };
}

/* --------------------- przekaz ekosystemu --------------------- */

export interface EcosystemApp {
  readonly name: string;
  readonly rolePl: string;
  readonly roleEn: string;
}

export const ECOSYSTEM_INTRO_PL =
  "SALDO nie działa samo. Stoi na mózgu CORE — tej samej podstawie, z której korzystają wszystkie aplikacje naszej rodziny. Dokładamy je jak klocki, a one dzielą jedną pamięć i jeden sposób myślenia: Ty tylko zatwierdzasz.";
export const ECOSYSTEM_INTRO_EN =
  "SALDO does not work alone. It stands on the CORE brain — the same foundation every app in our family uses. We add them like blocks, and they share one memory and one way of thinking: you only approve.";

export const ECOSYSTEM_APPS: readonly EcosystemApp[] = [
  {
    name: "CORE",
    rolePl:
      "Mózg całego ekosystemu: uczy się co godzinę, pamięta ludzi i sprawy, a każda aplikacja korzysta z tej samej wiedzy.",
    roleEn:
      "The brain of the whole ecosystem: it learns every hour, remembers people and matters, and every app uses the same knowledge.",
  },
  {
    name: "SALDO",
    rolePl:
      "Finanse i księgowość: faktury, podatki, terminy i pieniądze firmy — to aplikacja, w której właśnie jesteś.",
    roleEn:
      "Finance and accounting: invoices, taxes, deadlines and the company's money — the app you are in right now.",
  },
  {
    name: "Halo",
    rolePl:
      "Głosowa sekretarka na mózgu CORE: odbiera sprawy i ustala terminy jako wnioski do Twojej akceptacji. Rozmowy telefoniczne Halo ruszą, gdy będzie gotowy mostek głosowy — dziś sekretarka działa w aplikacji.",
    roleEn:
      "A voice secretary on the CORE brain: it takes matters in and proposes appointments for your approval. Halo's phone calls will start once the voice bridge is ready — today the secretary works inside the app.",
  },
];

export const ECOSYSTEM_SUMMARY_PL =
  "Mamy tu wszystko w jednym miejscu: finanse, księgowość, mózg, który się uczy, pamięć o ludziach, sekretarkę, numery i rozmowy.";
export const ECOSYSTEM_SUMMARY_EN =
  "We have everything here in one place: finance, accounting, a brain that learns, memory about people, a secretary, numbers and calls.";
