# Premium Masterpiece — warstwa doświadczenia (migracja 0054)

Przyrost doświadczenia, wydajności i kompletności na fundamencie
redesignu premium i pakietu automatyzacji (migracja 0053). Bez zmian
logiki księgowej i podatkowej oraz biznesowego API — wyłącznie nowe
powierzchnie odczytu, warstwa prezentacji i jedna migracja poszerzająca
kolejkę offline o bezpieczny rodzaj `task`.

## Command Palette (Ctrl/Cmd+K)

- `src/app/CommandPalette.tsx` — pasek z przyciskiem „Szukaj w SALDO”
  i dialog globalnej wyszukiwarki, montowany w `src/app/layout.tsx`.
  Ukryty na ścieżkach publicznych i bez wybranej organizacji.
- Prawdziwe API: `GET /api/search` (`src/app/api/search/route.ts`,
  `src/server/search/service.ts`) — wyszukiwanie ILIKE scoped do
  organizacji po fakturach sprzedaży (numer, nabywca), kontrahentach
  (nazwa, NIP; bez scalonych), sprawach (numer, tytuł), zadaniach
  komend (oczekujące / w toku / zablokowane) i dokumentach (nazwa
  pliku, Evidence ID). Limit 8 wyników na kategorię
  (`SEARCH_RESULTS_PER_CATEGORY`), dopasowania prefiksowe sortowane
  wyżej. Uprawnienie `command:read` przez `guardOrganization` —
  użytkownik widzi wyłącznie dane swojej organizacji.
- Zapytanie: min. 2 znaki, maks. 100 (`src/domain/search.ts`);
  znaki specjalne LIKE są escapowane. Debounce 200 ms i strażnik
  kolejności odpowiedzi po stronie klienta.
- Akcje nawigacyjne (11 tras) filtrowane lokalnie, pokazywane także
  przy krótkim zapytaniu.
- A11y: `role="dialog" aria-modal`, input `role="combobox"`
  z `aria-activedescendant`, opcje jako przyciski `role="option"`,
  nawigacja strzałkami, Enter otwiera, Esc zamyka.

## „Dzień w SALDO” (Centrum dowodzenia)

- Czysta funkcja `buildDayBrief` (`src/domain/dayBrief.ts`) układa
  dzień z danych komendy (`src/server/command/service.ts`) według
  reguł zapisanych w kodzie (`DAY_BRIEF_RULE_ORDER`) — zero LLM,
  zero losowości, ta sama kolejność przy tych samych danych:
  1. najbliższy otwarty termin ustawowy (`deadlines kind='statutory'`),
  2. wiodąca oczekująca akceptacja (najpierw PCAFE, potem najstarsza),
  3. ryzyko płynności z prognozy bliźniaka — tylko gdy saldo startowe
     jest znane i prognoza pokazuje ujemne saldo (data pierwszego
     ujemnego dnia albo ujemne minimum wariantu bazowego),
  4. przeterminowane należności — agregat zgodny z windykacją (brutto
     z korektami minus potwierdzone dopasowania bankowe i alokacje
     kapitału; termin = `payment_due_date` albo wystawienie + 14 dni).
- Każdy element ma liczbę (kwota w groszach / data), źródło opisane
  po polsku (`sourcePl`) i link do ekranu źródłowego. Brak danych =
  jawny pusty stan, nie wymyślony wpis.

## Ładowanie i płynność

- `src/app/Skeleton.tsx` — szkielety ładowania z `role="status"`
  (m.in. Centrum dowodzenia i lista dokumentów zamiast pustych
  stanów); animacja wyłączona przy `prefers-reduced-motion`.
- Optymistyczne odświeżanie TYLKO dla operacji bezpiecznych:
  ukończenie zadania w Centrum dowodzenia (cofnięcie przy błędzie)
  i wstawienie zaakceptowanego dokumentu z odpowiedzi serwera.
  Dekretacje, płatności i pozostałe operacje finansowe zawsze czekają
  na odpowiedź serwera — bez wyjątków.
