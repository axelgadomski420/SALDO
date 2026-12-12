# SALDO DOCUMENT INTELLIGENCE — OCR i ekstrakcja dokumentów

Faktury zakupowe w PDF i jako zdjęcia zasilają `purchase_invoice_data`
(VAT naliczony, zobowiązania) dopiero po potwierdzeniu przez człowieka.
SALDO nie księguje zgadywania: każdy odczyt ma poziom pewności i fragment
źródłowy, a niepewne pola trafiają do kolejki weryfikacji
(`/documents/review`).

## Metody odczytu (w kolejności)

1. **FA XML** (`method=xml`) — faktury ustrukturyzowane KSeF parsowane
   deterministycznie przez Tax Engine; ekstrakcja lustrzanie pokazuje je
   w kolejce.
2. **Warstwa tekstowa PDF** (`method=pdf-text`) — lokalnie, dokument nie
   opuszcza serwera. Biblioteka `unpdf` (MIT, zero zależności natywnych,
   serverless build Mozilla PDF.js, ~2,5 MB unpacked; zweryfikowano
   2026-12-12 w rejestrze npm). Limit czasu odczytu 20 s; PDF z mniej niż
   40 znakami tekstu jest traktowany jako skan.
3. **OCR skanów i zdjęć** (`method=ocr-ai`) — wyłącznie przez dostawcę
   zatwierdzonego do danych poufnych finansowych:
   - zdjęcia: AI Router, klasa `document-vision`, wrażliwość
     `confidential-financial` (budżety i polityka danych routera);
   - PDF bez tekstu i zdjęcia: opcjonalny adapter Mistral OCR
     (`POST /v1/ocr`, odpowiedź `pages[].markdown`; kontrakt zweryfikowany
     w oficjalnej dokumentacji docs.mistral.ai 2026-12-12), domyślnie
     endpoint EU `api.eu.mistral.ai`, model `MISTRAL_OCR_MODEL`
     (domyślnie `mistral-ocr-latest`).
   Bez zatwierdzonego dostawcy dokument dostaje status
   `needs_ocr_provider` z jawnym powodem — nigdy atrapę odczytu.

Treść dokumentów to dane **confidential-financial**: nigdy nie trafia do
modeli darmowych ani dostawców bez operatorowo zatwierdzonej polityki
przetwarzania (`AI_DATA_POLICY_APPROVED_PROVIDERS` po weryfikacji DPA/ZDR).
Dotyczy to także adaptera Mistral OCR — sam klucz API nie wystarcza.

## Ekstrakcja strukturalna

Deterministyczne heurystyki etykiet polskich faktur (`src/domain/extraction.ts`):
numer, daty wystawienia/sprzedaży/terminu, sprzedawca i nabywca z NIP
(walidacja sumy kontrolnej), kwoty netto/VAT/brutto w groszach (formaty
PL i EN, wiersz podsumowania tabeli), stawki VAT, rachunek IBAN
(walidacja mod-97, także goły 26-cyfrowy numer polski), waluta.

Każde pole: wartość + `confidence` (high/medium/low) + fragment źródłowy
+ pochodzenie (`deterministic`/`ai`/`human`/`xml`). Kontrole spójności:
netto + VAT = brutto (tolerancja 1 grosz), NIP/IBAN checksumy, daty,
sprzedawca ≠ własna organizacja. Jedna brakująca kwota może zostać
wyliczona z dwóch oznaczonych etykietą — zawsze jako `medium`.

AI (router, klasa `extraction`) uzupełnia **tylko braki** deterministyczne,
nigdy nie nadpisuje odczytu deterministycznego, a jej pola mają pewność co
najwyżej `medium` i przechodzą tę samą walidację (NIP/IBAN/daty/kwoty
całkowite grosze) oraz kontrole spójności.

## Statusy i kolejka weryfikacji

`pending → extracted | needs_review | needs_ocr_provider → confirmed |
rejected`. Status `extracted` wymaga wszystkich pól obowiązkowych
(numer, data wystawienia, NIP sprzedawcy, netto, VAT, brutto) z wysoką
pewnością i czystych kontroli spójności — ale potwierdzenie zawsze jest
czynnością człowieka. Korekty pól w kolejce są walidowane jak dane
ekstrakcji i audytowane (wartość przed → po). Potwierdzenie zapisuje
`purchase_invoice_data` i status dokumentu `processed`; odrzucenie oznacza
dokument jako `rejected`.

Duplikat faktury zakupowej (ten sam NIP sprzedawcy + numer, także względem
faktur KSeF XML) jest wykrywany, oznaczany w kolejce i **blokuje
potwierdzenie** (409), aby nie zdublować VAT naliczonego.

Ekstrakcja uruchamia się synchronicznie po uploadzie (ograniczony czas,
brak kolejki zadań w tym przyroście) oraz ręcznie przez
`POST /api/documents/[id]/extract`. Surowy tekst jest przechowywany
w limicie 50 000 znaków wraz z hashem SHA-256; oryginał dokumentu zostaje
w magazynie dokumentów pod Evidence ID.

## API

- `POST /api/documents/[id]/extract` — uruchom/ponów ekstrakcję
- `GET /api/documents/[id]/extraction` — wynik ekstrakcji
- `PATCH /api/documents/[id]/extraction` — korekty pól (`patches`)
- `POST /api/documents/[id]/confirm` — potwierdzenie do `purchase_invoice_data`
- `POST /api/documents/[id]/reject` — odrzucenie z powodem
- `GET /api/documents/review-queue?organizationId=` — kolejka weryfikacji

Role `documents:read`/`documents:write`, granica tenanta 404, audyt każdej
zmiany, uczciwe 503 bez bazy.

## Ograniczenia (świadome)

- Paragony, umowy i inne typy dokumentów nie są jeszcze klasyfikowane ani
  ekstrakowane strukturalnie — pipeline jest dostrojony do faktur
  zakupowych.
- Wielostronicowe skany przez OCR wizji routera obejmują tylko obrazy;
  PDF-skan wymaga adaptera Mistral OCR.
- Brak kolejki asynchronicznej: bardzo duże PDF-y odczytują się w requeście
  uploadu z limitem czasu; timeout zostawia dokument w kolejce.
- Kwoty słownie, pozycje faktury (wiersze) i załączniki nie są
  ekstrakowane; VAT breakdown zapisuje się tylko przy jednej stawce.
- Korekty faktur zakupowych (kwoty ujemne) są flagowane do weryfikacji,
  nie księgowane automatycznie.
