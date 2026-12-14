# CRM i kontrahenci

Kartoteka kontrahentów z weryfikacją w rejestrach publicznych,
deterministycznym scoringiem płatniczym, limitami kredytowymi oraz
lekkim CRM (notatki, zadania, przypomnienia, oś czasu, pipeline
ofert). Ekran `/crm` PL/EN, API `/api/crm`, migracja
`0020_crm_counterparties.sql`, uprawnienia `crm:read` / `crm:manage`
(owner/admin/accountant pełne, viewer/agent tylko odczyt).

## Zakres

- **Kartoteka**: rodzaj (klient/dostawca/oba/inny), NIP (suma
  kontrolna), VAT UE, REGON, KRS, forma prawna, adres, kontakty,
  rachunki bankowe (maskowane na listach), tagi, segment, termin
  płatności, limit kredytowy (tryb `warn`/`block`), notatki.
- **Deduplikacja**: jeden żywy rekord per (organizacja, NIP) i per
  (organizacja, VAT UE) — indeksy częściowe w bazie. Samo nazwisko
  nigdy nie identyfikuje rekordu; konsumenci bez numeru podatkowego
  nie są tworzeni automatycznie. **Scalanie** przenosi faktury,
  zamówienia, aktywności, szanse, kontakty, rachunki i weryfikacje,
  uzupełnia braki na rekordzie docelowym i zostawia scalony rekord
  jako ślad audytowy (`merged_into_id`).
- **Automatyczne tworzenie**: faktura sprzedażowa z poprawnym NIP
  nabywcy tworzy/łączy kartę w tej samej transakcji; akcja
  „Uzupełnij z dokumentów" (`sync-documents`) dociąga karty z faktur
  sprzedażowych, zakupowych (KSeF/ekstrakcja) i zamówień sklepowych.
- **Import CSV**: nagłówki PL/EN, przecinek albo średnik, błędy per
  wiersz z numerem linii, duplikaty po NIP/VAT UE pomijane.
- **Karta 360**: kontakty, rachunki, weryfikacje (dowody), faktury
  sprzedażowe/zakupowe, zamówienia sklepowe, oś czasu, szanse,
  scoring i wykorzystanie limitu.
- **CRM lekki**: notatki/zadania/przypomnienia/telefony/spotkania
  z terminami i statusami; pipeline ofert (lead → qualified → offer →
  negotiation → won/lost) z wartością, prawdopodobieństwem (domyślnie
  wg etapu), datą zamknięcia i powiązaniem z zamówieniem/fakturą;
  wartość ważona pipeline. Kampanie marketingowe jawnie poza zakresem.

## Weryfikacja w rejestrach (dowód należytej staranności)

Każda weryfikacja zapisuje wiersz dowodowy
`counterparty_verifications`: źródło, status, datę zapytania,
identyfikator zapytania/konsultacji zwrócony przez rejestr oraz
szczegóły odpowiedzi. Cache 24 h per źródło (wymuszenie `force`).
Zmiana statusu VAT tworzy przypomnienie CRM i wpis audytu. Błąd sieci
zapisuje się jako `error`, nigdy jako status podatnika.

### Biała lista VAT (MF)

- Źródło: Ministerstwo Finansów / KAS, „API Wykazu podatników VAT",
  https://www.gov.pl/web/kas/api-wykazu-podatnikow-vat (dostęp
  2026-12-13). **Adres produkcyjny zmienił się 15.10.2026** na
  `https://wykazpodatnikowvat.mf.gov.pl/api/`; stary
  `wl-api.mf.gov.pl` działał tylko do 1.12.2026, dlatego SALDO używa
  nowego hosta (nadpisywalny `SALDO_WHITE_LIST_API_URL`).
- Metoda `search/nip/{nip}?date=YYYY-MM-DD`: pełny wpis (nazwa,
  statusVat Czynny/Zwolniony/Niezarejestrowany, REGON, KRS, adresy,
  rachunki, daty rejestracji/wykreślenia/przywrócenia) oraz
  `requestId`/`requestDateTime` jako dowód sprawdzenia na dany dzień.
  Wykreślenie bez przywrócenia mapuje się na status `removed`.
- Metoda `check/nip/{nip}/bank-account/{rachunek}?date=...`:
  przypisanie rachunku TAK/NIE + `requestId` — weryfikacja rachunku
  kontrahenta przed przelewem.
- Limity MF: `search` 100 zapytań/dzień (do 30 podmiotów), `check`
  5000 podmiotów, API WL2 50 000/dzień; po wyczerpaniu blokada do
  północy. Cache 24 h w SALDO chroni limit; masowa weryfikacja
  wymagałaby pliku płaskiego MF (poza zakresem).
- Rachunki z białej listy dopisują się do karty z oznaczeniem
  przypisania i identyfikatorem zapytania; dane rejestrowe uzupełniają
  tylko puste pola karty.

### VIES (Komisja Europejska)

- REST `POST https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number`
  (bez klucza). Z danymi pytającego (`requesterMemberStateCode` +
  `requesterNumber` = NIP organizacji) odpowiedź zawiera numer
  konsultacji `requestIdentifier` — dowód sprawdzenia.
- `userError: MS_UNAVAILABLE` (niedostępność bazy kraju) zapisuje się
  jako `error`, **nie** jako nieważny numer. Nazwa/adres zależą od
  kraju i bywają niedostępne (`---`).

### GUS BIR (REGON)

