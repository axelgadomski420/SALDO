# SALDO Etap V — i18n EN i wielowalutowość

Stan: **rozpoczęty** (migracja `0010`). Rdzeń UI i przepływ walutowy są
wdrożone; pełne tłumaczenie wszystkich ekranów nie jest jeszcze zrobione
i jest raportowane poniżej wprost, bez udawania kompletności.

## i18n

- Słowniki typowane: `src/domain/i18n.ts`. Polski jest źródłem kluczy,
  angielski jest `Record<MessageKey, string>` — brak klucza EN to błąd
  kompilacji TypeScript, a test `tests/i18n-currencies.test.ts` pilnuje
  identyczności zbiorów kluczy i niepustych wartości.
- Locale: `pl-PL` (domyślne) i `en-GB`. Wykrywanie w kolejności:
  1. preferencja użytkownika w bazie (`users.preferred_locale`),
  2. cookie `saldo_locale`,
  3. nagłówek `Accept-Language` (z wagami q),
  4. `pl-PL`.
- Przełącznik PL/EN w UI (`LanguageSwitcher`) zapisuje cookie, a dla
  zalogowanego użytkownika także preferencję w bazie
  (`POST /api/settings/locale`).
- Formatowanie liczb, dat i walut przez `Intl` per locale
  (`formatNumber`, `formatDate`, `formatMoneyMinor`), pluralizacja przez
  `Intl.PluralRules` (np. 1 dokument / 3 dokumenty / 5 dokumentów).
- Błędy API rdzenia zwracają `{ error, code, locale }`, gdzie `code` jest
  kluczem słownika (np. `error.fxRateMissing`,
  `error.baseCurrencyLocked`, `error.unauthorized`, `error.forbidden`,
  `error.notFound`, `error.databaseNotConfigured`), a `error` komunikatem
  w języku użytkownika. Starsze endpointy spoza rdzenia nadal zwracają
  sam polski komunikat w polu `error` (kompatybilność wsteczna).
- E-maile transakcyjne PL/EN: weryfikacja adresu, reset hasła, zmiana
  hasła i powitalny według preferencji użytkownika; zaproszenie według
  języka organizacji. Briefing: nagłówek i tytuły sekcji według języka
  organizacji; treść pozycji briefingu pozostaje polska (patrz pokrycie).

### Pokrycie tłumaczeń (uczciwie)

- Słownik rdzenia: **100% kluczy PL = EN** (pilnowane typami i testem).
- Ekrany w pełni przetłumaczone w rdzeniu: pulpit/nawigacja, logowanie,
  rejestracja — **3 z 32 ekranów (9%)**.
- Ekrany częściowo przetłumaczone (nagłówki, akcje, statusy, formatowanie
  Intl; część treści nadal PL): billing, onboarding, ustawienia
  bezpieczeństwa (w tym nowy panel ustawień organizacji) —
  łącznie **6 z 32 ekranów (19%)** dotkniętych i18n.
- Pozostałe ekrany nadal po polsku: księgowość, agenci (+ pamięć), AI
  Router, autonomia, bankowość, briefing, dokumenty (+ weryfikacja),
  Future, KSeF, faktury (poza wyborem waluty), LEARNING, strony prawne,
  NGO, OPERATOR, raporty, reset hasła, SCOUT/LEGAL, członkowie,
  prywatność, system, strategia, podatki, weryfikacja email,
  przyjmowanie zaproszenia.
- Mechanizm jest gotowy na kolejne ekrany: dodanie klucza PL bez EN
  przerywa kompilację, więc pokrycie może tylko rosnąć.

## Wielowalutowość

- Rejestr walut `src/domain/currencies.ts`: PLN, EUR, USD (rozszerzalny),
  każda z minor units = 2. Kwoty zawsze jako integer minor units.
- Kursy NBP tabela A z istniejącego cache `fx_rates` (odświeżanie SCOUT).
  Kurs trzymany jako integer micro-PLN za jednostkę waluty
  (4,312300 zł/EUR = 4 312 300); przeliczenie BigInt z jednym
  zaokrągleniem half-up do grosza.
