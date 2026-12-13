# SALDO Etap V — i18n EN i wielowalutowość

Stan: **tłumaczenia EN ukończone** (2026-12-13). Wszystkie 32 ekrany UI,
treści generowane (briefing, ustalenia agentów, pakiety decyzyjne,
alerty), błędy API i strony prawne działają po angielsku; świadome
wyjątki są wypisane na końcu sekcji i18n.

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
- Błędy API zwracają `{ error, code, locale }`; `code` to klucz
  słownika (np. `error.fxRateMissing`, `error.baseCurrencyLocked`) albo
  `error.localized` dla komunikatów tłumaczonych słownikiem fraz.
- E-maile transakcyjne PL/EN: weryfikacja adresu, reset hasła, zmiana
  hasła i powitalny według preferencji użytkownika; zaproszenie według
  języka organizacji. Briefing w całości według języka organizacji.

### Pokrycie tłumaczeń

- Przed: **3 z 32 ekranów w pełni, 6 z 32 dotkniętych i18n (19%)**.
- Po: **32 z 32 ekranów** — pulpit/nawigacja, logowanie, rejestracja,
  reset i weryfikacja e-mail, onboarding, billing, dokumenty i kolejka
  weryfikacji ekstrakcji, faktury, KSeF, bankowość, Digital Twin/Future,
  agenci i pamięć doświadczeń, podatki, księgowość, NGO, raporty,
  strategia (CEO/STRATEGIST/RED TEAM/GUARDIAN), SCOUT/LEGAL, OPERATOR,
  LEARNING, autonomia/mandaty/PCAFE, briefing, AI Router, ustawienia
  (bezpieczeństwo, członkowie, prywatność, system), strony prawne,
  stany puste i komunikaty sukcesu/błędu w UI.
- Mechanizm: słownik fraz, w którym **polski tekst źródłowy jest
  kluczem** (`src/domain/i18n-phrases-ui.ts` dla klienta,
  `src/domain/i18n-phrases.ts` pełny, serwerowy). Angielski jest
  typowanym `Record<PhraseKey, string>` — brak tłumaczenia to błąd
  kompilacji. Szablony używają placeholderów `{0}`, `{1}`, …
- UI: `ph("Polski tekst", ...wartości)` z `src/app/i18n-client.ts`.
  `LocaleProvider` dostaje locale rozwiązane na serwerze; pierwszy
  render klienta odpowiada polskiemu SSR, dla angielskiego poddrzewo
  remountuje się raz z ustawionym locale (bez błędów hydracji).
  Mapy etykiet na poziomie modułu używają getterów, żeby ewaluowały
  się po ustawieniu locale, nie przy imporcie.
- Treści generowane i zapisane wcześniej po polsku (ustalenia agentów,
  pakiety decyzyjne, pozycje briefingu, etykiety w odpowiedziach API)
  tłumaczy `translatePhrase`/`localizeDeep`
  (`src/domain/phrase.ts`): dokładne dopasowanie, potem wzorzec
  szablonu z wartościami osadzonymi w tekście. Identyfikatory, statusy,
  kody, NIP/IBAN, nazwy prawne i dane użytkownika nie są tłumaczone.
- Briefing generowany jest w języku organizacji: nagłówek, sekcje
  i pozycje (w tym linie aktywności, autonomii i LEARNING).
- Błędy API zwracają `{ error, code, locale }` we wszystkich
  endpointach rdzenia biznesowego; komunikat jest w języku użytkownika
  (cookie > Accept-Language > PL), a sukcesy API są lokalizowane
  głęboko (`localizePayload`).
- Alerty operatorskie: `SALDO_ALERT_LANGUAGE=en` przełącza alerty
  (webhook/e-mail/panel) na angielski.
- Dokumenty prawne `/legal/*`: wersja EN to tłumaczenie informacyjne
  z jawną klauzulą, że **wersja polska jest wiążąca**; treść PL bez
  zmian, nadal szkic do prawnika.
- Test pokrycia `tests/i18n-coverage.test.ts` + skaner
  `scripts/i18n-scan.mjs` (`node scripts/i18n-scan.mjs .`) wykrywają
  twarde polskie stringi w komponentach UI poza `ph()`/`t()`
  (allow-lista: marki i akronimy — SALDO, KSeF, NGO, VAT, NIP, ZUS,
  PIT, CIT, BLIK, Stripe itd.). Wynik: **0** twardych stringów.
  Test pilnuje też kompletności słowników, zgodności placeholderów,
  angielskiego briefingu i klauzuli prawnej.

### Glosariusz terminologii finansowej EN

| PL | EN |
|---|---|
| należności | receivables |
| zobowiązania | payables / liabilities |
| rozrachunki | settlements |
| dekretacja | posting |
| plan kont | chart of accounts |
| zestawienie obrotów i sald | trial balance |
| zapis księgowy | journal entry |
| Wn / Ma | Dr / Cr |
| faktura sprzedażowa / zakupowa | sales / purchase invoice |
| kontrahent | counterparty |
| płynność | liquidity |
| gotówka / środki pieniężne | cash |
| marża | margin |
| przychody / koszty | revenue / costs |
| dotacja | grant |
| wkład własny | own contribution |
| koszty kwalifikowalne | eligible costs |
| mandat | mandate |
| pakiet dowodowy / decyzyjny | evidence package / decision package |
| ustalenie (agenta) | finding |
| okres karencji | grace period |
| okres próbny | trial period |
| tylko do odczytu | read-only |
| wyciąg bankowy | bank statement |
| przelew | bank transfer |
| termin płatności | payment due date |
| przeterminowane | overdue |
| obowiązek (podatkowy) | (tax) obligation |
| regulamin | terms and conditions |
| polityka prywatności | privacy policy |
| zgoda | consent |
| podprocesor | sub-processor |
| retencja | retention |
| właściciel | owner |
| księgowość | accounting |
| rola podgląd | viewer role |
| spółka / fundacja / stowarzyszenie | company / foundation / association |
| ryczałt | lump-sum tax |
| składki | contributions |
| środki trwałe / amortyzacja | fixed assets / depreciation |
| różnice kursowe | exchange differences |
| waluta bazowa | base currency |
| bufor | buffer |
| próg rentowności | break-even point |
| wiekowanie | ageing |
| szansa | opportunity |
| scenariusz | scenario |
| krytyczne / ostrzeżenie | critical / warning |
| rekomendacja | recommendation |
| kolejka / harmonogram / przebieg | queue / schedule / run |
| skuteczność / dryf / strojenie | effectiveness / drift / tuning |
| odwołanie / wstrzymanie | revocation / pause (suspension) |

### Świadome wyjątki

- Dane użytkownika i nazwy własne (nazwy firm, kontrahentów, tytuły
  przelewów, nazwy dokumentów) nie są tłumaczone.
- Symbol waluty `zł` i akronimy polskie (KSeF, ZUS, NIP, VAT, CIT,
  PIT, JPK, CRBR, OPP, NGO, JDG, BLIK, IBAN, MFA, PCAFE) zostają.
- Nazwy elementów schematu FA(3) XML są polskie z definicji KSeF.
- Wewnętrzne kody audytu/logów i statusy maszynowe bez tłumaczenia.
- Pakiet eksportu RODO (CSV/README) i drukowalne eksporty HTML
  raportów/NGO generowane są po polsku (dane, nie UI).
- Podsumowanie AI w briefingu: język zależy od dostawcy/modelu;
  nagłówek i oznaczenie „niezweryfikowane” są lokalizowane.
- Wersja polska dokumentów prawnych jest wiążąca (patrz wyżej).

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
