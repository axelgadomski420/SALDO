# Pobieranie danych po NIP z GUS REGON i weryfikacja łączona kontrahenta

Migracja 0046. Moduł CRM (`src/server/crm/service.ts`,
`src/domain/crm.ts`, `src/app/api/crm/route.ts`, `src/app/crm/page.tsx`)
oraz powierzchnie: kreator profilu organizacji (onboarding), ustawienia
organizacji i formularz faktury sprzedaży.

## GUS BIR 1.1 — fakty zweryfikowane z dokumentacji i na żywo

Usługa BIR jest usługą SOAP 1.2/MTOM pod adresem produkcyjnym
`https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc`:

- `Zaloguj` — klucz użytkownika → identyfikator sesji `sid` (20 znaków),
  sesja ważna 60 minut; `sid` trafia do nagłówka HTTP kolejnych wywołań.
- `DaneSzukajPodmioty` — wyszukiwanie po Nip/Regon/Krs; zwraca m.in.
  pola `Typ` (P — osoba prawna, F — osoba fizyczna) i `SilosID`, które
  wybierają właściwy raport pełny.
- `DanePobierzPelnyRaport(Regon, nazwaRaportu)` — raporty:
  `BIR11OsPrawna` (prefiks pól `praw_`), `BIR11OsFizycznaDzialalnoscCeidg`
  (prefiksy `fiz_`/`fizC_`), `BIR11OsFizycznaDzialalnoscRolnicza`,
  `BIR11OsFizycznaDzialalnoscPozostala`,
  `BIR11OsFizycznaSkreslonaDo20141108` oraz raporty PKD
  (`BIR11OsPrawnaPkd`, `BIR11OsFizycznaPkd`) z flagą przeważającej
  działalności. Raport osoby fizycznej NIE zawiera NIP — NIP pochodzi
  z wyniku wyszukiwania.
- `Wyloguj` — zamknięcie sesji.
- Limity (dokumentacja techniczna BIR): w godzinach 8:00–16:59 maks.
  6000 żądań/h, 120/min, 3/s; poza nimi 8000/h, 150/min. Wywołania
  `Zaloguj`/`Wyloguj` też wliczają się do limitów.
- Brak podmiotu: wiersz `<dane>` z `ErrorCode` 4 i komunikatem
  „Nie znaleziono podmiotu dla podanych kryteriów wyszukiwania.”
- Wygasła sesja: pusta odpowiedź (`<DaneSzukajPodmiotyResult/>`) —
  SALDO wykrywa pusty wynik, loguje się ponownie i powtarza zapytanie
  dokładnie raz.
- Klucz produkcyjny: bezpłatny, na wniosek mailem na
  regon_bir@stat.gov.pl (nazwa podmiotu, REGON, osoba kontaktowa,
  adresy IP serwerów). Zmienna `GUS_BIR_KEY`.

### Środowisko testowe — zweryfikowane na żywo 2026-12-14

Adres `https://wyszukiwarkaregontest.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc`
z publicznym kluczem testowym z instrukcji technicznej BIR
(`abcde12345abcde12345`) odpowiada poprawnie: logowanie zwraca `sid`,
wyszukiwanie po NIP 5261040828 zwraca GŁÓWNY URZĄD STATYSTYCZNY
(REGON 000331501, Typ P, SilosID 6), raport `BIR11OsPrawna` i raport PKD
parsuje się w pełni; dla osoby fizycznej (NIP 9511012345, Typ F,
SilosID 1) raport `BIR11OsFizycznaDzialalnoscCeidg` również. Baza
testowa to migawka z 2014-11-08 z częściowo zanonimizowanymi danymi —
nadaje się do testów integracyjnych, nie do wniosków o podmiotach.
W SALDO włącza ją `GUS_BIR_ENV=test`; interfejs oznacza dane z niej
jako archiwalne. Środowisko produkcyjne pozostaje niezweryfikowane do
czasu uzyskania klucza właściciela (status w macierzy integracji:
IMPLEMENTED_BUT_UNVERIFIED).

Konfiguracja: `GUS_BIR_KEY` (produkcja), `GUS_BIR_ENV=test`
(środowisko testowe z kluczem publicznym), `SALDO_GUS_BIR_URL`
(nadpisanie adresu usługi). Bez klucza i bez trybu testowego status to
jawne `not_configured` wraz z instrukcją uzyskania klucza — w CRM,
onboardingu i fakturze, bez atrap wyników.

