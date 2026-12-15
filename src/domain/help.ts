/**
 * In-app help centre content (HELP/PRIVACY/COOKIES increment).
 *
 * Task-based, step-by-step instructions rendered by /help. The steps are
 * the in-app edition of the standalone user guide
 * (~/workspace/user-guide, docs/HELP_PRIVACY_COOKIES.md); screenshots in
 * public/guide/ come from that guide and show EXAMPLE data from a demo
 * account — every task that carries one says so. Content is bilingual by
 * construction (pl/en fields), searchable with diacritics-insensitive
 * matching, and each task deep-links to the screen it describes so main
 * screens can offer a contextual "How to do it?" link to the anchor.
 */

/** Help-centre content version, shown on /help so users and support can
 * refer to the same edition of the instructions. Bump on content edits. */
export const HELP_GUIDE_VERSION = "1.11";
export const HELP_GUIDE_UPDATED_AT = "2026-12-15";

export interface HelpTask {
  readonly id: string;
  /** Screen the task is about — target of contextual help links. */
  readonly screenPath: string;
  readonly titlePl: string;
  readonly titleEn: string;
  readonly summaryPl: string;
  readonly summaryEn: string;
  readonly stepsPl: readonly string[];
  readonly stepsEn: readonly string[];
  /** Screenshot file under /guide/ (example data), or null. */
  readonly screenshot: string | null;
  readonly screenshotAltPl: string;
  readonly screenshotAltEn: string;
  readonly keywords: readonly string[];
}

export interface HelpSection {
  readonly id: string;
  readonly titlePl: string;
  readonly titleEn: string;
  readonly tasks: readonly HelpTask[];
}

