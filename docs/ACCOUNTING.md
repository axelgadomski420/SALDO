# SALDO ACCOUNTING — księgowość i dekretacja

Deterministyczny silnik księgowy z dekretacją proponowaną regułami.
Zasada nadrzędna tego przyrostu: **propozycja nie jest księgowaniem**.
Wpis do księgi powstaje wyłącznie po zatwierdzeniu przez człowieka
i przejściu deterministycznej walidacji (bilans Wn = Ma, otwarty okres,
dowody). Autonomiczne księgowanie bez człowieka należy do późniejszego
Etapu IV i wymaga mandatu — tutaj go nie ma i nie udajemy, że jest.

## Plan kont

- Szablony per reżim podatkowy organizacji:
  - pełna księgowość (księgi rachunkowe): podstawowe konta zespołów 0–8,
  - JDG KPiR/ryczałt: uproszczony zestaw ewidencyjny.
- Kody kont rdzeniowych są wspólne dla obu szablonów (m.in. 130 bank,
  200 odbiorcy, 201 dostawcy, 221 VAT należny, 222 VAT naliczony,
  224 ZUS, 401–409 koszty rodzajowe, 700 przychody), więc jeden zestaw
  reguł dekretacji obsługuje wszystkie rodzaje organizacji.
- Seedowanie per organizacja jest idempotentne; istniejące konta nie są
  nadpisywane. Użytkownik może dodać konto własne; konta systemowe są
  nieusuwalne (brak endpointu usuwania kont).
- API: `GET/POST /api/accounting/accounts`
  (`ledger:read` / `ledger:post`).

## Propozycje dekretacji

Czyste reguły w `src/domain/posting.ts`, propozycje w tabeli
`posting_proposals`. Źródła i dekretacje:

| Źródło | Dekretacja |
| --- | --- |
| Faktura sprzedażowa `sent`/`accepted` | Wn 200 brutto / Ma 700 netto / Ma 221 VAT |
| Faktura zakupowa potwierdzona (`purchase_invoice_data`) | Wn konto kosztu netto / Wn 222 VAT / Ma 201 brutto |
| Transakcja bankowa dopasowana i potwierdzona | wpływ: Wn 130 / Ma 200; zapłata: Wn 201 / Ma 130 |
| Transakcja ZUS / urząd skarbowy | Wn 224 (ZUS) albo 223 (podatek) / Ma 130 |
| Opłata bankowa | Wn 406 / Ma 130 |

- Każda propozycja ma linie Wn/Ma, uzasadnienie reguły po polsku, dowody
  (faktura/dokument z Evidence ID/transakcja), confidence i status
  `proposed` / `posted` / `rejected`.
- Deduplikacja po źródle: częściowy indeks unikalny gwarantuje jedną
  aktywną propozycję per źródło w organizacji. Odrzucona propozycja
  zwalnia źródło — można wygenerować ją ponownie.
- Faktura sprzedażowa bez potwierdzenia KSeF (draft) nie jest generowana
  automatycznie. Wskazana ręcznie (`salesInvoiceId`) dostaje jawne
  ostrzeżenie w uzasadnieniu i niższe confidence; decyzja należy do
  użytkownika.
- Kwoty ujemne (korekty) odwracają strony linii; linie zerowe są
  pomijane. Linie zawsze bilansują się w groszach.

### Konto kosztu i reguły kontrahentów

Kolejność wyboru konta kosztu zakupu: (1) nauczona reguła organizacji
kontrahent → konto, (2) jawny słownik słów kluczowych (paliwo/media →
401, telekomunikacja/IT/najem/usługi profesjonalne/transport → 402,
towary → 330, usługi bankowe → 406), (3) domyślnie 402 z niskim
confidence i wezwaniem do weryfikacji.

Zatwierdzenie propozycji zakupowej zapisuje regułę w `posting_rules`
(klucz: NIP kontrahenta, w ostateczności znormalizowana nazwa). Reguły
są jawne na ekranie `/accounting` i usuwalne
(`GET/DELETE /api/accounting/rules`). To doświadczenie księgowe
organizacji, nie czarna skrzynka: zmiana konta kosztu przy zatwierdzaniu
aktualizuje regułę.

## Księgowanie, korekty, okresy

- `POST /api/accounting/proposals/generate` — generowanie (idempotentne).
- `POST /api/accounting/proposals/:id/approve` — opcjonalna zmiana konta
  kosztu; walidacja istniejącego rdzenia ledger (`validateJournalEntry`),
  kontrola kont w planie, otwarty okres; zapis wpisu, linii i dowodów
  dokumentowych, powiązanie propozycja ↔ wpis, reguła kontrahenta,
  doświadczenie `posting_outcome`, audyt — w jednej transakcji.
- `POST /api/accounting/proposals/:id/reject` — powód wymagany; wynik
  zasila pamięć doświadczeń agentów jako `posting_outcome`
  (zatwierdzenie 1,0; zatwierdzenie ze zmianą konta 0,7; odrzucenie 0).