- `src/app/VirtualList.tsx` — wirtualizacja list powyżej 200 pozycji
  (`VIRTUALIZE_THRESHOLD`), technika spacerów z pomiarem prawdziwych
  wysokości wierszy i overscanem 600 px. Podpięta pod dokumenty,
  faktury i transakcje bankowe. Kompromis świadomy: wiersze poza
  oknem widoku nie istnieją w DOM (wyszukiwarka przeglądarki ich nie
  widzi); listy do 200 pozycji renderują się w całości jak dawniej.

## Budżet wydajności — egzekwowany

- Progi w `perf-budget.json`, pomiar `node scripts/perf-budget.mjs`
  po `npm run build`: suma gzip plików JS trasy z
  `.next/app-build-manifest.json` (tak raportuje First Load JS sam
  Next). Przekroczenie = exit 1. Podniesienie progu wymaga zmiany
  tego dokumentu w tym samym commicie.
- Pomiar 2026-12-15 (po przyroście) i progi (pomiar + ~12%):

  | trasa | przed (redesign) | po (pomiar) | próg |
  |---|---|---|---|
  | / | 119 kB | 116,3 kB | 130 kB |
  | /command | 113 kB | 111,4 kB | 125 kB |
  | /invoices | 124 kB | 122,4 kB | 137 kB |
  | /documents | — | 112,8 kB | 127 kB |
  | /banking | — | 119,4 kB | 134 kB |
  | /financing | 116 kB | 113,0 kB | 127 kB |
  | shared | 103 kB | 103 kB | — |

  First Load JS nie urósł na żadnej mierzonej trasie mimo nowych
  powierzchni (paleta ładuje się w ramach istniejącego layoutu).

## PWA offline — uczciwe granice

- Migracja `0054_offline_task_kind.sql` poszerza CHECK kolejki
  offline o rodzaj `task` (dodanie zadania). Pozycje kolejki mają
  jawny status „Oczekuje na synchronizację” na ekranie ustawień
  aplikacji.
- Operacje finansowe offline są ZABRONIONE i nigdy nie trafiają do
  kolejki: `OFFLINE_FORBIDDEN_KINDS` w `src/domain/pwa.ts`
  (payment, transfer, posting, invoice, invoice-issue, ksef-submit,
  payroll, tax-filing) z komunikatem wyjaśniającym — odrzucenie jest
  jawne, nie udawane jako sukces.

## Screeny samouczka i wersja instrukcji

- Moduły `src/guide-images/` (25 plików) przeniesione 1:1 z kopii
  roboczej po odświeżeniu screenów 2026-12-15 — /help pokazuje nowe
  ujęcia po redesignie. `HELP_GUIDE_VERSION` 1.6 → 1.7, wpis
  changelog 1.7 (PL/EN) i nowe zadanie pomocy „global-search”.

## Weryfikacja (2026-12-15)

- Testy jednostkowe: 885 (846 zaliczonych, 0 fail, 39 skip);
  przed przyrostem 871/832. Nowe: `tests/premium-experience.test.ts`
  (reguły dnia, normalizacja wyszukiwania, offline, budżet).
- E2E: 443 kroki PASS (przed: 435; +7 kroków PREMIUM: wyszukiwanie
  i izolacja tenanta na /api/search, dayBrief z akceptacją,
  offline task utworzony, offline payment odrzucony 400).
- services-db: 39/39. A11y: 68 stron, 0 naruszeń. Typecheck czysty.
- Skaner i18n: 0 twardych stringów na nowych powierzchniach.

## Ograniczenia

- Paleta nie ma asercji HTML w e2e — wyzwalacz renderuje się po
  stronie klienta dopiero po pobraniu organizacji; API wyszukiwania
  jest pokryte e2e w pełni.
- Wirtualizacja: wiersze poza oknem nie ma w DOM (patrz wyżej).
- Budżet wydajności mierzy First Load JS, nie czasy interakcji;
  progi dotyczą sześciu głównych tras.