- Usługa SOAP BIR1.1/BIR1.2, portal https://api.stat.gov.pl/Home/RegonApi
  (dostęp 2026-12-13): `Zaloguj(klucz)` → sid w nagłówku HTTP,
  `DaneSzukajPodmioty(Nip)`, `Wyloguj`. Endpoint produkcyjny
  `https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc`.
- **Klucz produkcyjny jest bezpłatny, ale wymaga wniosku**
  (regon_bir@stat.gov.pl: nazwa i REGON podmiotu, osoba kontaktowa,
  adresy IP serwera). Bez `GUS_BIR_KEY` weryfikacja zapisuje jawny
  status `not_configured` z instrukcją — SALDO nie używa klucza
  testowego na danych produkcyjnych (baza testowa jest nieaktualna
  i zanonimizowana).
- Wynik uzupełnia REGON/KRS/adres tylko w pustych polach.

### KRS (Ministerstwo Sprawiedliwości)

- Publiczne API odpisów: `GET https://api-krs.ms.gov.pl/api/krs/OdpisAktualny/{krs}?rejestr=P&format=json`
  (bez klucza; dokumentacja OpenAPI na prs.ms.gov.pl/krs/openApi).
  Wymaga numeru KRS na karcie (z białej listy albo GUS). Uzupełnia
  formę prawną, REGON i adres siedziby w pustych polach.

## Scoring płatniczy (deterministyczny, jawny)

Z potwierdzonych dopasowań transakcji bankowych do faktur
sprzedażowych kontrahenta (bez szkiców/odrzuconych; zaliczki ZAL nie
są należnością):

- **punktualność 0–40**: udział faktur opłaconych po terminie i
  średnie opóźnienie;
- **ekspozycja przeterminowana 0–30**: należności po terminie wobec
  wolumenu sprzedaży;
- **DSO 0–20**: średnie dni do zapłaty wobec terminu kontrahenta
  (domyślnie 14 dni);
- **głębia historii 0–10**: liczba rozliczonych faktur.
- Ocena A ≥ 80, B ≥ 60, C ≥ 40, D poniżej. Brak historii = `null`,
  nie zero. Raportowane osobno: DSO, średnie/maks. opóźnienie,
  % po terminie, otwarte/przeterminowane, **koncentracja przychodów**
  (udział w sprzedaży 365 dni). Składniki scoringu są zwracane w API.

## Limity kredytowe i ostrzeżenia faktur

Przy wystawianiu faktury sprzedażowej (`createInvoice`) guard CRM
sprawdza nabywcę po NIP: status VAT z ostatniej weryfikacji
(wykreślony/niezarejestrowany/zwolniony → ostrzeżenie w audycie
faktury) oraz projekcję limitu (otwarte należności + nowa faktura).
Tryb `block` odrzuca fakturę 422 `error.creditLimitExceeded`; tryb
`warn` zapisuje ostrzeżenie. Sprawdzenie odbywa się w transakcji
faktury pod blokadą numeracji.

## Agenci

- **GUARDIAN**: kontrahent wykreślony z VAT (critical), przekroczony
  limit kredytowy.
- **SCOUT**: ryzyko płatnicze (ocena C/D z przeterminowanymi),
  koncentracja przychodów ≥ 40%, zaległe zadania CRM z ważonym
  pipeline.

## RODO

Eksport organizacji zawiera kontrahentów, weryfikacje, aktywności i
szanse. Purge usuwa aktywności/szanse/weryfikacje/kontakty/rachunki
zawsze; kartoteka pod legal hold księgowym zostaje tylko jako
kontrahent faktur z wyczyszczonymi polami kontaktowymi, bez hold
usuwa się po fakturach/zamówieniach.

## Testy i ograniczenia

- Testy jednostkowe `tests/crm.test.ts`: parsery białej listy/VIES/
  GUS/KRS na fixture o kształcie z dokumentacji, scoring, limit,
  CSV, dedupe, ustalenia agentów.
- E2E bez sieci: `SALDO_CRM_FIXTURE_FILE` (tylko poza produkcją)
  podaje odpowiedzi rejestrów o udokumentowanym kształcie; dowód
  oznacza się `fixture: true`. Żywe wywołania białej listy/VIES/KRS
  nie są wykonywane w e2e (limity MF, brak zależności od sieci);
  opcjonalny live check wykonuje operator ręcznie z ekranu /crm.
- Ograniczenia: brak pliku płaskiego MF (masowa weryfikacja),
  KRS tylko rejestr przedsiębiorców (P), scoring tylko PLN
  i dopasowania potwierdzone, limit kredytowy bez blokady
  współbieżnych faktur tego samego kontrahenta poza transakcją
  numeracji, kampanie poza zakresem.

## Rozbudowa 0046: pobieranie po NIP i weryfikacja łączona

Od migracji 0046 adapter GUS pobiera pełny raport BIR (nie tylko
wyszukiwanie), a kontrahent ma pola rejestrowe (PKD, data
rejestracji, status działalności, źródło i data pobrania) oraz
historię pobrań. Pobieranie po NIP z podglądem różnic działa
w CRM, onboardingu, ustawieniach organizacji i fakturze;
weryfikacja łączona agreguje REGON + białą listę VAT + VIES +
KRS + CEIDG z kompletnością, rozbieżnościami między rejestrami
i alertami GUARDIAN. Pełna dokumentacja:
docs/NIP_GUS_VERIFICATION.md.