## Pobieranie po NIP (akcje API CRM)

- `gus-fetch` { nip, counterpartyId? } — waliduje sumę kontrolną NIP,
  pobiera profil z GUS (wyszukiwanie + raport pełny + PKD), zapisuje
  pobranie w historii `counterparty_registry_fetches` (środowisko,
  status, typ raportu, profil, błąd) i zwraca podgląd różnic
  (`buildRegistryDiff`) względem karty kontrahenta albo pustego
  rekordu. NIC nie zapisuje na karcie ani w profilu organizacji.
- `gus-apply` { fetchId, counterpartyId? | createCounterparty |
  forOrganization } — dopiero akceptacja użytkownika zapisuje dane:
  na istniejącej karcie, jako nowa karta (source `registry`) albo
  w profilu organizacji (legal_name, regon, address_line1). Pobranie
  dostaje znacznik `applied_at`.
- Profil GUS: nazwa, nazwa skrócona, REGON, NIP, KRS (gdy raport go
  niesie), forma prawna (dla osób fizycznych wyprowadzana z SilosID),
  adres siedziby (ulica + numer + lokal), kod pocztowy normalizowany
  do formatu NN-NNN, miejscowość, e-mail, telefon, strona www, data
  wpisu do rejestru, data powstania/rozpoczęcia, zawieszenia,
  wznowienia i zakończenia działalności, status działalności
  (aktywna/zawieszona/zakończona), przeważające PKD.
- Powierzchnie: formularz nowego kontrahenta i karta 360 w CRM,
  krok profilu kreatora onboarding (wypełnia formularz do zapisu),
  ustawienia organizacji (zastosowanie w profilu po akceptacji),
  formularz faktury (nazwa i adres nabywcy po NIP).
- Kolejka wywołań GUS: żądania szeregowane z odstępem co najmniej
  400 ms (poniżej limitu 3/s), sesja buforowana 55 minut.

## Weryfikacja łączona (akcja `verify-combined`)

Jeden przycisk na karcie 360 agreguje rejestry w kolejności:
GUS REGON → biała lista VAT → KRS (gdy karta ma KRS) → CEIDG (gdy GUS
raportuje Typ F) → VIES (gdy karta ma VAT UE). Rejestry bez danych
wejściowych mają jawny status `skipped`, bez klucza/tokenu
`not_configured`. Wynik:

- status per rejestr z dowodem (wiersz w `counterparty_verifications`),
- zgodność nazw/REGON/miejscowości/kodu pocztowego między kartą
  a rejestrami i między rejestrami (`compareRegistryProfiles`;
  normalizacja ignoruje wielkość liter, polskie znaki diakrytyczne,
  interpunkcję i dopiski form prawnych — „Sp. z o.o.” =
  „SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ”),
- rozbieżność rachunków: rachunek na karcie, który nie pochodzi
  z białej listy i na niej nie występuje, jest sygnalizowany z dowodami,
- ocena kompletności: odsetek rejestrów z rozstrzygającą odpowiedzią,
- alerty GUARDIAN (`agent_findings`, deduplikacja po dedupe_key):
  wykreślenie z rejestru VAT — krytyczny; rozbieżność rachunku —
  ostrzeżenie. Wynik łączony zapisywany jest jako dowód o source
  `combined` i widoczny na karcie 360.
- Cache: pojedyncze weryfikacje mają TTL 24 h
  (`counterparty_verifications` po query_date), przycisk łączony
  respektuje cache, a `force` wymusza odświeżenie.

## Testy

- `tests/nip-gus.test.ts` — parsery obu raportów na kształtach
  zweryfikowanych na żywo w środowisku testowym GUS (osoba prawna
  i CEIDG), PKD, błędy (ErrorCode 4, pusta sesja), podgląd różnic,
  rozbieżności nazw/miast/REGON, kompletność.
- `tests/services-db.test.ts` — pobranie → podgląd → zapis po
  akceptacji, historia pobrań, jawny brak podmiotu, status
  nieskonfigurowany bez klucza, weryfikacja łączona z alertami
  GUARDIAN (rozbieżność rachunku i wykreślenie z VAT).
- E2E (`tests/integration/e2e.mjs`, tryb fixture CRM): NIP → dane GUS →
  brak zapisu przed akceptacją → zapis ze źródłem i historią →
  weryfikacja łączona z alertem rozbieżności rachunku.
