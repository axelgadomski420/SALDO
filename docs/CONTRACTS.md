# CONTRACT INTELLIGENCE i umowy — SALDO

Wersja: 2026-12-14. Migracja 0033. UI `/contracts` PL/EN,
API `/api/contracts`. Cennik bez zmian: PRIVATE 99 / JDG 149 /
COMPANY 499 / FOUNDATION 499 zł brutto.

Zasady: każde ryzyko ma cytat i paragraf z dokumentu; SALDO nie
wymyśla treści umowy; szablony są szkicami do weryfikacji prawnika
przed produkcją; analiza nie jest poradą prawną ani reprezentacją;
podpis tylko z dowodem albo potwierdzeniem dostawcy — adapter
AutoSignly (Etap D, docs/SIGN_SMS.md) ma status
`IMPLEMENTED_BUT_UNVERIFIED`, bez kluczy jawnie nieskonfigurowany.

## Źródła oficjalne (zweryfikowane 2026-12-14)

| Źródło | Zakres w SALDO |
| --- | --- |
| Kodeks cywilny (ISAP/ELI): art. 77 (forma zmiany), 98–109 (pełnomocnictwo), 353¹ (swoboda umów), 358¹ (waloryzacja), 385¹/385³ (klauzule niedozwolone), 473 (odpowiedzialność), 481 (odsetki), 483–484 (kara umowna), 535–602 (sprzedaż/rękojmia), 627–646 (dzieło), 659–692 (najem), 709¹–709¹⁸ (leasing), 720–724 (pożyczka), 734–751 (zlecenie) | typy umów, szablony, reguły ryzyka |
| Kodeks pracy: art. 22, 25, 29 (umowa o pracę), art. 101¹–101⁴ (zakaz konkurencji; po ustaniu zatrudnienia odszkodowanie min. 25%) | szablon pracy, ryzyko zakazu konkurencji |
| Ustawa o ochronie praw lokatorów: art. 6 (kaucja, zwrot w miesiąc), art. 8a (podwyżka czynszu), art. 11 (wypowiedzenie przez wynajmującego) | szablon najmu, terminy |
| UOKiK — rejestr klauzul niedozwolonych (rejestr.uokik.gov.pl) i baza decyzji | ryzyko jednostronnej zmiany, automatycznego przedłużenia, jurysdykcji |
| RODO art. 28 (powierzenie przetwarzania) | ryzyko powierzenia danych |
| Ustawa o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych | terminy płatności |
| Ustawa o zwalczaniu nieuczciwej konkurencji (tajemnica przedsiębiorstwa) | NDA, poufność |

## Rejestr umów

- Typy: najem, kupno-sprzedaż, pożyczka, praca, zlecenie, dzieło,
  B2B, handlowa, leasing, NDA, pełnomocnictwo, aneks, wypowiedzenie.
- Cykl życia: `draft → negotiation → accepted → signed → active →
  expiring → terminated → archived` (przejścia walidowane; szkic nie
  może przejść od razu do podpisanej).
- Strony z profilu/kontrahentów (`counterparty_id`), powiązanie ze
  sprawą (`case_id`) i umową nadrzędną (`parent_contract_id` dla
  aneksów), wartość i waluta PLN/EUR/USD, okres, okres wypowiedzenia
  z liczonym terminem, płatność cykliczna (kwota, okres, dzień).
- Dokument źródłowy z Evidence ID; import z dokumentu używa tekstu
  ekstrakcji/OCR istniejącego pipeline — bez tekstu treść pozostaje
  pusta, nie wymyślona.
- Wersjonowanie: każda wersja ma snapshot i treść
  (`contract_versions`), aneks wymaga opisu zmiany i tworzy wersję
  n+1 z ponowną analizą ryzyk.

## Generator z szablonów

- 13 szablonów wersjonowanych (v1) per typ z podstawą prawną i polami
  wymaganymi; brak danych = jawna lista błędów 422, generator nie
  wymyśla stron, kwot ani dat.
- Treść z paragrafami § 1–§ n, oznaczenie „szkic do weryfikacji
  prawnika", podstawa prawna szablonu w treści, HTML drukowalny
  (druk z ekranu umowy).

## Analiza ryzyk

Deterministyczny skan klauzul (`src/domain/contracts.ts`): kara
umowna, automatyczne przedłużenie, waloryzacja, zakaz konkurencji,
wyłączenie odpowiedzialności, terminy płatności/odsetki, powierzenie
RODO, jurysdykcja, jednostronna zmiana, poufność. Każde ryzyko:
poziom (wysoki/średni/niski), **cytat fragmentu dokumentu**,
najbliższy paragraf §, rekomendacja i podstawa prawna. Brak klauzuli
ochronnej (wypowiedzenie, forma pisemna zmian) to obserwacja bez
cytatu — SALDO nie twierdzi, że dokument coś zawiera, czego w nim
nie ma. Agent LEGAL zgłasza umowy z ryzykiem wysokim i terminy
wypowiedzenia w 30 dni.

## Terminy i zobowiązania

- `contract_obligations`: ostatni dzień wypowiedzenia
  (koniec − okres wypowiedzenia), wygaśnięcie, następna płatność
  cykliczna; deduplikacja, oznaczanie wykonania.
- Płatności cykliczne PLN umów podpisanych/aktywnych wchodzą do
  prognozy płynności Digital Twin jako znane wypływy zaplanowane
  (rozwijane wg okresu do końca umowy); waluty obce zostają jawnie
  w module umów bez wymyślonego kursu.

## Podpis (SignProvider)

Interfejs `signProviderStatus(configured)`: AutoSignly
`IMPLEMENTED_BUT_UNVERIFIED` (Etap D, docs/SIGN_SMS.md); bez kluczy
`AUTOSIGNLY_*` nieskonfigurowany. Status `signed` wymaga dokumentu
dowodowego (Evidence ID) — ręcznie albo z koperty AutoSignly po
pobraniu podpisanego PDF; bez dowodu API odrzuca 422, a baza ma
constraint `signed_at ⇒ signature_evidence_document_id`. SALDO nigdy
nie oznacza umowy jako podpisanej bez potwierdzenia dostawcy albo
dowodu.

## Uprawnienia i RODO

`contracts:read/manage`: owner/admin zarządzają, księgowy/viewer/agent
tylko odczyt. Eksport RODO obejmuje umowy, wersje, ryzyka
i zobowiązania (oraz zaległe obszary LEGAL/IDENTITY); purge usuwa
tabele umów i LEGAL/IDENTITY przed kontrahentami. Audyt każdej zmiany.

## Ograniczenia

- Szablony to szkice startowe, nie gotowe umowy do podpisu bez
  prawnika; przepisy szczególne i okoliczności sprawy mogą wymagać
  innych postanowień.
- Analiza ryzyk jest regułowa (PL) i widzi tylko treść w systemie;
  nie ocenia ważności klauzuli ani nie zastępuje prawnika.
- Brak natywnego PDF (druk HTML), brak podpisu kwalifikowanego do
  Etapu D, płatności cykliczne w prognozie tylko PLN.