export const HELP_SECTIONS: readonly HelpSection[] = [
  {
    id: "start",
    titlePl: "Start: konto i pierwsze kroki",
    titleEn: "Getting started: account and first steps",
    tasks: [
      {
        id: "register-login",
        screenPath: "/login",
        titlePl: "Załóż konto i zaloguj się",
        titleEn: "Create an account and sign in",
        summaryPl: "Rejestracja z akceptacją regulaminu i polityki prywatności oraz logowanie.",
        summaryEn: "Registration with terms and privacy acceptance, and signing in.",
        stepsPl: [
          "Otwórz stronę rejestracji i podaj adres e-mail, imię i nazwisko oraz hasło.",
          "Zaznacz akceptację regulaminu i polityki prywatności (wymagane) — zgoda marketingowa jest dobrowolna i możesz ją później wycofać w ustawieniach prywatności.",
          "Kliknij „Załóż konto”, a potem potwierdź adres e-mail linkiem z wiadomości.",
          "Przy kolejnych wizytach użyj strony logowania; jeśli masz włączone MFA, podaj kod z aplikacji uwierzytelniającej.",
        ],
        stepsEn: [
          "Open the registration page and enter your e-mail, name and password.",
          "Accept the terms and privacy policy (required) — marketing consent is optional and can be withdrawn later in privacy settings.",
          "Click “Create account”, then confirm your e-mail address with the link we sent.",
          "On later visits use the sign-in page; with MFA enabled, enter the code from your authenticator app.",
        ],
        screenshot: "/guide/02-rejestracja.png",
        screenshotAltPl: "Formularz rejestracji konta SALDO (dane przykładowe)",
        screenshotAltEn: "SALDO account registration form (example data)",
        keywords: ["rejestracja", "konto", "logowanie", "hasło", "register", "sign in", "login"],
      },
      {
        id: "onboarding",
        screenPath: "/onboarding",
        titlePl: "Skonfiguruj profil i przejdź listę startową",
        titleEn: "Set up your profile and the activation checklist",
        summaryPl: "Wybór profilu (PRIVATE, JDG, COMPANY, FOUNDATION) i kroki aktywacji.",
        summaryEn: "Choosing a profile (PRIVATE, JDG, COMPANY, FOUNDATION) and the activation steps.",
        stepsPl: [
          "Po zalogowaniu wybierz rodzaj profilu: osoba prywatna, JDG, spółka albo fundacja.",
          "Uzupełnij dane organizacji (nazwa, NIP, forma opodatkowania) — SALDO sprawdzi poprawność NIP.",
          "Przejdź listę startową krok po kroku: każdy punkt pokazuje, czy jest zrobiony, czy czeka na Ciebie.",
          "Możesz przerwać i wrócić później — kreator zapamiętuje postęp.",
        ],
        stepsEn: [
          "After signing in, pick the profile type: private individual, sole trader, company or foundation.",
          "Fill in the organisation details (name, tax ID, tax regime) — SALDO validates the tax ID checksum.",
          "Work through the activation checklist; every item shows whether it is done or waiting for you.",
          "You can stop and come back later — the wizard remembers your progress.",
        ],
        screenshot: "/guide/05-onboarding.png",
        screenshotAltPl: "Lista startowa onboardingu (dane przykładowe)",
        screenshotAltEn: "Onboarding activation checklist (example data)",
        keywords: ["onboarding", "profil", "lista startowa", "aktywacja", "checklist", "setup"],
      },
      {
        id: "appearance-colors",
        screenPath: "/settings",
        titlePl: "Rozpoznaj organizację po kolorze interfejsu",
        titleEn: "Recognize the organization by the interface colour",
        summaryPl: "Każdy profil ma własną rodzinę kolorów, a każda organizacja może mieć własny kolor w tej rodzinie — trzy spółki to trzy różne kolory.",
        summaryEn: "Each profile has its own colour family and each organization can have its own colour inside it — three companies means three different colours.",
        stepsPl: [
          "Spójrz na pasek profilu pod górną krawędź strony: pokazuje ikonę i nazwę profilu, nazwę organizacji oraz nazwę jej koloru.",
          "Kolory profili: PRIVATE — turkus, JDG — błękit, COMPANY — grafit i złoto, FOUNDATION — zieleń.",
          "Nowe organizacje tego samego typu dostają przy tworzeniu kolejne kolory z rodziny profilu, więc Twoje spółki różnią się od pierwszego logowania.",
          "Kolor własnej organizacji zmienisz w Ustawieniach, w polu „Kolor organizacji (wygląd aplikacji)” — do wyboru są warianty z rodziny Twojego profilu.",
          "W Centrum dowodzenia lista organizacji pokazuje kropkę koloru przy każdej nazwie; kolor nigdy nie jest jedyną informacją — nazwa organizacji jest zawsze widoczna.",
        ],
        stepsEn: [
          "Look at the profile bar under the top of the page: it shows the profile icon and name, the organization name and its colour name.",
          "Profile colours: PRIVATE — turquoise, JDG — blue, COMPANY — graphite and gold, FOUNDATION — green.",
          "New organizations of the same type receive the next colours of the profile family on creation, so your companies differ from the first sign-in.",
          "Change your organization's colour in Settings, in the “Organization colour (app appearance)” field — variants come from your profile family.",
          "In the Command Center the organization list shows a colour dot next to each name; colour is never the only signal — the organization name is always visible.",
        ],
        screenshot: "/guide/21-kolory-command.png",
        screenshotAltPl: "Centrum dowodzenia: trzy spółki w trzech kolorach i fundacja (dane przykładowe konta szkoleniowego)",
        screenshotAltEn: "Command Center: three companies in three colours and a foundation (training account example data)",
        keywords: ["kolor", "wygląd", "interfejs", "organizacja", "spółka", "colour", "color", "appearance", "theme"],
      },
      {
        id: "command-center",
        screenPath: "/command",
        titlePl: "Korzystaj z Centrum dowodzenia",
        titleEn: "Use the Command Center",
        summaryPl: "Główny ekran po zalogowaniu: rozmowa z SALDO, kolejka akceptacji i najważniejsze sprawy.",
        summaryEn: "The main screen after sign-in: talking to SALDO, the approval queue and top matters.",
        stepsPl: [
          "Po zalogowaniu trafiasz do Centrum dowodzenia — to Twój ekran główny.",
          "Napisz, co chcesz zrobić (np. „przygotuj fakturę”), a SALDO rozpozna sprawę i zaproponuje działanie.",
          "Nic nie wykona się bez Twojej zgody: propozycje czekają w kolejce akceptacji.",
          "Zatwierdź albo odrzuć każdą propozycję — status zmieni się z „oczekuje” na „potwierdzone” albo „błąd”.",
        ],
        stepsEn: [
          "After signing in you land in the Command Center — your main screen.",
          "Type what you want to do (e.g. “prepare an invoice”) and SALDO will recognise the matter and propose an action.",
          "Nothing executes without your consent: proposals wait in the approval queue.",
          "Approve or reject each proposal — its status moves from “awaiting” to “confirmed” or “error”.",
        ],
        screenshot: "/guide/04-command-center.png",
        screenshotAltPl: "Centrum dowodzenia SALDO (dane przykładowe)",
        screenshotAltEn: "SALDO Command Center (example data)",
        keywords: ["centrum dowodzenia", "command center", "ekran główny", "akceptacja", "approval"],
      },
      {
        id: "global-search",
        screenPath: "/command",
        titlePl: "Szukaj globalnie i zacznij dzień od „Dnia w SALDO”",
        titleEn: "Search globally and start from “Your day in SALDO”",
        summaryPl: "Ctrl+K otwiera wyszukiwarkę faktur, kontrahentów, spraw, zadań i dokumentów; sekcja „Dzień w SALDO” układa najważniejsze sprawy dnia według stałych reguł.",
        summaryEn: "Ctrl+K opens search over invoices, counterparties, cases, tasks and documents; the “Your day in SALDO” section arranges the day's top matters by fixed rules.",
        stepsPl: [
          "Naciśnij Ctrl+K (albo przycisk „Szukaj w SALDO”) na dowolnym ekranie.",
          "Wpisz co najmniej 2 znaki — wyniki pochodzą tylko z Twojej organizacji.",
          "Strzałkami wybierz wynik i potwierdź Enterem, aby przejść do ekranu.",
          "W Centrum dowodzenia sekcja „Dzień w SALDO” pokazuje kolejno: najbliższy termin ustawowy, najważniejszą oczekującą akceptację, ryzyko płynności z prognozy i przeterminowane należności — z liczbą, źródłem i linkiem.",
        ],
        stepsEn: [
          "Press Ctrl+K (or the “Search SALDO” button) on any screen.",
          "Type at least 2 characters — results come only from your organization.",
          "Use the arrow keys to pick a result and press Enter to open its screen.",
          "In the Command Center, “Your day in SALDO” shows, in order: the nearest statutory deadline, the most important pending approval, liquidity risk from the forecast and overdue receivables — each with its number, source and link.",
        ],
        screenshot: "/guide/04-command-center.png",
        screenshotAltPl: "Centrum dowodzenia SALDO (dane przykładowe)",
        screenshotAltEn: "SALDO Command Center (example data)",
        keywords: ["szukaj", "wyszukiwarka", "ctrl+k", "command palette", "dzień w saldo", "search", "your day"],
      },
      {
        id: "core-brain",
        screenPath: "/core-brain",
        titlePl: "Wyślij sprawę do mózgu CORE i zdecyduj o wyniku",
        titleEn: "Send a case to the CORE brain and decide on the result",
        summaryPl: "CORE jest mózgiem aplikacji: sprawa trafia do piramidy agentów CORE, a wynik wraca jako propozycja do akceptacji. Mózg niczego nie wykonuje sam, a bez konfiguracji ekran pokazuje jawny status core_not_configured.",
        summaryEn: "CORE is the application's brain: a case goes to the CORE agent pyramid and the result returns as a proposal for approval. The brain executes nothing by itself, and without configuration the screen shows an explicit core_not_configured status.",
        stepsPl: [
          "Otwórz ekran „Mózg CORE” i wybierz organizację. Jeśli widzisz status core_not_configured, integracja nie jest skonfigurowana po stronie serwera — SALDO działa wtedy samodzielnie.",
          "Połącz organizację z mózgiem (przycisk „Połącz organizację z CORE”) — mapowanie potwierdzi się w pełni przy pierwszym zadaniu.",
          "Wybierz sprawę i szablon zadania (badanie firmy/kontrahenta albo skan rynku), po czym wyślij ją do mózgu. Do CORE wychodzi tylko kontekst zadania po usunięciu identyfikatorów osób.",
          "Odśwież statusy zadań — ukończone zadanie pojawi się jako propozycja w kolejce akceptacji na tym ekranie i w Centrum dowodzenia.",
          "Zatwierdź propozycję, aby utworzyć zwykłe zadanie w SALDO, albo ją odrzuć. Obie decyzje wracają do CORE jako feedback; jego status widzisz przy propozycji.",
          "Kill switch na tym ekranie odcina wysyłkę zadań bez wpływu na resztę SALDO.",
        ],
        stepsEn: [
          "Open the “CORE brain” screen and pick an organization. If you see core_not_configured, the integration is not configured server-side — SALDO then works on its own.",
          "Link the organization to the brain (the “Link organization to CORE” button) — the mapping fully confirms itself with the first task.",
          "Pick a case and a task template (company/counterparty research or market scan), then send it to the brain. Only task context with personal identifiers removed leaves for CORE.",
          "Refresh task statuses — a completed task appears as a proposal in the approval queue on this screen and in the Command Center.",
          "Approve the proposal to create a regular SALDO task, or reject it. Both decisions return to CORE as feedback; its status is shown on the proposal.",
          "The kill switch on this screen cuts task sending without affecting the rest of SALDO.",
        ],
        screenshot: "/guide/04-command-center.png",
        screenshotAltPl: "Centrum dowodzenia SALDO (dane przykładowe)",
        screenshotAltEn: "SALDO Command Center (example data)",
        keywords: ["mózg", "core", "brain", "piramida", "agenci", "propozycja mózgu", "feedback", "kill switch"],
      },
    ],
  },
  {
    id: "documents-invoices",
    titlePl: "Dokumenty i faktury",
    titleEn: "Documents and invoices",
    tasks: [
      {
        id: "add-document",
        screenPath: "/documents",
        titlePl: "Dodaj dokument do sejfu dokumentów",
        titleEn: "Add a document to the document vault",
        summaryPl: "Wgrywanie PDF/zdjęć z Evidence ID, klasyfikacja i kolejka weryfikacji OCR.",
        summaryEn: "Uploading PDFs/photos with an Evidence ID, classification and the OCR review queue.",
        stepsPl: [
          "Wejdź w Dokumenty i kliknij dodawanie dokumentu.",
          "Wybierz plik PDF albo zdjęcie (maks. 25 MB) — SALDO sprawdzi typ pliku po zawartości, nie po nazwie.",
          "Dokument dostaje Evidence ID i sumę SHA-256; duplikat tego samego pliku zostanie wykryty.",
          "Jeśli dokument wymaga odczytu OCR, trafia do kolejki weryfikacji — potwierdź albo popraw rozpoznane pola, zanim trafią do podatków.",
        ],
        stepsEn: [
          "Open Documents and click add document.",
          "Pick a PDF or photo (max 25 MB) — SALDO checks the file type by content, not by name.",
          "The document gets an Evidence ID and a SHA-256 checksum; an identical file is detected as a duplicate.",
          "If the document needs OCR, it lands in the review queue — confirm or correct the extracted fields before they feed taxes.",
        ],
        screenshot: "/guide/06-dokumenty.png",
        screenshotAltPl: "Lista dokumentów z Evidence ID (dane przykładowe)",
        screenshotAltEn: "Document list with Evidence IDs (example data)",
        keywords: ["dokument", "upload", "evidence id", "ocr", "skan", "document", "wgrywanie"],
      },
      {
        id: "create-invoice",
        screenPath: "/invoices",
        titlePl: "Wystaw fakturę sprzedaży krok po kroku",
        titleEn: "Issue a sales invoice step by step",
        summaryPl: "Nowa faktura: nabywca, pozycje, stawki VAT, podgląd i zapis.",
        summaryEn: "A new invoice: buyer, lines, VAT rates, preview and save.",
        stepsPl: [
          "Wejdź w Faktury i kliknij „Nowa faktura”.",
          "Wybierz nabywcę z CRM albo dodaj nowego (NIP zostanie zweryfikowany na białej liście VAT).",
          "Dodaj pozycje: nazwę, ilość, cenę netto i stawkę VAT — kwoty brutto policzy deterministyczny silnik, nie AI.",
          "Sprawdź podsumowanie i zapisz. Numer faktury nada się automatycznie w serii FV/rok/numer.",
          "Wysyłka do KSeF wymaga połączenia KSeF i mandatu — bez nich faktura zostaje w SALDO jako zapisana.",
        ],
        stepsEn: [
          "Open Invoices and click “New invoice”.",
          "Pick the buyer from CRM or add a new one (the tax ID is verified against the VAT whitelist).",
          "Add lines: name, quantity, net price and VAT rate — gross amounts are computed by the deterministic engine, not AI.",
          "Check the summary and save. The invoice number is assigned automatically in the FV/year/number series.",
          "Sending to KSeF needs a KSeF connection and a mandate — without them the invoice simply stays saved in SALDO.",
        ],
        screenshot: "/guide/07-faktury.png",
        screenshotAltPl: "Formularz nowej faktury (dane przykładowe)",
        screenshotAltEn: "New invoice form (example data)",
        keywords: ["faktura", "wystaw", "sprzedaż", "vat", "invoice", "ksef"],
      },
      {
        id: "warehouse-sync",
        screenPath: "/warehouse-sync",
        titlePl: "Połącz magazyn Base (BaseLinker) albo wgraj plik magazynowy",
        titleEn: "Connect the Base (BaseLinker) warehouse or upload a warehouse file",
        summaryPl: "Synchronizacja zamówień, faktur i stanów z Base oraz import plików CSV/XLSX z Base, Subiekta i Optimy z podglądem i raportem błędów.",
        summaryEn: "Sync of orders, invoices and stock with Base, plus CSV/XLSX file import from Base, Subiekt and Optima with preview and an error report.",
        stepsPl: [
          "Otwórz „Integracje magazynowe” i wybierz organizację.",
          "W sekcji Base podaj token API z panelu Base (Moje konto → API) i zapisz — token jest przechowywany wyłącznie jako szyfrogram.",
          "Wybierz źródło prawdy o stanach: SALDO, Base albo ręczne rozstrzyganie konfliktów; przy ręcznym każda rozbieżność czeka na Twoją decyzję i nic nie zmienia się samo.",
          "Kliknij „Synchronizuj zamówienia” — zamówienia z Base staną się fakturami sprzedaży w SALDO, a ponowna synchronizacja nie utworzy duplikatów.",
          "Bez Base wgraj plik: wybierz preset mapowania kolumn (Base, Subiekt, Optima), wgraj CSV albo XLSX, sprawdź podgląd i raport błędów per wiersz, a dopiero potem kliknij „Zastosuj import”.",
        ],
        stepsEn: [
          "Open “Warehouse integrations” and pick the organization.",
          "In the Base section enter the API token from the Base panel (My account → API) and save — the token is stored only encrypted.",
          "Choose the stock source of truth: SALDO, Base, or manual conflict resolution; with manual, every divergence waits for your decision and nothing changes on its own.",
          "Click “Sync orders” — Base orders become sales invoices in SALDO and a repeated sync never creates duplicates.",
          "Without Base, upload a file: pick the column mapping preset (Base, Subiekt, Optima), upload a CSV or XLSX, review the preview and the per-row error report, and only then click “Apply import”.",
        ],
        screenshot: "/guide/23-magazyn-base.png",
        screenshotAltPl: "Ekran Integracji magazynowych z połączeniem Base (dane przykładowe konta szkoleniowego)",
        screenshotAltEn: "Warehouse integrations screen with the Base connection (training account example data)",
        keywords: ["base", "baselinker", "magazyn", "import", "csv", "xlsx", "subiekt", "optima", "warehouse", "stock"],
      },
    ],
  },
  {
    id: "accounting-taxes",
    titlePl: "Księgowość i podatki",
    titleEn: "Accounting and taxes",
    tasks: [
      {
        id: "approve-posting",
        screenPath: "/accounting",
        titlePl: "Zatwierdź propozycję dekretacji",
        titleEn: "Approve a posting proposal",
        summaryPl: "Propozycje księgowań Wn/Ma z uzasadnieniem księguje dopiero człowiek.",
        summaryEn: "Debit/credit posting proposals with a rationale are posted only by a human.",
        stepsPl: [
          "Wejdź w Księgowość — propozycje dekretacji czekają z uzasadnieniem i Evidence ID dokumentu.",
          "Sprawdź linie Wn/Ma: suma musi się bilansować co do grosza.",
          "Zatwierdź propozycję albo ją odrzuć. Korekta zaksięgowanego zapisu odbywa się wyłącznie zapisem odwrotnym (storno).",
          "Zamknięty okres jest niemutowalny — nie da się dopisać zapisu wstecz.",
        ],
        stepsEn: [
          "Open Accounting — posting proposals wait with a rationale and the document Evidence ID.",
          "Check the debit/credit lines: they must balance to the grosz.",
          "Approve or reject the proposal. A posted entry can only be corrected with a reversing entry.",
          "A closed period is immutable — no back-dated entries.",
        ],
        screenshot: "/guide/09-ksiegowosc.png",
        screenshotAltPl: "Ekran księgowości z propozycjami dekretacji (dane przykładowe)",
        screenshotAltEn: "Accounting screen with posting proposals (example data)",
        keywords: ["księgowość", "dekretacja", "dekret", "wn ma", "accounting", "posting", "księgowanie"],
      },
      {
        id: "taxes-deadlines",
        screenPath: "/taxes",
        titlePl: "Sprawdź podatki i terminy",
        titleEn: "Check taxes and deadlines",
        summaryPl: "Szacunki VAT/PIT/CIT/ZUS z reguł ze źródłem prawnym i kalendarz obowiązków.",
        summaryEn: "VAT/PIT/CIT/ZUS estimates from sourced rules and the obligations calendar.",
        stepsPl: [
          "Wejdź w Podatki, aby zobaczyć szacunki za bieżący okres i kalendarz obowiązków.",
          "Każde wyliczenie pokazuje reguły i źródła prawne oraz ostrzeżenia o brakujących danych.",
          "Terminy są typowane: ustawowy, urzędowy, umowny albo przewidywany — przewidywany nigdy nie jest pokazywany jako ustawowy.",
          "Pamiętaj: to szacunki, nie deklaracje. Deklarację składasz oficjalnym kanałem po weryfikacji.",
        ],
        stepsEn: [
          "Open Taxes to see estimates for the current period and the obligations calendar.",
          "Every calculation shows the rules and legal sources used, plus missing-data warnings.",
          "Deadlines are typed: statutory, official, contractual or predicted — a predicted one is never shown as statutory.",
          "Remember: these are estimates, not filings. You submit the real filing through the official channel after review.",
        ],
        screenshot: "/guide/10-podatki.png",
        screenshotAltPl: "Ekran podatków z kalendarzem obowiązków (dane przykładowe)",
        screenshotAltEn: "Taxes screen with the obligations calendar (example data)",
        keywords: ["podatki", "vat", "pit", "cit", "zus", "terminy", "taxes", "deadline", "jpk"],
      },
    ],
  },
  {
    id: "cases-contracts",
    titlePl: "Sprawy, umowy i podpis",
    titleEn: "Cases, contracts and signing",
    tasks: [
      {
        id: "open-case",
        screenPath: "/cases",
        titlePl: "Załóż sprawę urzędową lub konsumencką",
        titleEn: "Open an official or consumer case",
        summaryPl: "Sprawa z instytucją, planem działania, terminem i dokumentami dowodowymi.",
        summaryEn: "A case with the institution, action plan, deadline and evidence documents.",
        stepsPl: [
          "Wejdź w Moje sprawy i kliknij nową sprawę albo wybierz szablon sprawy/pisma.",
          "Wybierz instytucję i kategorię — SALDO zaproponuje plan działania i termin z podstawą.",
          "Dołącz dokumenty: każdy dostaje Evidence ID i trafia do rejestru wysyłek przy nadaniu.",
          "Śledź status sprawy; SALDO przypomni o terminie odpowiednim kanałem (aplikacja, e-mail, push, SMS za zgodą).",
        ],
        stepsEn: [
          "Open My cases and click a new case, or pick a case/letter template.",
          "Choose the institution and category — SALDO proposes an action plan and a deadline with its basis.",
          "Attach documents: each gets an Evidence ID and lands in the dispatch register when sent.",
          "Track the case status; SALDO reminds you about deadlines on the right channel (app, e-mail, push, SMS with consent).",
        ],
        screenshot: "/guide/11-sprawy.png",
        screenshotAltPl: "Lista spraw z terminami (dane przykładowe)",
        screenshotAltEn: "Case list with deadlines (example data)",
        keywords: ["sprawa", "urząd", "pismo", "case", "reklamacja", "odwołanie"],
      },
      {
        id: "contract-sign",
        screenPath: "/contracts",
        titlePl: "Przygotuj umowę i wyślij do podpisu",
        titleEn: "Prepare a contract and send it for signing",
        summaryPl: "Szablon umowy, analiza ryzyk z cytatami i podpis AutoSignly po konfiguracji.",
        summaryEn: "A contract template, risk analysis with quotes and AutoSignly signing once configured.",
        stepsPl: [
          "Wejdź w Umowy i wybierz szablon (np. najem, zlecenie, NDA) — generator nie wymyśla stron ani kwot, brakujące dane zgłosi jako błąd.",
          "Przeczytaj analizę ryzyk: każde ryzyko wskazuje konkretny fragment i paragraf umowy.",
          "Szablon to szkic — przed produkcyjnym użyciem zweryfikuj go z prawnikiem.",
          "Podpis elektroniczny działa przez AutoSignly po podłączeniu konta w Integracjach; umowa jest „podpisana” dopiero po potwierdzeniu dostawcy i pobraniu podpisanego PDF.",
        ],
        stepsEn: [
          "Open Contracts and pick a template (e.g. lease, mandate, NDA) — the generator never invents parties or amounts; missing data is reported as an error.",
          "Read the risk analysis: every risk points at the exact contract fragment and paragraph.",
          "The template is a draft — have a lawyer review it before production use.",
          "E-signing works through AutoSignly once the account is connected in Integrations; a contract counts as “signed” only after the provider confirms and the signed PDF is stored.",
        ],
        screenshot: "/guide/12-umowy.png",
        screenshotAltPl: "Rejestr umów (dane przykładowe)",
        screenshotAltEn: "Contract register (example data)",
        keywords: ["umowa", "podpis", "autosignly", "contract", "sign", "szablon"],
      },
    ],
  },
  {
    id: "notifications-security",
    titlePl: "Powiadomienia, bezpieczeństwo i Twoje dane",
    titleEn: "Notifications, security and your data",
    tasks: [
      {
        id: "briefing-notifications",
        screenPath: "/briefing",
        titlePl: "Czytaj briefing i ustaw powiadomienia",
        titleEn: "Read the briefing and set notifications",
        summaryPl: "Dzienny briefing, centrum powiadomień, cisza nocna i kanały powiadomień.",
        summaryEn: "The daily briefing, notification centre, quiet hours and notification channels.",
        stepsPl: [
          "Briefing znajdziesz w menu Briefing — powstaje raz dziennie i podsumowuje finanse, terminy i ustalenia agentów.",
          "W centrum powiadomień ustaw kanały: aplikacja, e-mail, push i SMS (SMS wymaga zgody na numer telefonu).",
          "Ustaw ciszę nocną (domyślnie 22:00–07:00) — krytyczne alerty i tak zostaną w aplikacji.",
          "Powiadomienia push wymagają zainstalowanej aplikacji (PWA) i zgody przeglądarki.",
        ],
        stepsEn: [
          "Find the briefing in the Briefing menu — it is generated once a day and summarises finances, deadlines and agent findings.",
          "In the notification centre choose channels: app, e-mail, push and SMS (SMS needs phone-number consent).",
          "Set quiet hours (default 22:00–07:00) — critical alerts still stay in the app.",
          "Push notifications need the installed app (PWA) and browser permission.",
        ],
        screenshot: "/guide/13-briefing.png",
        screenshotAltPl: "Dzienny briefing SALDO (dane przykładowe)",
        screenshotAltEn: "SALDO daily briefing (example data)",
        keywords: ["briefing", "powiadomienia", "push", "sms", "notifications", "cisza nocna"],
      },
      {
        id: "security-mfa",
        screenPath: "/settings/security",
        titlePl: "Włącz logowanie dwuetapowe (MFA)",
        titleEn: "Enable two-factor sign-in (MFA)",
        summaryPl: "TOTP, kody odzyskiwania i lista urządzeń z aktywnymi sesjami.",
        summaryEn: "TOTP, recovery codes and the list of devices with active sessions.",
        stepsPl: [
          "Wejdź w Ustawienia → Bezpieczeństwo.",
          "Włącz MFA i zeskanuj kod QR aplikacją uwierzytelniającą (kod jest jednorazowy dla Twojego konta).",
          "Zapisz 10 kodów odzyskiwania w bezpiecznym miejscu — pokazują się tylko raz i są przechowywane jako hashe.",
          "Na liście urządzeń możesz cofnąć sesję, której nie rozpoznajesz.",
        ],
        stepsEn: [
          "Open Settings → Security.",
          "Enable MFA and scan the QR code with your authenticator app (the code is one-time for your account).",
          "Store the 10 recovery codes somewhere safe — they are shown once and stored only as hashes.",
          "In the device list you can revoke any session you do not recognise.",
        ],
        screenshot: "/guide/15-bezpieczenstwo-mfa.png",
        screenshotAltPl: "Ustawienia bezpieczeństwa i MFA (dane przykładowe)",
        screenshotAltEn: "Security and MFA settings (example data)",
        keywords: ["mfa", "bezpieczeństwo", "2fa", "totp", "security", "kody odzyskiwania", "hasło"],
      },
      {
        id: "privacy-rights",
        screenPath: "/settings/privacy",
        titlePl: "Skorzystaj z praw RODO: eksport, sprostowanie, usunięcie",
        titleEn: "Use your GDPR rights: export, rectification, deletion",
        summaryPl: "Centrum prywatności: eksport danych, korekta danych kontaktowych, zgody, ciasteczka i usuwanie.",
        summaryEn: "The privacy centre: data export, contact-data correction, consents, cookies and deletion.",
        stepsPl: [
          "Wejdź w Ustawienia → Prywatność i dane (RODO).",
          "Eksport: pobierz pakiet ZIP swoich danych albo danych organizacji (link jednorazowy, ważny 24 godziny).",
          "Sprostowanie: popraw imię i nazwisko na koncie w sekcji Twoje dane; adres e-mail zmienisz z potwierdzeniem własności.",
          "Ciasteczka: w sekcji Ciasteczka zmienisz wybór kategorii w każdej chwili; historia decyzji jest zapisywana i możesz ją pobrać jako CSV.",
          "Usunięcie: zaplanuj usunięcie konta lub organizacji — obowiązuje okres karencji z możliwością cofnięcia, a dane księgowe obejmuje legal hold.",
        ],
        stepsEn: [
          "Open Settings → Privacy & data (GDPR).",
          "Export: download a ZIP package of your data or your organisation's data (one-time link, valid 24 hours).",
          "Rectification: correct the name on your account in the Your data section; e-mail changes require ownership confirmation.",
          "Cookies: in the Cookies section you can change category choices at any time; the decision history is recorded and downloadable as CSV.",
          "Deletion: schedule account or organisation deletion — a grace period with undo applies, and accounting data is covered by legal hold.",
        ],
        screenshot: "/guide/16-eksport-danych.png",
        screenshotAltPl: "Centrum prywatności z eksportem danych (dane przykładowe)",
        screenshotAltEn: "Privacy centre with data export (example data)",
        keywords: ["rodo", "prywatność", "eksport", "usunięcie", "sprostowanie", "gdpr", "privacy", "ciasteczka", "cookies", "zgody"],
      },
    ],
  },
  {
    id: "pwa",
    titlePl: "Aplikacja na telefonie i komputerze (PWA)",
    titleEn: "The app on your phone and computer (PWA)",
    tasks: [
      {
        id: "pwa-android",
        screenPath: "/settings/app",
        titlePl: "Zainstaluj SALDO na Androidzie",
        titleEn: "Install SALDO on Android",
        summaryPl: "Instalacja z Chrome: menu ⋮ → „Zainstaluj aplikację”.",
        summaryEn: "Install from Chrome: menu ⋮ → “Install app”.",
        stepsPl: [
          "Otwórz SALDO w przeglądarce Chrome na telefonie i zaloguj się.",
          "Dotknij menu ⋮ w prawym górnym rogu Chrome.",
          "Wybierz „Zainstaluj aplikację” (albo „Dodaj do ekranu głównego”) i potwierdź instalację.",
          "Ikona SALDO pojawi się na ekranie głównym i w szufladzie aplikacji — od teraz otwierasz SALDO jak zwykłą aplikację.",
          "Po pierwszym uruchomieniu zezwól na powiadomienia, jeśli chcesz otrzymywać alerty push.",
        ],
        stepsEn: [
          "Open SALDO in Chrome on your phone and sign in.",
          "Tap the ⋮ menu in Chrome's top-right corner.",
          "Choose “Install app” (or “Add to Home screen”) and confirm.",
          "The SALDO icon appears on your home screen and in the app drawer — from now on SALDO opens like a regular app.",
          "On first launch, allow notifications if you want push alerts.",
        ],
        screenshot: "/guide/18-mobile-command.png",
        screenshotAltPl: "SALDO na telefonie po instalacji (dane przykładowe)",
        screenshotAltEn: "SALDO on a phone after installation (example data)",
        keywords: ["pwa", "android", "instalacja", "telefon", "chrome", "install", "app"],
      },
      {
        id: "pwa-ios",
        screenPath: "/settings/app",
        titlePl: "Zainstaluj SALDO na iPhonie",
        titleEn: "Install SALDO on iPhone",
        summaryPl: "Instalacja z Safari: Udostępnij → „Do ekranu początkowego”.",
        summaryEn: "Install from Safari: Share → “Add to Home Screen”.",
        stepsPl: [
          "Otwórz SALDO w Safari na iPhonie i zaloguj się (instalacja PWA na iOS działa tylko z Safari).",
          "Dotknij ikony Udostępnij (kwadrat ze strzałką w górę) na dolnym pasku.",
          "Przewiń listę i wybierz „Do ekranu początkowego”, a potem „Dodaj”.",
          "Ikona SALDO pojawi się na ekranie początkowym; uruchom aplikację z ikony i zezwól na powiadomienia w ustawieniach iOS, jeśli chcesz alerty push.",
        ],
        stepsEn: [
          "Open SALDO in Safari on your iPhone and sign in (PWA installation on iOS works only from Safari).",
          "Tap the Share icon (square with an arrow) on the bottom bar.",
          "Scroll the list, choose “Add to Home Screen”, then “Add”.",
          "The SALDO icon appears on your home screen; launch the app from the icon and allow notifications in iOS settings if you want push alerts.",
        ],
        screenshot: "/guide/19-mobile-faktury.png",
        screenshotAltPl: "SALDO na iPhonie po instalacji (dane przykładowe)",
        screenshotAltEn: "SALDO on iPhone after installation (example data)",
        keywords: ["pwa", "iphone", "ios", "safari", "instalacja", "install", "apple"],
      },
      {
        id: "pwa-desktop-push",
        screenPath: "/settings/app",
        titlePl: "Zainstaluj na komputerze i włącz powiadomienia push",
        titleEn: "Install on desktop and enable push notifications",
        summaryPl: "Ikona instalacji w pasku adresu, zgoda na push, aktualizacja i odinstalowanie.",
        summaryEn: "The install icon in the address bar, push consent, updates and uninstalling.",
        stepsPl: [
          "Na komputerze otwórz SALDO w Chrome albo Edge i kliknij ikonę instalacji w pasku adresu (monitor ze strzałką), a potem „Zainstaluj”.",
          "SALDO otworzy się w osobnym oknie aplikacji i przypnie do paska zadań/docka.",
          "Push: przy pierwszym uruchomieniu aplikacja zapyta o zgodę na powiadomienia — kliknij „Zezwól”. Zgodę zmienisz w ustawieniach przeglądarki i w centrum powiadomień SALDO.",
          "Aktualizacja jest automatyczna: gdy pojawi się nowa wersja, aplikacja pokaże propozycję odświeżenia — nigdy nie przeładuje się sama w trakcie pracy.",
          "Odinstalowanie: w oknie aplikacji wybierz menu → „Odinstaluj SALDO” albo usuń ikonę na telefonie jak zwykłą aplikację. Dane na koncie zostają — odinstalowanie nie usuwa konta.",
        ],
        stepsEn: [
          "On desktop, open SALDO in Chrome or Edge and click the install icon in the address bar (monitor with an arrow), then “Install”.",
          "SALDO opens in its own app window and pins to your taskbar/dock.",
          "Push: on first launch the app asks for notification permission — click “Allow”. You can change it in browser settings and in SALDO's notification centre.",
          "Updates are automatic: when a new version appears, the app offers a refresh — it never reloads on its own mid-work.",
          "Uninstall: in the app window choose menu → “Uninstall SALDO”, or remove the phone icon like any app. Your account data stays — uninstalling does not delete your account.",
        ],
        screenshot: "/guide/20-mobile-dokumenty.png",
        screenshotAltPl: "Widok dokumentów SALDO na urządzeniu mobilnym (dane przykładowe)",
        screenshotAltEn: "SALDO documents view on a mobile device (example data)",
        keywords: ["pwa", "komputer", "desktop", "push", "powiadomienia", "aktualizacja", "odinstalowanie", "uninstall"],
      },
    ],
  },
  {
    id: "daily-work",
    titlePl: "Codzienna praca: bank, kadry, raporty, projekty",
    titleEn: "Daily work: banking, payroll, reports, projects",
    tasks: [
      {
        id: "connect-bank",
        screenPath: "/banking",
        titlePl: "Połącz konto bankowe i potwierdź dopasowania",
        titleEn: "Connect a bank account and confirm matches",
        summaryPl: "Połączenie AIS (tylko odczyt), import wyciągów i propozycje dopasowań transakcji do faktur.",
        summaryEn: "AIS connection (read-only), statement import and proposed transaction-to-invoice matches.",
        stepsPl: [
          "Wejdź w Bankowość i wybierz połączenie z bankiem — przekierujemy Cię do banku, gdzie sam udzielasz zgody AIS (tylko odczyt, SALDO nie wykonuje przelewów).",
          "Po powrocie poczekaj na synchronizację transakcji; możesz też wgrać wyciąg MT940/CSV ręcznie.",
          "SALDO proponuje dopasowania transakcji do faktur — każde dopasowanie potwierdzasz albo odrzucasz sam; nic nie księguje się automatycznie.",
          "Zgoda bankowa wygasa — SALDO przypomni 30, 14 i 3 dni przed końcem; odnowisz ją w tym samym ekranie.",
        ],
        stepsEn: [
          "Open Banking and choose a bank connection — you are redirected to your bank, where you grant the AIS consent yourself (read-only; SALDO never makes transfers).",
          "After returning, wait for transactions to sync; you can also upload an MT940/CSV statement manually.",
          "SALDO proposes transaction-to-invoice matches — you confirm or reject each one yourself; nothing posts automatically.",
          "Bank consent expires — SALDO reminds you 30, 14 and 3 days ahead; renew it on the same screen.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["bank", "konto bankowe", "wyciąg", "dopasowanie", "banking", "ais", "transakcje"],
      },
      {
        id: "payroll-basics",
        screenPath: "/payroll",
        titlePl: "Policz listę płac i sprawdź składki",
        titleEn: "Run payroll and check contributions",
        summaryPl: "Pracownicy, umowy, lista płac z deterministycznymi składkami ZUS i zaliczką PIT.",
        summaryEn: "Employees, contracts, and a payroll run with deterministic ZUS contributions and PIT advance.",
        stepsPl: [
          "Wejdź w Kadry i płace i dodaj pracownika oraz umowę (PESEL i IBAN są szyfrowane i pokazywane w masce).",
          "Utwórz listę płac za miesiąc — kwoty policzy deterministyczny silnik z parametrami ZUS/MF na dany rok, nie AI.",
          "Sprawdź rozbicie brutto → składki → zaliczka PIT → netto oraz koszt pracodawcy.",
          "Zatwierdzenie listy przechodzi weryfikację RED TEAM; dane do DRA/PIT-4R/PIT-11 SALDO przygotowuje, ale nie wysyła za Ciebie do ZUS/US.",
        ],
        stepsEn: [
          "Open HR & payroll and add an employee and a contract (national ID and IBAN are encrypted and shown masked).",
          "Create the payroll run for the month — amounts are computed by the deterministic engine from that year's ZUS/MF parameters, not by AI.",
          "Review the gross → contributions → PIT advance → net breakdown and the employer cost.",
          "Approving the run passes a RED TEAM verification; SALDO prepares DRA/PIT-4R/PIT-11 data but does not file them with ZUS/the tax office for you.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["płace", "kadry", "lista płac", "zus", "pracownik", "payroll", "hr", "wynagrodzenie"],
      },
      {
        id: "reports-overview",
        screenPath: "/reports",
        titlePl: "Wygeneruj raport finansowy",
        titleEn: "Generate a financial report",
        summaryPl: "RZiS, bilans uproszczony, przepływy i wiekowanie należności z jawną kompletnością danych.",
        summaryEn: "P&L, simplified balance sheet, cash flow and receivables aging with explicit data completeness.",
        stepsPl: [
          "Wejdź w Raporty i wybierz rodzaj raportu oraz okres.",
          "Raport powstaje wyłącznie z zaksięgowanych danych; braki są pokazane wprost (pusta sekcja to brak danych, nie zero).",
          "Pobierz raport jako CSV albo widok do druku, jeśli potrzebujesz go poza SALDO.",
          "Miesięczny raport autonomiczny znajdziesz też w briefingu.",
        ],
        stepsEn: [
          "Open Reports and pick the report type and period.",
          "The report is built only from posted data; gaps are shown explicitly (an empty section means missing data, not zero).",
          "Download the report as CSV or a print view if you need it outside SALDO.",
          "The monthly autonomous report also appears in your briefing.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["raport", "rzis", "bilans", "cash flow", "report", "sprawozdanie", "wyniki"],
      },
      {
        id: "projects-time",
        screenPath: "/projects",
        titlePl: "Prowadź projekt i rejestruj czas pracy",
        titleEn: "Run a project and track time",
        summaryPl: "Projekt z budżetem, wpisy czasu, zatwierdzanie i fakturowanie zatwierdzonego czasu.",
        summaryEn: "A project with a budget, time entries, approval and invoicing of approved time.",
        stepsPl: [
          "Wejdź w Projekty i załóż projekt: klient, budżet godzin i kosztów, stawki godzinowe.",
          "Dodawaj wpisy czasu ręcznie albo timerem; wpisy trafiają do zatwierdzenia przez osobę uprawnioną.",
          "Zatwierdzony czas fakturowalny zamienisz w pozycje faktury jednym działaniem — ten sam czas nie da się zafakturować drugi raz.",
          "Rentowność projektu (przychody, koszty czasu, marża) widać na karcie projektu; przekroczenie budżetu zgłasza agent CFO.",
        ],
        stepsEn: [
          "Open Projects and create a project: client, hour and cost budgets, hourly rates.",
          "Add time entries manually or with the timer; entries go to approval by an authorised person.",
          "Approved billable time converts into invoice lines in one action — the same time cannot be invoiced twice.",
          "Project profitability (revenue, time cost, margin) is on the project card; the CFO agent flags budget overruns.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["projekt", "czas pracy", "timer", "rentowność", "project", "time tracking"],
      },
      {
        id: "household-budget",
        screenPath: "/household",
        titlePl: "Prowadź budżet domowy (profil prywatny)",
        titleEn: "Keep a household budget (private profile)",
        summaryPl: "Plan miesięczny kontra wykonanie, rachunki cykliczne, subskrypcje i cele oszczędnościowe.",
        summaryEn: "Monthly plan vs actuals, recurring bills, subscriptions and savings goals.",
        stepsPl: [
          "W profilu prywatnym wejdź w Budżet domowy i ustaw plan miesięczny per kategoria.",
          "Wykonanie zasila się z transakcji bankowych i wpisów ręcznych; kategorię poprawisz jednym kliknięciem, a SALDO uczy się z korekt.",
          "Dodaj rachunki cykliczne i subskrypcje — SALDO przypomni o terminie i odnowieniu oraz pokaże roczny koszt subskrypcji.",
          "Ustaw cel oszczędnościowy i obserwuj fundusz awaryjny wyrażony w miesiącach wydatków.",
        ],
        stepsEn: [
          "In a private profile open Household budget and set the monthly plan per category.",
          "Actuals come from bank transactions and manual entries; fix a category in one click and SALDO learns from corrections.",
          "Add recurring bills and subscriptions — SALDO reminds you about due dates and renewals and shows the yearly subscription cost.",
          "Set a savings goal and watch the emergency fund expressed in months of spending.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["budżet domowy", "wydatki", "subskrypcje", "oszczędności", "household", "budget"],
      },
      {
        id: "financing-calculator",
        screenPath: "/financing",
        titlePl: "Porównaj koszt finansowania (faktoring, pożyczka, ubezpieczenia)",
        titleEn: "Compare financing costs (factoring, loan, insurance)",
        summaryPl: "Kalkulator liczy z opublikowanych taryf dostawców i odsyła na ich strony; SALDO nie zawiera umów i nie składa wniosków.",
        summaryEn: "The calculator uses providers' published tariffs and links out to their sites; SALDO signs no contracts and files no applications.",
        stepsPl: [
          "Wejdź w Finansowanie i wybierz fakturę z należności albo wpisz kwotę i termin ręcznie — kalkulator policzy koszt u każdego dostawcy z policzalną taryfą.",
          "Oferty ze stawką „od …” są oznaczone jako szacunek przy stawce minimalnej; oferta niespełniająca warunków taryfy pokazuje powód zamiast znikać.",
          "Przycisk „Przejdź do dostawcy” otwiera stronę dostawcy w nowej karcie — wniosek składasz samodzielnie u dostawcy, SALDO nie przekazuje mu Twoich danych.",
          "Ubezpieczenia porównasz tylko zakresowo (SALDO nie sprzedaje polis); składkę wylicza ubezpieczyciel lub porównywarka.",
          "Po faktycznym skorzystaniu z finansowania zarejestruj koszt z dokumentu dostawcy — powstanie propozycja dekretacji do zatwierdzenia w księgowości.",
        ],
        stepsEn: [
          "Open Financing and pick an invoice from receivables or enter the amount and term manually — the calculator prices every provider with a computable tariff.",
          "Offers priced 'from …' are labelled as minimum-rate estimates; an offer failing tariff conditions shows the reason instead of disappearing.",
          "The 'Go to provider' button opens the provider's site in a new tab — you apply on your own, SALDO passes none of your data.",
          "Insurance is compared by scope only (SALDO sells no policies); the premium is quoted by the insurer or a comparison site.",
          "After actually using financing, record the cost from the provider's document — a posting proposal is created for approval in accounting.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["faktoring", "pożyczka", "kredyt", "ubezpieczenie", "finansowanie", "factoring", "loan", "insurance", "financing"],
      },
      {
        id: "mainstream-automation",
        screenPath: "/automation",
        titlePl: "Automatyzacja: przejęcie firmy, S24-ready, monitoring KRS, zamknięcie miesiąca",
        titleEn: "Automation: company takeover, S24-ready, KRS monitoring, month close",
        summaryPl: "Automatyzacja przygotowuje i proponuje — skutki prawne i finansowe akceptuje człowiek. Dane firm tylko z prawdziwych rejestrów.",
        summaryEn: "Automation prepares and proposes — a human accepts legal and financial effects. Company data only from real registries.",
        stepsPl: [
          "Przejęcie firmy: podaj NIP albo KRS, sprawdź propozycję z rejestrów (odpis KRS z zarządem i kapitałem, GUS, biała lista) wraz z brakami i dopiero potem kliknij „Akceptuję — utwórz organizację”. Bez potwierdzenia w rejestrach nic nie powstanie.",
          "Salda otwarcia: wpisz linie Wn/Ma na kontach planu kont — zestaw zaksięguje się tylko, gdy sumy równają się co do grosza, a wpis dziennika ma dowód.",
          "Nowa spółka: kreator S24-ready zbiera dane pod wzorzec i generuje projekt umowy (dokument przygotowawczy). Wniosek składają wspólnicy osobiście w S24 — SALDO nie ma jak go złożyć i tego nie udaje.",
          "Monitoring KRS: dodaj kontrahenta z numerem KRS do obserwacji; alert zobaczysz tylko, gdy kolejny prawdziwy odpis różni się od snapshotu.",
          "Zamknięcie miesiąca: przygotuj paczkę, sprawdź dekretacje, transakcje i zobowiązania z silnika podatkowego, a potem zatwierdź — bez zatwierdzenia miesiąc zostaje otwarty.",
          "Kadry: obieg onboardingu/offboardingu tworzy sprawę z terminami ustawowymi; zgłoszenia ZUS składasz ręcznie przez PUE, SALDO przygotowuje dane.",
          "PIT roczny: zbierz PIT-11 z dokumentów do wstępnego rozliczenia, potwierdź źródła z odczytów i uzupełnij braki z listy, zanim zatwierdzisz.",
        ],
        stepsEn: [
          "Company takeover: enter a NIP or KRS, review the registry proposal (KRS extract with board and capital, GUS, white list) together with the gaps, and only then click 'I accept — create the organization'. Without registry confirmation nothing is created.",
          "Opening balances: enter debit/credit lines on chart accounts — the set posts only when the totals match to the grosz, and the journal entry carries evidence.",
          "New company: the S24-ready wizard collects template data and generates draft articles (a preparatory document). The partners file in S24 themselves — SALDO has no way to file and does not pretend otherwise.",
          "KRS monitoring: add a counterparty with a KRS number to the watch list; you will see an alert only when the next real extract differs from the snapshot.",
          "Month close: prepare the package, review postings, transactions and Tax Engine obligations, then approve — without approval the month stays open.",
          "HR: an onboarding/offboarding flow creates a case with statutory deadlines; ZUS filings are submitted manually via PUE, SALDO prepares the data.",
          "Annual PIT: gather PIT-11 forms from documents into a preliminary return, confirm the read-out sources and close the listed gaps before approving.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["automatyzacja", "przejęcie firmy", "s24", "salda otwarcia", "monitoring krs", "zamknięcie miesiąca", "onboarding", "automation", "takeover", "opening balances", "month close"],
      },
      {
        id: "vehicles-trips",
        screenPath: "/vehicles",
        titlePl: "Pojazdy, paliwo, kilometrówka i delegacje",
        titleEn: "Vehicles, fuel, mileage log and business trips",
        summaryPl: "Odliczenia VAT i kosztów liczy silnik reguł z podstawami prawnymi; fakturę przypisujesz do pojazdu jako propozycję i zatwierdzasz, a delegacja rozlicza się dietami z rozporządzenia.",
        summaryEn: "VAT and cost deductions are computed by the rules engine with legal bases; an invoice is assigned to a vehicle as a proposal you approve, and a trip settles with regulation per-diems.",
        stepsPl: [
          "Dodaj pojazd z numerem rejestracyjnym, pojemnością silnika i sposobem używania. Odliczenie 100% VAT wymaga zgłoszenia VAT-26 i pełnej ewidencji przebiegu — bez nich silnik blokuje wyliczenie zamiast po cichu obniżać do 50%.",
          "Faktury kosztowe z KSeF/OCR z numerem rejestracyjnym w treści dostają propozycję przypisania do pojazdu. Potwierdź albo odrzuć ją na liście kosztów, wpisz litry paliwa, a potem policz odliczenie i zaproponuj dekretację — zaksięguje się dopiero po zatwierdzeniu w księgowości.",
          "Transakcje karty paliwowej zaimportujesz plikiem CSV; spalanie powyżej normy pojazdu o ponad 20% pokaże się jako liczbowy alert do weryfikacji, nie oskarżenie.",
          "Kilometrówkę dopisujesz przejazd po przejeździe (stawka z rozporządzenia wg pojemności silnika), trasy powtarzalne zapiszesz jako szablony, a zestawienie miesięczne wygenerujesz jako dokument do rozliczenia.",
          "Delegację zakładasz jako sprawę z terminem rozliczenia oznaczonym jako wewnętrzny. Przy rozliczeniu podaj bezpłatne posiłki i noce bez rachunku — dieta, ryczałty i limity noclegów policzą się z rozporządzenia, a różnica wobec zaliczki pokaże dopłatę albo zwrot.",
        ],
        stepsEn: [
          "Add a vehicle with its plate, engine capacity and usage mode. A 100% VAT deduction requires a VAT-26 filing and a full mileage log — without them the engine blocks the computation instead of silently dropping to 50%.",
          "Purchase invoices from KSeF/OCR carrying the plate in their text get a vehicle-assignment proposal. Confirm or reject it on the cost list, enter fuel litres, then compute the deduction and propose a posting — it posts only after approval in accounting.",
          "Fuel-card transactions import from a CSV file; consumption more than 20% above the vehicle's norm shows as a numeric alert to verify, not an accusation.",
          "Mileage is logged trip by trip (regulation rate by engine capacity), repeat routes save as templates, and the monthly summary generates as a settlement document.",
          "A business trip is created as a case with its settlement deadline honestly typed as internal. When settling, enter free meals and nights without a bill — per-diem, lump sums and hotel caps compute from the regulation, and the difference against the advance shows a top-up or a refund.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["pojazdy", "paliwo", "kilometrówka", "delegacje", "dieta", "vat-26", "ewidencja przebiegu", "vehicles", "fuel", "mileage", "business trips", "per diem"],
      },
      {
        id: "company-lifecycle",
        screenPath: "/lifecycle",
        titlePl: "Cykl życia firmy: zawieszenie, zamknięcie, likwidacja",
        titleEn: "Company lifecycle: suspension, closure, liquidation",
        summaryPl: "Zawieszenie i wznowienie JDG, zamknięcie JDG, likwidacja spółki i rozwiązanie fundacji jako sprawy z etapami, które mają bramki: bez wymaganego dokumentu albo potwierdzonego złożenia etap się nie zamknie.",
        summaryEn: "Sole-trader suspension and resumption, sole-trader closure, company liquidation and foundation dissolution as cases whose stages are gated: without the required document or a confirmed filing a stage will not close.",
        stepsPl: [
          "Rozpocznij sprawę na ekranie Cykl życia firmy, podając dane wejściowe (daty, liczbę pracowników, dane uchwały). Silnik od razu sprawdzi warunki: zawieszenie przy pracownikach na umowę o pracę poza dopuszczonymi urlopami jest blokowane z powodem, a okres krótszy niż 30 dni nie przejdzie.",
          "Dokumenty generuj z danych sprawy: remanent policzy się z sald Twojego magazynu co do grosza, wykaz składników majątku powstanie z magazynu i rejestru środków trwałych, a rozliczenie VAT remanentu (art. 14 ustawy o VAT) policzy silnik reguł.",
          "Wnioski do CEIDG, KRS, ZUS i urzędu skarbowego składasz sam oficjalnymi kanałami — SALDO nie ma kanału składania i tego nie udaje. Po złożeniu wpisz datę i sygnaturę/UPO: dopiero wtedy złożenie istnieje w sprawie i odblokowuje etap.",
          "Przy likwidacji spółki terminy ustawowe biegną od publikacji ogłoszenia w MSiG: wierzyciele mają 3 miesiące na zgłoszenia, a podział majątku jest możliwy najwcześniej po 6 miesiącach i tylko, gdy suma udziałów równa się kwocie do podziału co do grosza.",
          "Po ukończeniu wszystkich etapów zamknięcia, likwidacji albo rozwiązania organizacja w SALDO przechodzi w tryb tylko do odczytu z eksportem danych, z retencją dokumentacji co najmniej 5 lat.",
        ],
        stepsEn: [
          "Start a case on the Company lifecycle screen with the input data (dates, employee count, resolution details). The engine checks the conditions immediately: suspension with employees on employment contracts beyond permitted leave is blocked with a reason, and a period shorter than 30 days will not pass.",
          "Generate documents from case data: the stocktake computes from your warehouse balances to the grosz, the asset list comes from the warehouse and the fixed-asset register, and the stocktake VAT settlement (Article 14 VAT Act) is computed by the rules engine.",
          "You file with CEIDG, the KRS, ZUS and the tax office yourself through official channels — SALDO has no filing channel and does not pretend otherwise. After filing, enter the date and the reference/UPO: only then does the filing exist in the case and unlock the stage.",
          "In a company liquidation the statutory deadlines run from the MSiG announcement: creditors have 3 months to report claims, and assets may be distributed no earlier than after 6 months and only when the shares sum to the distributable amount to the grosz.",
          "After all stages of a closure, liquidation or dissolution are complete, the organization in SALDO becomes read-only with data export, with records retained for at least 5 years.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["cykl życia firmy", "zawieszenie działalności", "zamknięcie firmy", "likwidacja spółki", "rozwiązanie fundacji", "ceidg", "msig", "wierzyciele", "remanent likwidacyjny", "lifecycle", "suspension", "closure", "liquidation", "dissolution"],
      },
      {
        id: "ngo-grants",
        screenPath: "/ngo",
        titlePl: "Rozliczaj projekty i granty (NGO/fundacja)",
        titleEn: "Settle projects and grants (NGO/foundation)",
        summaryPl: "Projekty grantowe, budżety, transze i Grant Firewall: środki zastrzeżone kontra wolne.",
        summaryEn: "Grant projects, budgets, tranches and the Grant Firewall: restricted vs free funds.",
        stepsPl: [
          "Wejdź w NGO i załóż projekt grantowy z budżetem i harmonogramem transz.",
          "Przypisuj koszty do projektu — kwalifikowalność jest sprawdzana względem budżetu i zasad grantu.",
          "Grant Firewall oddziela środki zastrzeżone od wolnych: dotacja nigdy nie jest pokazywana jako wolna gotówka.",
          "Raport dla grantodawcy wygenerujesz z rozliczonych danych projektu.",
        ],
        stepsEn: [
          "Open NGO and create a grant project with a budget and tranche schedule.",
          "Allocate costs to the project — eligibility is checked against the budget and grant rules.",
          "The Grant Firewall separates restricted from free funds: a grant is never shown as free cash.",
          "Generate the grantor report from the project's settled data.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["grant", "dotacja", "ngo", "fundacja", "projekt grantowy", "firewall"],
      },
      {
        id: "grants-monitoring",
        screenPath: "/ngo",
        titlePl: "Monitoruj dotacje i składaj komplet wniosku",
        titleEn: "Monitor grants and prepare an application package",
        summaryPl: "Monitoring naborów z prawdziwych źródeł, dopasowanie do profilu, komplet wniosku z checklistą i pakiet ZIP do złożenia oficjalną drogą.",
        summaryEn: "Call monitoring from real sources, profile matching, an application package with a checklist and a ZIP package for the official submission route.",
        stepsPl: [
          "W sekcji monitoringu na stronie NGO ustaw preferencje grantowe: województwo oraz branże i tematy organizacji.",
          "Odśwież feedy RSS (jeśli operator je skonfigurował) i przelicz dopasowania — każdy nabór ma punktację z uzasadnieniem.",
          "Kandydaturę z feeda promuj dopiero po lekturze regulaminu: wpisz grantodawcę i prawdziwy termin. SALDO nie zgaduje terminów.",
          "Utwórz komplet wniosku: odhaczaj pozycje checklisty, podpinając dokumenty jako dowody. Brak wymaganej pozycji blokuje status gotowy.",
          "Pobierz pakiet ZIP z manifestem i złóż go oficjalną drogą wskazaną w regulaminie — SALDO nie ma integracji wysyłkowej z portalami grantodawców i nie udaje wysyłki.",
        ],
        stepsEn: [
          "In the monitoring section on the NGO page, set grant preferences: voivodeship plus the organization's industries and topics.",
          "Refresh RSS feeds (if the operator configured them) and recompute matches — every call has a score with reasons.",
          "Promote a feed candidate only after reading the regulation: enter the grantor and the real deadline. SALDO never guesses deadlines.",
          "Create an application package: tick checklist items, linking documents as evidence. A missing required item blocks the ready status.",
          "Download the ZIP package with its manifest and submit it through the official route from the regulation — SALDO has no submission integration with grantor portals and never fakes a submission.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["dotacje", "granty", "konkursy", "nabór", "monitoring", "wniosek", "komplet", "grants", "calls"],
      },
      {
        id: "ai-liability",
        screenPath: "/help",
        titlePl: "Wyniki AI i odpowiedzialność — co musisz wiedzieć",
        titleEn: "AI results and liability — what you need to know",
        summaryPl: "Wyniki AI są informacyjne i niezweryfikowane; nie są poradą podatkową, prawną ani księgową. Decyzje finansowe wymagają Twojej weryfikacji i akceptacji.",
        summaryEn: "AI results are informational and unverified; they are not tax, legal or accounting advice. Financial decisions require your verification and approval.",
        stepsPl: [
          "Każdy wynik AI ma w aplikacji oznaczenie „AI · niezweryfikowane” — sprawdź go przed decyzją finansową, podatkową lub prawną.",
          "Obliczenia w SALDO wykonuje deterministyczny silnik reguł ze źródłami prawnymi, a nie model językowy; wyniki silnika to szacunki oparte o Twoje dane.",
          "Operacje wymagające akceptacji wykonują się dopiero po decyzji człowieka zapisanej w protokole PCAFE — AI samo nie wydaje pieniędzy ani nie wysyła deklaracji.",
          "Dane finansowe trafiają do dostawców AI tylko według zatwierdzonych polityk przetwarzania (DPA); poufne dane nie idą do modeli darmowych.",
          "Pełne klauzule znajdziesz w regulaminie (sekcja „Wyniki AI, weryfikacja i odpowiedzialność za AI”); błąd wyniku AI zgłosisz reklamacją.",
        ],
        stepsEn: [
          "Every AI result carries an “AI · unverified” label in the app — check it before any financial, tax or legal decision.",
          "Calculations in SALDO are done by a deterministic rules engine with legal sources, not by a language model; engine results are estimates based on your data.",
          "Operations that require approval run only after a human decision recorded in the PCAFE protocol — AI never spends money or files returns on its own.",
          "Financial data reaches AI providers only under approved data-processing policies (DPA); confidential data never goes to free models.",
          "Full clauses are in the terms (section “AI results, verification and liability”); report an AI error through the complaint procedure.",
        ],
        screenshot: null,
        screenshotAltPl: "",
        screenshotAltEn: "",
        keywords: ["ai", "odpowiedzialność", "klauzula", "niezweryfikowane", "porada", "liability", "disclaimer"],
      },
    ],
  },
];

export const ALL_HELP_TASKS: readonly HelpTask[] = HELP_SECTIONS.flatMap(
  (section) => section.tasks,
);

export function helpTaskById(id: string): HelpTask | null {
  return ALL_HELP_TASKS.find((task) => task.id === id) ?? null;
}

/** Screen path → help task id, for contextual "How to do it?" links. */
export const HELP_LINKS_BY_SCREEN: Readonly<Record<string, string>> = {
  "/invoices": "create-invoice",
  "/documents": "add-document",
  "/accounting": "approve-posting",
  "/taxes": "taxes-deadlines",
  "/cases": "open-case",
  "/contracts": "contract-sign",
  "/command": "command-center",
  "/settings/security": "security-mfa",
  "/settings/privacy": "privacy-rights",
  "/briefing": "briefing-notifications",
  "/onboarding": "onboarding",
  "/banking": "connect-bank",
  "/payroll": "payroll-basics",
  "/reports": "reports-overview",
  "/projects": "projects-time",
  "/household": "household-budget",
  "/ngo": "ngo-grants",
  "/vehicles": "vehicles-trips",
  "/lifecycle": "company-lifecycle",
};

function normalizeForSearch(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .trim();
}

/**
 * Diacritics-insensitive help search over titles, summaries, steps and
 * keywords in both languages. Empty query returns every task.
 */
export function searchHelp(query: string): HelpTask[] {
  const needle = normalizeForSearch(query);
  if (!needle) return [...ALL_HELP_TASKS];
  const terms = needle.split(/\s+/).filter(Boolean);
  return ALL_HELP_TASKS.filter((task) => {
    const haystack = normalizeForSearch(
      [
        task.titlePl,
        task.titleEn,
        task.summaryPl,
        task.summaryEn,
        ...task.stepsPl,
        ...task.stepsEn,
        ...task.keywords,
      ].join(" \n "),
    );
    return terms.every((term) => haystack.includes(term));
  });
}