- **Reguła kursu VAT (art. 31a ustawy z 11 marca 2004 r. o podatku od
  towarów i usług):** kwoty określające podstawę opodatkowania w walucie
  obcej przelicza się według kursu średniego NBP ogłoszonego na ostatni
  dzień roboczy poprzedzający dzień powstania obowiązku podatkowego
  (ust. 1); gdy faktura wystawiona przed powstaniem obowiązku —
  na ostatni dzień roboczy poprzedzający dzień wystawienia (ust. 2).
  SALDO stosuje kotwicę = wcześniejsza z dat (wystawienia, sprzedaży/
  obowiązku) i ostatni polski dzień roboczy przed nią (kalendarz świąt
  z Tax Engine). Źródło tekstu przepisu zweryfikowane 2026-12-13:
  https://vatreview.com/poland/laws/vat-act/provision-pl-vat-art-31a/
  (alternatywy EBC z ust. 1 zd. 2 i zasad podatku dochodowego z ust. 2a
  SALDO nie stosuje).
- Faktury sprzedażowe EUR/USD: tworzenie wymaga dokładnego kursu z dnia
  kotwicy w cache; brak kursu = jawne `422 error.fxRateMissing`, faktura
  nie powstaje z zgadniętym kursem. Zapisywane: waluta, kurs, data kursu,
  numer tabeli, kwoty bazowe PLN (netto/VAT/brutto).
- Faktury zakupowe EUR/USD (ekstrakcja PDF/XML, import CSV): przeliczane
  tą samą regułą; bez kursu zapisywane jako jawnie niewycenione
  (`base_*_minor = NULL`) i pomijane w VAT/księgowości z ostrzeżeniem,
  dopóki kurs nie będzie dostępny i dokument nie zostanie ponownie
  potwierdzony.
- Tax Engine, dekretacja, rejestry VAT, raporty i Twin używają kwot
  bazowych PLN; kwoty walutowe nigdy nie są sumowane jako grosze.
- FA(3) XML dla waluty obcej: `KodWaluty` = waluta faktury, `P_14_xW` =
  VAT przeliczony na PLN, `KursWaluty` na pozycjach. **Nie zwalidowano
  jeszcze wobec oficjalnego XSD ani na koncie testowym KSeF** — wysyłka
  walutowa do KSeF wymaga weryfikacji schematu przed użyciem produkcyjnym.
- Zrealizowane różnice kursowe: przy potwierdzeniu dopasowania płatności
  w walucie faktury (także częściowej) powstaje propozycja w
  `fx_differences` (kurs księgowania vs kurs NBP z ostatniego dnia
  roboczego przed datą księgowania płatności) i propozycja dekretacji
  Wn/Ma 130/750 (zysk należności), 201/750 (zysk zobowiązania),
  751/200 (strata należności), 751/130 (strata zobowiązania).
  Księgowanie nadal wymaga człowieka albo mandatu PCAFE.
  Płatność w PLN za fakturę walutową nie ujawnia rozliczonej kwoty
  oryginalnej, więc różnica nie jest z niej zgadywana — to świadome
  ograniczenie do decyzji księgowej.
- Raporty: waluta bazowa organizacji w nagłówku, sekcja ekspozycji
  walutowej (gotówka/należności/zobowiązania/netto per waluta, kurs i
  data kursu, netto PLN albo jawny brak wyceny) w JSON, CSV i HTML.
  Kwoty raportu pozostają w PLN (walucie księgowej); waluta bazowa
  inna niż PLN jest raportowana, ale przeliczanie całego raportu na nią
  nie jest jeszcze wdrożone.
- Twin: gotówka per waluta z ekwiwalentem PLN po ostatnim kursie NBP
  i datą kursu; waluta bez kursu = `valued: false`, nie wchodzi do sumy.
  Przepływy i prognoza liczone z transakcji PLN.

## Organizacja

- `base_currency` domyślnie PLN, wybieralna przy tworzeniu (onboarding)
  i zmienialna tylko przed pierwszą transakcją (transakcja bankowa,
  faktura sprzedażowa/zakupowa albo wpis księgowy); potem jawne
  `409 error.baseCurrencyLocked` — historia nie jest redenominowana.
- `language` organizacji (pl/en) dla dokumentów i briefingu, `locale`
  organizacji; ustawienia w panelu ustawień i przez
  `GET/PUT /api/organizations/:id/settings` (PUT: `organization:manage`).

## Pominięcia / następne kroki

- Tłumaczenie pozostałych 26 ekranów i treści pozycji briefingu.
- Walidacja FA(3) walutowego wobec XSD i test na środowisku testowym KSeF.
- Różnice kursowe dla płatności PLN za faktury walutowe (wymaga modelu
  rozliczenia częściowego), korekty walutowe, zaliczki walutowe.
- Raport w całości przeliczony na walutę bazową inną niż PLN.
- Backfill historycznych faktur zakupowych EUR/USD sprzed migracji 0010
  (pozostają niewycenione do ponownego potwierdzenia).
