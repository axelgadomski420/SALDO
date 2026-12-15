/**
 * "Co nowego" — the in-app changelog shown on /help.
 *
 * Innovation from the 2026-12-14 production-gaps audit: users learn
 * about new capabilities where they already look for help, and every
 * entry is tied to the guide version so support can ask "which
 * version of the instructions do you see". Entries are product facts
 * (what a user can now do), never marketing claims about unverified
 * integrations — an integration appears here only with its honest
 * status. Newest first; PL is the source text, EN mirrors it.
 */
export interface ChangelogEntry {
  readonly version: string;
  readonly date: string;
  readonly titlePl: string;
  readonly titleEn: string;
  readonly pointsPl: readonly string[];
  readonly pointsEn: readonly string[];
}

export const CHANGELOG: readonly ChangelogEntry[] = [
  {
    version: "1.17",
    date: "2026-12-15",
    titlePl: "Samouk krok po kroku i ekosystem CORE",
    titleEn: "A step-by-step guided tour and the CORE ecosystem",
    pointsPl: [
      "Na górze Pomocy czeka teraz samouk: siedem krótkich kroków od pierwszego logowania do pierwszej prawdziwej wartości — ekran Spokój, dodanie firmy samym NIP-em, bank lub wyciąg, pierwsza faktura, pierwsza akceptacja, terminy i paczka miesiąca. Każdy krok to jedno zdanie i jedna akcja, prostym językiem.",
      "Postęp samouka liczy się z Twoich prawdziwych danych: gdy wystawisz pierwszą fakturę albo zatwierdzisz pierwszą propozycję, krok odznaczy się sam. Nie da się go odhaczyć ręcznie; możesz natomiast pominąć krok albo odłożyć cały samouk na później i wrócić, kiedy chcesz.",
      "Nowa sekcja „Jesteś w ekosystemie” tłumaczy, na czym stoi SALDO: mózg CORE to podstawa, na której działają SALDO (finanse i księgowość), Halo (głosowa sekretarka) i kolejne aplikacje dokładane jak klocki — finanse, księgowość, uczący się mózg, pamięć o ludziach, sekretarka, numery i rozmowy w jednym miejscu.",
    ],
    pointsEn: [
      "At the top of Help there is now a guided tour: seven short steps from your first sign-in to your first real value — the Calm screen, adding the company with just the tax ID, bank or statement, the first invoice, the first approval, deadlines and the month package. Each step is one sentence and one action, in plain language.",
      "Tour progress is counted from your real data: when you issue your first invoice or approve your first proposal, the step ticks itself off. It cannot be ticked off by hand; you can skip a step or put the whole tour aside for later and come back whenever you want.",
      "A new “You are in an ecosystem” section explains what SALDO stands on: the CORE brain is the foundation for SALDO (finance and accounting), Halo (the voice secretary) and further apps added like blocks — finance, accounting, a learning brain, memory about people, a secretary, numbers and calls in one place.",
    ],
  },
  {
    version: "1.16",
    date: "2026-12-15",
    titlePl: "Mniej na widoku, więcej w środku: przegląd upraszczający",
    titleEn: "Less on screen, more inside: the simplicity review",
    pointsPl: [
      "Główne ekrany robocze pokazują teraz tylko to, co potrzebne dziś: na fakturach widzisz podsumowanie (szkice do wysłania, faktury w tym miesiącu, razem brutto) i listę, a formularze, szczegóły i ustawienia mieszkają pod przyciskiem „Pokaż więcej”. Aplikacja pamięta, co rozwinąłeś — na każdym urządzeniu po zalogowaniu.",
      "Formularz faktury wypełnia się sam: po wpisaniu NIP nabywcy SALDO podpowiada termin płatności z karty kontrahenta w CRM albo z historii Waszych faktur, walutę z historii i adres sprzedawcy z danych Twojej organizacji. Przy każdej podpowiedzi widać jej źródło i każdą możesz zmienić — to sugestia, nie ukryta magia.",
      "Nic nie zniknęło i nic ważnego nie jest schowane: kolejka zatwierdzeń, potwierdzenia korekt, zatwierdzanie listy płac i wyłącznik agentów (kill switch) zostają zawsze na widoku. Liczba przycisków i pól na głównych ekranach spadła o prawie dwie trzecie.",
      "Wstępy ekranów mówią prostym językiem: co tu zrobisz i co SALDO zrobi za Ciebie — bez żargonu księgowego i programistycznego.",
    ],
    pointsEn: [
      "The main work screens now show only what you need today: on invoices you see a summary (drafts to send, invoices this month, gross total) and the list, while forms, details and settings live behind a “Show more” button. The app remembers what you expanded — on every device once you sign in.",
      "The invoice form fills itself in: after you type the buyer's NIP, SALDO suggests the payment term from the counterparty card in CRM or from the history of your invoices, the currency from history and the seller address from your organization data. Every suggestion shows its source and every one can be changed — a suggestion, never hidden magic.",
      "Nothing disappeared and nothing important is hidden: the approval queue, correction confirmations, payroll approval and the agent kill switch always stay in view. The number of buttons and fields on the main screens dropped by almost two thirds.",
      "Screen introductions speak plainly: what you can do here and what SALDO does for you — no accounting or programming jargon.",
    ],
  },
  {
    version: "1.15",
    date: "2026-12-15",
    titlePl: "Spokój i rozmowa: sterowanie aplikacją przez czat z mózgiem CORE",
    titleEn: "Calm and conversation: running the app through chat with the CORE brain",
    pointsPl: [
      "Po zalogowaniu otwiera się ekran Spokój: linia płynności, dokładnie jedna najważniejsza sprawa na dziś i okno rozmowy. Cała aplikacja jest pod jednym wejściem „Więcej” — kombajn w środku, prostota na zewnątrz.",
      "Okno rozmowy steruje aplikacją przez mózg CORE: pytania („co czeka na akceptację?”, „pokaż zaległości”, „jak wygląda płynność?”) odpowiadają liczbami z Twoich danych, a polecenia akcji stają się zadaniami mózgu i wracają jako propozycje do kolejki akceptacji. Czat niczego nie wykonuje i nie zatwierdza sam.",
      "Bez skonfigurowanego mózgu okno działa w trybie zapytań lokalnych z jawnym statusem nad rozmową — polecenia akcji są wtedy niedostępne z podanym powodem, a nie po cichu ignorowane.",
      "Publiczna strona startowa jest teraz minimalistyczna (jak działa SALDO, cztery profile z cenami, wejścia do statusu usług i dokumentów), a pod adresem /status działa publiczna strona statusu z bieżącymi kontrolami zdrowia — bez wymyślanych procentów dostępności.",
      "Właściciel organizacji może przekazać ją innej osobie (Ustawienia → Członkowie): transfer wymaga akceptacji adresata własnym kontem i zostawia dokładnie jednego właściciela, z pełnym śladem w audycie.",
      "Operator SALDO ma w panelu admina rejestr sporów płatniczych Stripe z procedurą krok po kroku i terminem dowodowym wyznaczonym przez Stripe (termin urzędowy) — spór z webhooka trafia do rejestru automatycznie.",
    ],
    pointsEn: [
      "After sign-in the Calm screen opens: the liquidity line, exactly one most important matter for today and a chat window. The whole app sits behind a single “More” entry — a powerhouse inside, simplicity outside.",
      "The chat window runs the app through the CORE brain: questions (“what is waiting for approval?”, “show me overdue items”, “how is liquidity?”) are answered with figures from your data, while action commands become brain tasks and return as proposals in the approval queue. The chat never executes or approves anything itself.",
      "Without a configured brain the window runs in local query mode with an explicit status above the conversation — action commands are then unavailable with the reason stated, never silently ignored.",
      "The public landing page is now minimalist (how SALDO works, the four profiles with prices, links to the service status and legal documents), and /status serves a public status page from live health checks — with no invented uptime percentages.",
      "An organization owner can transfer the organization to another person (Settings → Members): the transfer requires the recipient's acceptance on their own account and leaves exactly one owner, fully audited.",
      "The SALDO operator now has a Stripe payment-dispute register in the admin panel, with a step-by-step procedure and the evidence deadline set by Stripe (an official deadline) — a dispute from a webhook lands in the register automatically.",
    ],
  },
  {
    version: "1.14",
    date: "2026-12-15",
    titlePl: "Mózg CORE domknięty: diagnostyka żywego CORE, kontrakt pod kontrolą",
    titleEn: "The CORE brain, finished: live CORE diagnostics, contract under control",
    pointsPl: [
      "CORE jest już wdrożone na żywo, a panel „Mózg CORE” pokazuje prawdziwą diagnostykę wdrożenia: czy CORE żyje (healthz), czy jest gotowe (readyz: baza i tabele schematu) i czy przyjmuje klucz aplikacji SALDO. Stan „CORE żyje, ale SALDO nie ma własnego klucza aplikacji” jest odróżniony od „CORE nieosiągalne” — to dwie różne sprawy do załatwienia.",
      "Klient Brain API sprawdza teraz wersję koperty kontraktu radar-brain/1 przy każdej odpowiedzi. Niezgodna wersja to jawny błąd kontraktu w panelu (z liczbą wystąpień), a nie ciche puste dane — dryf kontraktu nie udaje pustego wyniku mózgu.",
      "Panel pokazuje obserwowalność wywołań z ostatnich 30 dni: liczbę wywołań i błędów per operacja oraz percentyle czasu odpowiedzi (p50/p95) liczone z rozliczenia wywołań — bez treści wywołań i bez klucza.",
      "Odświeżanie statusów zadań mózgu ponawia się przy przejściowych błędach CORE z rosnącymi przerwami (backoff), bez duplikowania zadań — zadania i feedback są idempotentne po stronie CORE.",
      "Do pełnego połączenia brakuje jednego kroku po stronie właściciela: własny klucz aplikacji SALDO w CORE (scope'y brain:tasks:read/write i brain:feedback:write), ustawiony jako SALDO_CORE_API_KEY. Osobisty klucz właściciela nie jest kluczem aplikacji i SALDO go nie użyje.",
    ],
    pointsEn: [
      "CORE is now deployed live, and the “CORE brain” panel shows real deployment diagnostics: whether CORE is alive (healthz), ready (readyz: database and schema tables) and accepting the SALDO application key. “CORE is alive but SALDO has no application key of its own” is distinguished from “CORE unreachable” — they need different fixes.",
      "The Brain API client now verifies the radar-brain/1 envelope contract version on every response. A mismatched version is an explicit contract error in the panel (with an occurrence count), never silent empty data — contract drift cannot masquerade as an empty brain result.",
      "The panel shows call observability for the last 30 days: call and error counts per operation and response-time percentiles (p50/p95) computed from the call accounting — with no call contents and no key.",
      "Brain task status refreshes now retry transient CORE errors with growing delays (backoff) without duplicating tasks — tasks and feedback are idempotent on the CORE side.",
      "One owner-side step remains for a full connection: a dedicated SALDO application key in CORE (scopes brain:tasks:read/write and brain:feedback:write), set as SALDO_CORE_API_KEY. The owner's personal key is not an application key and SALDO will not use it.",
    ],
  },
  {
    version: "1.13",
    date: "2026-12-15",
    titlePl: "LUMEN Ultimate Pro — wspólny standard SALDO i CORE",
    titleEn: "LUMEN Ultimate Pro — the shared SALDO and CORE standard",
    pointsPl: [
      "Wszystkie główne powierzchnie SALDO pracują teraz w standardzie Ultimate Pro: wspólne tokeny światła i szkła dla dashboardów czterech profili, kolejki akceptacji i trybu skupienia, faktur, prognozy, zespołu agentów, cyklu życia firmy, pojazdów, delegacji, mózgu CORE i ustawień.",
      "Liczby są ustawione jak rzeźba: lekki krój, tabularne cyfry i wyraźna skala kluczowych kwot. Potwierdzone dokumenty oraz faktury z UPO mają tę samą, dopracowaną pieczęć dowodu — zawsze obok tekstowego statusu.",
      "Żywa linia płynności ma przepływ światła liczony z prawdziwych punktów cashflow: punkt światła ma zawsze wysokość salda konkretnego dnia. Najbliższe zdarzenie prognozy — dokument lub zobowiązanie, które zmieniło serię — ma własny punkt i pełną etykietę z datą, nazwą oraz kwotą.",
      "Jeden język ruchu w całej aplikacji: wejścia i przejścia między ekranami to fade i delikatne przesunięcie, a kontrolki reagują tak samo na najechanie, fokus i naciśnięcie. Tryb wysokiego kontrastu usuwa szkło i poświatę na rzecz grubych obrysów, a ograniczony ruch zatrzymuje także podróż punktu światła.",
    ],
    pointsEn: [
      "Every main SALDO surface now follows the Ultimate Pro standard: shared light and glass tokens for the four profile dashboards, the approval queue and focus mode, invoices, the forecast, the agent team, company lifecycle, vehicles, trips, the CORE brain and settings.",
      "Numbers are set like sculpture: a light typeface, tabular figures and a clear scale for key amounts. Confirmed documents and invoices with a UPO share the same refined evidence seal — always beside the text status.",
      "The living liquidity line now carries a flow of light computed from real cash-flow points: the light point always sits at the balance of a specific day. The next forecast event — the document or obligation that changed the series — has its own point and a full label with date, name and amount.",
      "One motion language across the app: screen entries and transitions are a fade with a gentle rise, and controls react consistently to hover, focus and press. High contrast removes glass and glow in favour of thick outlines, while reduced motion also stops the travelling light point.",
    ],
  },
  {
    version: "1.12",
    date: "2026-12-15",
    titlePl: "LUMEN+: zespół agentów, centrum powiadomień i tryb skupienia",
    titleEn: "LUMEN+: agent team, notification centre and focus mode",
    pointsPl: [
      "Nowy ekran „Zespół SALDO”: wszyscy agenci kolektywu (21) jako żywa wizytówka na prawdziwych danych organizacji — rola, znaleziska bieżącego tygodnia, przebiegi, weryfikacje RED TEAM i decyzje GUARDIAN. Brak aktywności to jawny stan, nie wymyślona liczba. Tryb pokazu dla klienta maskuje kwoty, a link pokazu jest tylko do odczytu i wygasa po 7 dniach.",
      "Centrum powiadomień z regułami „nie przeszkadzać”: godziny ciszy per użytkownik, kategorie przebijające ciszę (domyślnie bezpieczeństwo i termin ustawowy) oraz opcjonalne podsumowanie dzienne zamiast seryjnych alertów — digest buduje się wyłącznie z istniejących powiadomień.",
      "Eskalacja alertów krytycznych: polityka z progami (termin ustawowy < 24 h, oczekująca akceptacja PCAFE, zdarzenia bezpieczeństwa), ciszą nocną połączeń i dziennym limitem prób. Kanał głosowy przez CORE pokaże status „nieskonfigurowany”, dopóki mostek głosowy CORE nie ruszy — SALDO nie udaje połączenia; do tego czasu działa fallback push/SMS.",
      "Tryb skupienia na kolejce akceptacji: jedna decyzja naraz, duże liczby, nawigacja strzałkami i wyjście Esc — pokazuje całą kolejkę, niczego nie ukrywa.",
      "Paczka miesiąca dla klienta biura jednym kliknięciem: rejestry faktur (CSV + XML FA(3)), transakcje bankowe, dokumenty okresu i obowiązki podatkowe jako jeden ZIP z manifestem i sumami SHA-256; operacja trafia do audytu.",
      "Biblioteka szablonów szybkich odpowiedzi w ściganiu dokumentów (PL/EN) z polami sprawy {klient}, {okres}, {pozycja}, {biuro} — wysyłka dotychczasowymi kanałami.",
      "Styl LUMEN+: delikatny przepływ światła wzdłuż linii płynności (tylko tryb ciemny, zamrożony przy ograniczonym ruchu), świetlne przejścia między ekranami tam, gdzie platforma je wspiera, oddychające skeletony i wyrównany rytm mikrotypografii głównych tras.",
    ],
    pointsEn: [
      "New “SALDO Team” screen: all collective agents (21) as a live showcase on the organization's real data — role, this week's findings, runs, RED TEAM verifications and GUARDIAN decisions. No activity is an explicit state, never an invented number. The client showcase mode masks amounts, and a showcase link is read-only and expires after 7 days.",
      "Notification centre with do-not-disturb rules: per-user quiet hours, categories that break the quiet (security and statutory deadlines by default) and an optional daily digest instead of serial alerts — the digest is built only from existing notifications.",
      "Critical-alert escalation: a policy with thresholds (statutory deadline < 24 h, a waiting PCAFE approval, security events), call quiet hours and a daily attempt limit. The voice channel through CORE shows “not configured” until the CORE voice bridge goes live — SALDO never fakes a call; until then the push/SMS fallback works.",
      "Focus mode on the approval queue: one decision at a time, large numbers, arrow-key navigation and Esc to exit — it shows the whole queue and hides nothing.",
      "Month package for an office client in one click: invoice registers (CSV + FA(3) XML), bank transactions, period documents and tax duties as one ZIP with a manifest and SHA-256 checksums; the operation lands in the audit log.",
      "Quick-reply template library for document chasing (PL/EN) with the case fields {klient}, {okres}, {pozycja}, {biuro} — sent through the existing channels.",
      "LUMEN+ style: a gentle flow of light along the liquidity line (dark mode only, frozen under reduced motion), light transitions between screens where the platform supports them, breathing skeletons and an even micro-typography rhythm on the main routes.",
    ],
  },
  {
    version: "1.11",
    date: "2026-12-15",
    titlePl: "Cykl życia firmy: zawieszenie, zamknięcie, likwidacja",
    titleEn: "Company lifecycle: suspension, closure, liquidation",
    pointsPl: [
      "Nowy ekran „Cykl życia firmy”: zawieszenie i wznowienie JDG, zamknięcie JDG, likwidacja spółki z o.o. oraz rozwiązanie fundacji i fundacji rodzinnej jako sprawy z checklistą etapów i terminami typowanymi (ustawowy/urzędowy/wewnętrzny) ze źródłami prawnymi.",
      "Etapy mają bramki: etapu nie ukończysz bez wymaganego dokumentu ani bez potwierdzonego złożenia. Dokumenty generują się z danych: remanent z sald magazynu co do grosza, wykaz składników majątku (art. 24 ust. 3a PIT), rozliczenie VAT remanentu (art. 14 ustawy o VAT), treść ogłoszenia MSiG, dane do wyrejestrowania ZUS.",
      "Złożenia do CEIDG/KRS/ZUS wykonujesz sam oficjalnymi kanałami — SALDO nie składa wniosków i tego nie udaje; status „złożone” istnieje wyłącznie z dowodem (data + sygnatura/UPO). Przy likwidacji spółki silnik pilnuje terminów z ogłoszenia MSiG: 3 miesiące dla wierzycieli i zakaz podziału majątku przed 6 miesiącami, z sumą udziałów co do grosza.",
      "Po zakończeniu zamknięcia/likwidacji/rozwiązania organizacja przechodzi w SALDO w tryb tylko do odczytu z eksportem danych i retencją dokumentacji co najmniej 5 lat. Zakres CIT przy likwidacji jest oznaczony wprost jako brak reguł Tax Engine — SALDO nie liczy podatku bez zweryfikowanych reguł.",
    ],
    pointsEn: [
      "New “Company lifecycle” screen: sole-trader suspension and resumption, sole-trader closure, limited-company liquidation and foundation/family-foundation dissolution as cases with stage checklists and typed deadlines (statutory/official/internal) with legal sources.",
      "Stages are gated: you cannot complete a stage without the required document or a confirmed filing. Documents generate from data: the stocktake from warehouse balances to the grosz, the asset list (Article 24(3a) PIT Act), the stocktake VAT settlement (Article 14 VAT Act), the MSiG announcement text and ZUS deregistration data.",
      "You file with CEIDG/the KRS/ZUS yourself through official channels — SALDO does not file applications and does not pretend to; a “filed” status exists only with evidence (date + reference/UPO). In a company liquidation the engine guards the deadlines from the MSiG announcement: 3 months for creditors and no asset distribution before 6 months, with shares summing to the grosz.",
      "After a closure, liquidation or dissolution completes, the organization in SALDO becomes read-only with data export and records retained for at least 5 years. The CIT scope in liquidation is explicitly marked as missing Tax Engine rules — SALDO does not compute a tax without verified rules.",
    ],
  },
  {
    version: "1.10",
    date: "2026-12-15",
    titlePl: "Mózg CORE w SALDO",
    titleEn: "The CORE brain inside SALDO",
    pointsPl: [
      "Nowy ekran „Mózg CORE”: sprawę możesz wysłać do piramidy agentów CORE (szablony: badanie firmy/kontrahenta, skan rynku), a wynik wraca wyłącznie jako propozycja w kolejce akceptacji — mózg niczego w SALDO nie wykonuje sam.",
      "Do CORE wychodzi tylko kontekst zadania (numer i tytuł sprawy po usunięciu PESEL, NIP i e-maili, kategoria, rodzaj instytucji). Decyzja człowieka przy propozycji wraca do CORE jako feedback, na którym mózg uczy się na błędach.",
      "Panel pokazuje status połączenia, mapowanie organizacji, licznik zadań i kill switch integracji. Bez konfiguracji po stronie serwera ekran pokazuje jawny status core_not_configured, a SALDO działa w pełni samodzielnie.",
      "Ekran /future pokazuje trafność prognoz mózgu (rozliczenia FORECAST z CORE, ze średnim wynikiem Briera) — liczbę z CORE, nie liczoną lokalnie; bez połączenia sekcja uczciwie mówi, że jest niedostępna.",
    ],
    pointsEn: [
      "New “CORE brain” screen: you can send a case to the CORE agent pyramid (templates: company/counterparty research, market scan), and the result returns only as a proposal in the approval queue — the brain never executes anything in SALDO by itself.",
      "Only task context leaves for CORE (case number and title with PESEL, tax IDs and e-mails removed, category, institution kind). The human decision on a proposal returns to CORE as feedback the brain learns from.",
      "The panel shows connection status, the organization mapping, a task counter and an integration kill switch. Without server-side configuration the screen shows an explicit core_not_configured status and SALDO works fully on its own.",
      "The /future screen shows the brain's forecast accuracy (CORE FORECAST settlements with mean Brier score) — a number from CORE, not computed locally; without a connection the section honestly says it is unavailable.",
    ],
  },
  {
    version: "1.9",
    date: "2026-12-15",
    titlePl: "Pojazdy, paliwo, kilometrówka i delegacje",
    titleEn: "Vehicles, fuel, mileage log and business trips",
    pointsPl: [
      "Nowy moduł Pojazdy i paliwo: ewidencja pojazdów z formą własności i sposobem używania, a odliczenia VAT i kosztów liczy silnik reguł z podstawami prawnymi (50%/100% VAT, 75%/20%/100% kosztu). Deklarowane 100% bez VAT-26 i ewidencji przebiegu jest blokowane z powodem, nie obniżane po cichu.",
      "Faktury paliwowe z KSeF/OCR z numerem rejestracyjnym w treści dostają propozycję przypisania do pojazdu — zatwierdzasz ją Ty, a koszt trafia do księgowości wyłącznie jako propozycja dekretacji. Karty paliwowe importujesz plikiem CSV, a spalanie ponad normę pojazdu zgłasza się liczbowym alertem do weryfikacji.",
      "Kilometrówka ze stawkami z rozporządzenia (0,89/1,15 zł za km wg pojemności silnika), szablonami tras powtarzalnych i miesięcznym zestawieniem do rozliczenia jako dokument.",
      "Delegacje jako sprawy: diety krajowe 45 zł i zagraniczne z tabeli rozporządzenia, ryczałty noclegowe i limity hoteli, zaliczka i rozliczenie z różnicą do dopłaty albo zwrotu. Termin rozliczenia jest oznaczony uczciwie jako wewnętrzny.",
    ],
    pointsEn: [
      "New Vehicles and fuel module: a vehicle register with ownership and usage mode, while VAT and cost deductions are computed by the rules engine with legal bases (50%/100% VAT, 75%/20%/100% cost). A declared 100% without VAT-26 and a mileage log is blocked with a reason, never silently reduced.",
      "Fuel invoices from KSeF/OCR carrying the plate in their text get a vehicle-assignment proposal — you approve it, and the cost reaches accounting only as a posting proposal. Fuel cards import from CSV, and consumption above the vehicle's norm raises a numeric alert to verify.",
      "Mileage log with regulation rates (PLN 0.89/1.15 per km by engine capacity), repeat-route templates and a monthly settlement summary as a document.",
      "Business trips as cases: domestic per-diem PLN 45 and foreign rates from the regulation table, night lump sums and hotel caps, an advance and a settlement showing a top-up or a refund. The settlement deadline is honestly typed as internal.",
    ],
  },
  {
    version: "1.8",
    date: "2026-12-15",
    titlePl: "LUMEN — światło przechodzące przez księgę",
    titleEn: "LUMEN — light passing through a ledger",
    pointsPl: [
      "Nowy autorski styl SALDO: LUMEN. Na pulpicie każdego profilu płynie żywa linia płynności — prawdziwa prognoza przepływu pieniędzy narysowana światłem w kolorze Twojej organizacji, z ciepłym punktem przy najbliższym terminie ustawowym.",
      "Gdy SALDO nie ma jeszcze danych, linia odpoczywa i mówi wprost „brak danych” — nigdy nie rysuje wymyślonego wykresu. Ta sama linia wita Cię na ekranie logowania jako znak SALDO.",
      "Potwierdzone dokumenty i faktury z UPO noszą świetlną pieczęć dowodu obok tekstowego statusu, a kolejka oczekujących zatwierdzeń świeci miękką poświatą, dopóki coś czeka na Twoją decyzję.",
      "Kwoty kluczowe są teraz ustawione lekkim, świetlnym krojem, a ekrany wchodzą ruchem wiązki światła. Tryb wysokiego kontrastu i ograniczony ruch działają jak wcześniej: grubsza linia, zero poświaty, wszystko statyczne.",
    ],
    pointsEn: [
      "A new signature SALDO style: LUMEN. Every profile dashboard now carries a living liquidity line — the real cash-flow forecast drawn as light in your organization's colour, with a warm point at the nearest statutory deadline.",
      "When SALDO has no data yet, the line rests and says “no data” out loud — it never draws an invented chart. The same line greets you on the login screen as the SALDO sign.",
      "Confirmed documents and invoices with a UPO carry a luminous evidence seal next to their text status, and the pending-approvals queue glows softly while anything waits for your decision.",
      "Key amounts now use a light, luminous typeface and screens arrive with a beam-of-light motion. High-contrast mode and reduced motion work as before: a thicker line, no glow, everything static.",
    ],
  },
  {
    version: "1.7",
    date: "2026-12-15",
    titlePl: "Premium: wyszukiwarka, Dzień w SALDO i płynność",
    titleEn: "Premium: search, Your Day in SALDO and smoothness",
    pointsPl: [
      "Wyszukiwarka globalna pod Ctrl+K (przycisk „Szukaj w SALDO” u góry): znajdziesz fakturę, kontrahenta, sprawę, zadanie i dokument z własnej organizacji oraz szybko przejdziesz do ekranów.",
      "Centrum dowodzenia otwiera „Dzień w SALDO”: najważniejsze dziś według stałych reguł — najbliższy termin ustawowy, oczekująca akceptacja, ryzyko płynności z prognozy i przeterminowane należności — każda pozycja z liczbą, źródłem i linkiem.",
      "Ekrany ładują się szkieletami zamiast pustych paneli, długie listy (powyżej 200 pozycji) przewijają się płynnie dzięki wirtualizacji, a samouczek pokazuje aktualne zrzuty ekranu po redesignie.",
      "Kolejka offline przyjmuje teraz także zadania — ze statusem „oczekuje na synchronizację”. Operacje finansowe nadal nie działają offline i nie są kolejkowane.",
    ],
    pointsEn: [
      "Global search under Ctrl+K (the “Search SALDO” button at the top): find an invoice, counterparty, case, task or document from your own organization and jump to screens quickly.",
      "The Command Center opens with “Your day in SALDO”: today's most important items by fixed rules — the nearest statutory deadline, a pending approval, liquidity risk from the forecast and overdue receivables — each with its number, source and link.",
      "Screens load with skeletons instead of blank panels, long lists (over 200 items) scroll smoothly thanks to virtualization, and the guide shows current screenshots from after the redesign.",
      "The offline queue now also accepts tasks — labelled “waiting to sync”. Financial operations still do not work offline and are never queued.",
    ],
  },
  {
    version: "1.6",
    date: "2026-12-15",
    titlePl: "Automatyzacja klasy mainstream",
    titleEn: "Mainstream-grade automation",
    pointsPl: [
      "Nowy ekran Automatyzacja: przejmiesz firmę jednym numerem NIP/KRS — SALDO pobierze odpis KRS, dane GUS i status białej listy oraz pokaże propozycję z brakami do Twojej akceptacji.",
      "Kreator sald otwarcia księguje bilans otwarcia tylko przy Wn = Ma co do grosza; kreator spółki S24-ready przygotuje dane i projekt umowy, a wniosek złożysz osobiście w S24.",
      "Monitoring zmian KRS kontrahentów, comiesięczna re-weryfikacja rejestrów, paczki zamknięcia miesiąca do zatwierdzenia, obiegi onboardingu/offboardingu pracowników oraz wstępnie wypełniony PIT roczny z PIT-11.",
    ],
    pointsEn: [
      "New Automation screen: take over a company with a single NIP/KRS number — SALDO fetches the KRS extract, GUS data and white-list status and shows a proposal with gaps for your acceptance.",
      "The opening-balance wizard posts an opening balance only when debits equal credits to the grosz; the S24-ready company wizard prepares data and draft articles, and you file in S24 yourself.",
      "KRS change monitoring for counterparties, monthly registry re-verification, month-close packages for approval, employee onboarding/offboarding flows and a pre-filled annual PIT from PIT-11 forms.",
    ],
  },
  {
    version: "1.5",
    date: "2026-12-15",
    titlePl: "Nowy wygląd premium",
    titleEn: "New premium look",
    pointsPl: [
      "Przeprojektowany interfejs: wyraźna hierarchia typograficzna, spokojne przejścia i nawigacja zawsze pod ręką u góry ekranu.",
      "Każdy profil ma własny charakter pulpitu: PRIVATE ciepły i osobisty, JDG szybki i zadaniowy, COMPANY z gęstymi danymi i KPI, FOUNDATION spokojny i misyjny — kolory organizacji działają jak wcześniej.",
      "Kwoty są bohaterami ekranów finansowych: duże, tabelaryczne liczby i jednoznaczne stany opisane kolorem i tekstem. Tryby jasny, ciemny i wysokiego kontrastu bez zmian.",
    ],
    pointsEn: [
      "A redesigned interface: clear typographic hierarchy, calm transitions and navigation always at hand at the top of the screen.",
      "Each profile has its own dashboard character: PRIVATE warm and personal, JDG fast and task-driven, COMPANY with dense data and KPIs, FOUNDATION calm and mission-led — organization colours work as before.",
      "Amounts are the heroes of financial screens: large tabular figures and unambiguous states described by colour and text. Light, dark and high-contrast modes unchanged.",
    ],
  },
  {
    version: "1.4",
    date: "2026-12-15",
    titlePl: "Kalkulator finansowania",
    titleEn: "Financing calculator",
    pointsPl: [
      "Nowy ekran Finansowanie: policz koszt faktoringu dla swojej faktury u pięciu dostawców z opublikowanych taryf — ranking po pełnym koszcie, z warunkami i źródłem każdej taryfy.",
      "Kalkulator pożyczki z harmonogramem rat; dostawca bez opublikowanej taryfy pokazuje wycenę indywidualną zamiast zgadywanej ceny.",
      "Ubezpieczenia porównasz zakresowo z odesłaniem do ubezpieczyciela — SALDO nie sprzedaje polis. Po skorzystaniu z finansowania zarejestrujesz koszt, a SALDO przygotuje propozycję dekretacji do zatwierdzenia.",
    ],
    pointsEn: [
      "New Financing screen: price factoring for your invoice across five providers from published tariffs — ranked by total cost, with conditions and the source of every tariff.",
      "A loan calculator with an instalment schedule; a provider without a published tariff shows an individual quote instead of a guessed price.",
      "Insurance is compared by scope with a link to the insurer — SALDO sells no policies. After using financing, record the cost and SALDO prepares a posting proposal for approval.",
    ],
  },
  {
    version: "1.3",
    date: "2026-12-14",
    titlePl: "Magazyn Base i kolory organizacji",
    titleEn: "Base warehouse and organization colours",
    pointsPl: [
      "Integracje magazynowe: połączenie Base (BaseLinker) synchronizuje zamówienia, faktury i stany; konflikty stanów rozstrzygasz jawnie albo wybierasz źródło prawdy.",
      "Import plików magazynowych CSV/XLSX (Base, Subiekt, Optima) z podglądem i raportem błędów per wiersz — zapis dopiero po zastosowaniu importu.",
      "Każda organizacja ma własny kolor interfejsu w rodzinie swojego profilu: trzy spółki to trzy różne kolory, tak samo fundacje. Kolor zmienisz w Ustawieniach.",
    ],
    pointsEn: [
      "Warehouse integrations: the Base (BaseLinker) connection syncs orders, invoices and stock; stock conflicts are resolved explicitly or by a chosen source of truth.",
      "Warehouse file import CSV/XLSX (Base, Subiekt, Optima) with preview and a per-row error report — saving happens only when you apply the import.",
      "Each organization has its own interface colour inside its profile family: three companies means three different colours, likewise foundations. Change it in Settings.",
    ],
  },
  {
    version: "1.2",
    date: "2026-12-14",
    titlePl: "Czysta produkcja i wykrywanie oszczędności",
    titleEn: "Clean production and savings detection",
    pointsPl: [
      "Budżet domowy wykrywa zduplikowane subskrypcje i pokazuje, ile rocznie można zaoszczędzić.",
      "Tryby testowe i dane przykładowe są twardo zablokowane w środowisku produkcyjnym.",
      "Panel administratora pokazuje gotowość produkcyjną konfiguracji (bez wartości sekretów).",
    ],
    pointsEn: [
      "The household budget detects duplicate subscriptions and shows the yearly saving.",
      "Test modes and sample data are hard-blocked in the production environment.",
      "The admin panel shows configuration production readiness (never secret values).",
    ],
  },
  {
    version: "1.1",
    date: "2026-12-14",
    titlePl: "Dane firmy po NIP z GUS",
    titleEn: "Company data by NIP from GUS",
    pointsPl: [
      "Wpisz NIP kontrahenta, organizacji albo nabywcy na fakturze — SALDO pobierze dane z rejestru REGON i pokaże różnice przed zapisem.",
      "Weryfikacja łączona sprawdza REGON, białą listę VAT, VIES, KRS i CEIDG oraz sygnalizuje rozbieżności między rejestrami.",
    ],
    pointsEn: [
      "Enter a counterparty, organization or invoice buyer NIP — SALDO fetches REGON data and shows differences before saving.",
      "Combined verification checks REGON, the VAT white list, VIES, KRS and CEIDG and flags mismatches between registers.",
    ],
  },
  {
    version: "1.0",
    date: "2026-12-14",
    titlePl: "Pomoc, prywatność i panel administratora",
    titleEn: "Help, privacy and the admin panel",
    pointsPl: [
      "Centrum pomocy z instrukcją krok po kroku i zrzutami ekranu (dane przykładowe konta szkoleniowego).",
      "Baner zgody na ciasteczka z rejestrem zgodnym z kodem oraz centrum RODO z żądaniami i terminem odpowiedzi 30 dni.",
      "Każdy profil ma własny kolor, ikonę i etykietę: PRIVATE, JDG, COMPANY i FOUNDATION nie da się pomylić.",
    ],
    pointsEn: [
      "Help centre with step-by-step instructions and screenshots (sample data of a training account).",
      "Cookie consent banner with a register matching the code, and a GDPR centre with requests and a 30-day response deadline.",
      "Each profile has its own colour, icon and label: PRIVATE, JDG, COMPANY and FOUNDATION cannot be confused.",
    ],
  },
];