- Korekta wyłącznie wpisem odwracającym:
  `POST /api/accounting/journal/:id/reverse` z powodem. Oryginał
  oznaczany jest jako `reversed`; podwójne odwrócenie i odwracanie wpisu
  odwracającego są odrzucane (409). Gdy oryginalny okres jest zamknięty,
  reversal trafia do pierwszego otwartego okresu od bieżącego miesiąca —
  zamknięty okres nigdy nie jest edytowany.
- Zamykanie okresu (`POST /api/accounting/periods`): oczekujące
  propozycje blokują zamknięcie (409), chyba że użytkownik świadomie
  potwierdzi `force`; niezbilansowany okres nie zamknie się nigdy.
  Po zamknięciu otwierany jest kolejny okres. Księgowanie do zamkniętego
  okresu jest odrzucane (409).

## Rejestry i zestawienia

`GET /api/accounting/registers?period=RRRR-MM` zwraca:

- rejestr VAT sprzedaży (z faktur, sumy per stawka z linii faktur)
  i zakupów (z potwierdzonych ekstrakcji; rozbicie per stawka z pól FA
  `P_13_x/P_14_x`, w braku rozbicia stawka implikowana jawnie oznaczona),
- zgodność różnicy VAT rejestrów z obliczeniem Tax Engine dla okresu
  (tolerancja 100 gr na zaokrąglenie Tax Engine do pełnych złotych;
  brak obliczenia = jawny brak porównania, nie zgadywanie),
- KPiR dla JDG: z zaksięgowanych wpisów; gdy ich brak — z dokumentów
  źródłowych jawnie oznaczonych jako niezaksięgowane, ze źródłami,
- zestawienie obrotów i sald (trial balance; obejmuje wpisy `posted`
  i `reversed`, więc oryginał + reversal zerują się) oraz wynik okresu
  (przychody − koszty z zaksięgowanych linii),
- rozrachunki odbiorców i dostawców: otwarte pozycje po odjęciu
  potwierdzonych dopasowań bankowych, z wiekowaniem
  (bieżące / 1–30 / 31–60 / 61–90 / >90 dni po terminie).

Eksport CSV: `?format=csv&kind=vat-sales|vat-purchases|kpir|trial-balance`
(średnik i przecinek dziesiętny — konwencja polskiego Excela, BOM UTF-8).

## Agent ACCOUNTANT

Piąty agent regułowy w katalogu. Ustalenia z dowodami, bez wykonywania
operacji: propozycje oczekujące ponad 7 dni, potwierdzone dokumenty bez
dekretacji, otwarte okresy starsze niż bieżący miesiąc gotowe do
zamknięcia, przeterminowane rozrachunki z odbiorcami oraz niezgodność
rejestru VAT z Tax Engine. Kontekst księgowy ładuje
`loadAccountingAgentContext`; brak kontekstu = brak wymyślonych ustaleń.

## UI

`/accounting` po polsku: kolejka propozycji (linie Wn/Ma, uzasadnienie,
dowody z Evidence ID, confidence, edycja konta kosztu, zatwierdź/odrzuć
z powodem), księga wpisów z korektą odwracającą, rejestry VAT/KPiR
z eksportem CSV, zestawienie obrotów i sald, wynik okresu, rozrachunki
z wiekowaniem, okresy i zamykanie (ze świadomym potwierdzeniem `force`),
plan kont z dodawaniem konta oraz jawne reguły kontrahentów z usuwaniem.
Link „Księgowość” na pulpicie.

## Granice tego przyrostu (świadome pominięcia)

- Brak środków trwałych i amortyzacji (konta zespołu 0 istnieją w planie,
  ale bez ewidencji i odpisów).
- Brak kadr i płac (konto 404/405 w planie, bez naliczania wynagrodzeń).
- Brak sprawozdań finansowych (bilans, RZiS) i generowania/wysyłki JPK.
- Brak autonomicznego księgowania bez zatwierdzenia człowieka
  (Etap IV, mandaty).
- Rejestry VAT opierają się na fakturach/dokumentach okresu, nie wyłącznie
  na zaksięgowanych wpisach — status źródła jest jawny przy każdej pozycji.
- Rozrachunki dostawców: termin płatności przybliżony datą sprzedaży/
  wystawienia, gdy ekstrakcja nie zawiera terminu.

## Testy

- Jednostkowe (`tests/accounting.test.ts`): szablony planu kont, reguły
  dekretacji każdego źródła i bilans linii, korekty ujemne, słownik
  i reguła kontrahenta, reversal zerujący saldo, trial balance, rejestry
  VAT per stawka, KPiR, wiekowanie, CSV, doświadczenie `posting_outcome`,
  ustalenia agenta ACCOUNTANT.
- Integracyjne (`tests/integration/e2e.mjs`): seed planu, konto własne,
  propozycja sprzedażowa (draft z ostrzeżeniem KSeF) → zatwierdzenie,
  generowanie automatyczne i dedupe, zakupowa ze zmianą konta i regułą,
  odrzucenie i regeneracja z regułą, dekretacja bankowa i ZUS, księga,
  rejestry zgodne z Tax Engine, eksport CSV, reversal, agent ACCOUNTANT,
  zamknięcie okresu i odmowa księgowania w zamkniętym, reversal po
  zamknięciu, granica tenanta dla endpointów księgowych.
