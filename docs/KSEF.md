# Integracja KSeF 2.0

Adapter Krajowego Systemu e-Faktur: pobieranie faktur zakupowych oraz
wysyłka faktur sprzedażowych w sesji interaktywnej z pobieraniem UPO.
Ten dokument opisuje tylko to, co jest zaimplementowane.

## Źródła (zweryfikowano 2026-12-12)

- Oficjalna dokumentacja API KSeF 2.0 (Ministerstwo Finansów / CIRF),
  wersja API 2.11.0: https://api.ksef.mf.gov.pl/docs/v2/index.html
- Specyfikacja OpenAPI (kontrakt endpointów i schematów):
  https://api.ksef.mf.gov.pl/docs/v2/openapi.json
- Portal KSeF z odnośnikami do dokumentacji, przewodnika integratora
  i bibliotek klienckich MF: https://ksef.mf.gov.pl/
- Rozszerzona dokumentacja integratora (repozytorium MF):
  https://github.com/CIRFMF/ksef-api
- Struktura logiczna FA(3) (Centralne Repozytorium Wzorów Dokumentów):
  namespace `http://crd.gov.pl/wzor/2025/06/25/13775/`, schemat
  https://crd.gov.pl/wzor/2025/06/25/13775/schemat.xsd — obowiązuje
  w KSeF 2.0 od 1 lutego 2026 r. (zastąpiła FA(2)).

## Środowiska

| Środowisko | Adres API | Uwagi |
| --- | --- | --- |
| test | `https://api-test.ksef.mf.gov.pl/v2` | Integracja i wersje RC; dane fikcyjne, współdzielone między integratorami. Nie wysyłaj prawdziwych faktur ani danych. |
| demo | `https://api-demo.ksef.mf.gov.pl/v2` | Przedprodukcyjne, konfiguracja jak produkcja; bez skutków prawnych. |
| prod | `https://api.ksef.mf.gov.pl/v2` | Produkcja; faktury mają moc prawną. |

Domyślne środowisko SALDO to `test` (`KSEF_ENV`), ale połączenie zapisuje
środowisko wybrane per organizacja. Token z jednego środowiska nie działa
w innym.

## Przepływ uwierzytelnienia tokenem KSeF

1. `POST /auth/challenge` → `challenge`, `timestampMs`.
2. `GET /security/public-key-certificates` → certyfikaty kluczy publicznych
   MF; wybieramy ważny certyfikat o użyciu `KsefTokenEncryption`
   (najnowszy `validFrom` — klucze są rotowane).
3. Szyfrujemy `token|timestampMs` algorytmem RSA-OAEP z SHA-256 kluczem
   z certyfikatu i wysyłamy `POST /auth/ksef-token` z `challenge`,
   `contextIdentifier: { type: "Nip", value }`, `encryptedToken` (base64)
   i `publicKeyId`.
4. Pollujemy `GET /auth/rev2/{referenceNumber}` (Bearer: token operacji
   uwierzytelnienia) do statusu 200. Kody błędów: 415 brak uprawnień,
   450 błędny/unieważniony token, 460 błąd certyfikatu, 480 blokada
   bezpieczeństwa, 550 anulowanie przez system.
5. `POST /auth/token/redeem` → para access/refresh JWT (pobieralna raz).
   SALDO używa access tokenu i nie przechowuje refresh tokenu — każda
   synchronizacja uwierzytelnia się ponownie tokenem KSeF.

## Pobieranie faktur zakupowych

- `POST /invoices/query/metadata?sortOrder=Asc&pageOffset=&pageSize=`
  z `subjectType: "Subject2"` (nabywca) i `dateRange` typu
  `PermanentStorage` (zalecany przez MF scenariusz przyrostowy),
  `restrictToPermanentStorageHwmDate: true`. Zakres dat maks. 100 dni;
  SALDO ogranicza synchronizację do 90 dni i 100 faktur na przebieg.
  Wymagane uprawnienie tokenu: `InvoiceRead`.
- `GET /invoices/ksef/{ksefNumber}` → treść faktury jako `application/xml`.
- Numer KSeF w 2.0 ma 35 znaków (36 akceptowane dla zgodności z 1.0),
  np. `5555555555-20250828-010080615740-E4`.
- Limity: metadane 8/s, 16/min, 20/h; pobieranie faktury 8/s, 16/min,
  64/h; uwierzytelnienie 60/s. Przy 429 KSeF zwraca `Retry-After`;
  adapter ponawia tylko odczyty, z limitem czasu oczekiwania.

Każda pobrana faktura przechodzi ten sam pipeline co upload: walidacja XML,
SHA-256, Evidence ID, magazyn, wpis audytu. Idempotencja po numerze KSeF
(unikalny indeks per organizacja), a przy identycznej treści po hashu.

## Bezpieczeństwo poświadczeń

- Token KSeF zapisujemy wyłącznie jako szyfrogram AES-256-GCM; klucz
  `KSEF_CREDENTIAL_KEY` (32 bajty base64) żyje poza bazą, w konfiguracji
  serwera. Bez klucza integracja odmawia zapisu (503) — nigdy plaintext.
- Status „połączony” ustawiamy tylko po prawdziwym uwierzytelnieniu w KSeF.
- Tokenu nie zwracamy w API, nie logujemy i nie pokazujemy w UI po zapisie.
- Token generuje właściciel w Aplikacji Podatnika KSeF właściwego
  środowiska, z uprawnieniem odczytu faktur; token uwierzytelnia jak podpis
  kwalifikowany, więc traktuj go jak hasło do firmy.

## Wysyłka faktur sprzedażowych (sesja interaktywna)

Przepływ wg oficjalnego OpenAPI (wymagane uprawnienie tokenu:
`InvoiceWrite`):

1. `POST /sessions/online` z `formCode: {systemCode: "FA (3)",
   schemaVersion: "1-0E", value: "FA"}` oraz `encryption`: losowy klucz
   AES-256 i IV; klucz zaszyfrowany RSA-OAEP (SHA-256) certyfikatem MF
   o użyciu `SymmetricKeyEncryption` z `GET /security/public-key-certificates`,
   wraz z `publicKeyId`. Odpowiedź 201: `referenceNumber` sesji, `validUntil`.
2. `POST /sessions/online/{referenceNumber}/invoices` z fakturą
   zaszyfrowaną AES-256-CBC kluczem sesji: `invoiceHash`/`invoiceSize`
   (SHA-256 base64 i rozmiar oryginału), `encryptedInvoiceHash`/
   `encryptedInvoiceSize`/`encryptedInvoiceContent` (base64),
   `offlineMode: false`. Odpowiedź 202: `referenceNumber` faktury.
3. `POST /sessions/online/{referenceNumber}/close` (204) — KSeF generuje
   zbiorcze UPO sesji.
4. Status: `GET /sessions/{referenceNumber}/invoices/{invoiceReferenceNumber}`
   → `status.code` (100 przyjęta, 150 przetwarzanie, 200 sukces,
   405/410/415/430/435/440 duplikat/450/500/550 błędy), `ksefNumber`,
   `upoDownloadUrl`. Limity statusu: 30/s, 120/min, 1200/h.
5. UPO faktury: `GET /sessions/{referenceNumber}/invoices/{invoiceReferenceNumber}/upo`
   → XML UPO (schemat upo v4.3); przed wygenerowaniem KSeF odpowiada
   błędem 21178. SALDO zapisuje UPO jako dokument (`source='ksef-upo'`)
   z Evidence ID.

### Bezpieczeństwo operacji wysyłki

Faktura jest zapisywana w stanie `sending` (wraz z wygenerowanym XML
w pipeline dokumentów) **przed** pierwszym wywołaniem KSeF, a referencje
sesji i faktury są utrwalane natychmiast po ich otrzymaniu. Ponowne
wywołanie wysyłki dla faktury przyjętej lub w trakcie przetwarzania
zwraca bieżący stan i nigdy nie wysyła drugi raz. Niejednoznaczny wynik
(timeout/5xx po wysłaniu żądania) oznacza fakturę jako
`needs_reconciliation` — uzgodnienie następuje przez odświeżenie statusu
po referencji, nie przez ponowną wysyłkę. Odrzucenie 4xx jest definitywne
(`rejected`/`error`).

### Struktura FA(3) generowana przez SALDO

- Kolejność elementów wg sekwencji XSD: `Naglowek`, `Podmiot1` (NIP, nazwa,
  adres PL), `Podmiot2` (NIP albo `BrakID=1` dla konsumenta, nazwa,
  opcjonalny adres, obowiązkowe `JST=2`, `GV=2`), `Fa`.
- `Fa`: `KodWaluty=PLN`, `P_1` data wystawienia, `P_2` numer własny,
  opcjonalne `P_6` data sprzedaży, podsumowania per stawka, `P_15` brutto,
  `Adnotacje` (wszystkie flagi: P_16/P_17/P_18/P_18A=2, `Zwolnienie`
  P_19N=1 albo P_19=1+P_19A z podstawą zwolnienia, `P_22N=1`, P_23=2,
  `P_PMarzyN=1`), `RodzajFaktury=VAT`, wiersze `FaWiersz`
  (NrWierszaFa, P_7, P_8A, P_8B, P_9A, P_11, P_12).
- Stawki i pola podsumowań: 23% → P_13_1/P_14_1, 8% → P_13_2/P_14_2,
  5% → P_13_3/P_14_3, 0% krajowa (`P_12` = `0 KR`) → P_13_6_1,
  zwolniona (`P_12` = `zw`) → P_13_7. Kwoty w groszach, zaokrąglenie
  połówkowe w górę na poziomie wiersza; podsumowania są dokładnymi sumami
  wierszy, więc P_15 zgadza się co do grosza.
- Numeracja własna per organizacja i rok wystawienia: `FV/<rok>/<lp>`,
  unikalna w bazie.

## Weryfikacja na żywo — środowisko TEST (2026-12-15)

Własny cykl KSeF SALDO (klient `src/server/ksef/client.ts` + warstwa
usług `sendInvoiceToKsef` / `refreshInvoiceStatus` / `syncKsefPurchases`)
zweryfikowano end-to-end przeciwko `api-test.ksef.mf.gov.pl` w kontekście
testowym NIP 1182236802, tokenem z uprawnieniami InvoiceWrite +
InvoiceRead (token wyłącznie w pliku kluczy poza repozytorium):

1. **Uwierzytelnienie tokenem** — challenge → szyfrowanie RSA-OAEP
   (SHA-256) → status rev2 200 → redeem access tokenu: OK.
2. **Wysyłka FA(3) sesją interaktywną** — faktura SALDO FV/2026/2
   przyjęta, status KSeF 200, nadany numer KSeF
   **1182236802-20261215-67588A000000-FE**; XML faktury i UPO zapisane
   w pipeline dokumentów SALDO (Evidence ID). Wcześniejszy przebieg:
   FV/2026/1 → numer KSeF 1182236802-20261215-671887C00000-0A.
3. **Polling i odświeżenie statusu** po referencjach sesji/faktury:
   `accepted`, numer KSeF stabilny.
4. **Pobranie UPO** faktury i zapis jako dokument `ksef-upo`: OK.
5. **Odczyt faktur** — pobranie XML po numerze KSeF (dokument zgodny
   z wysłanym, zawiera własny numer faktury) oraz zapytanie metadanych
   zakupowych (Subject2, PermanentStorage): OK; kontekst testowy nie ma
   faktur zakupowych (found = 0 — kontekst wystawiał wyłącznie sprzedaż).
6. **Duplikat** — ponowna wysyłka tego samego numeru własnego faktury:
   KSeF zwraca 440 „Duplikat faktury” ze wskazaniem pierwotnego numeru
   KSeF; SALDO mapuje to na `needs_reconciliation` i nie wysyła ponownie.

Uwaga środowiskowa: 2026-12-15 ok. 14:05–14:45 CET endpoint zapytań
metadanych na api-test zwracał 503 (strona WAF Incapsula — czasowa
niedostępność usługi po stronie MF, potwierdzona identycznym błędem dla
różnych kształtów zapytania i powrotem 200 bez zmian w kodzie). Klient
SALDO ponawia odczyty przy 5xx i zgłasza błąd jawnie — zachowanie zgodne
z projektem.

Weryfikacja dotyczy wyłącznie środowiska TEST: faktury testowe nie mają
wartości prawnej. Środowisko PROD wymaga kontekstu podatnika per
organizacja (własny token/certyfikat organizacji) — bez zmian w kodzie
klienta, który przyjmuje środowisko z połączenia organizacji.

## Oznaczanie płatności numerem KSeF i identyfikator zbiorczy (od 2027-01-01)

Źródła (zweryfikowano 2026-12-22): art. 108g oraz art. 108a ust. 3
pkt 3 i ust. 3a–3c ustawy o VAT; dokumentacja API KSeF 2.0 MF
(generowanie i skład identyfikatora zbiorczego, format i suma
kontrolna CRC-8); Podręcznik KSeF 2.0 cz. III (MF, 2026-11-06 —
tytuł przelewu zwykle 140 znaków, kolejne numery KSeF zamiast
identyfikatora przy zwykłym przelewie, identyfikator wymagany przy
zbiorczym MPP).

- `src/domain/ksefPayments.ts` — czysta, deterministyczna logika:
  walidacja formatu i sumy kontrolnej CRC-8 numeru KSeF oraz
  identyfikatora zbiorczego (35 znaków; pierwszy segment = NIP
  sprzedawcy), budowa tytułu przelewu (jedna faktura → jej numer
  KSeF; kilka faktur jednego sprzedawcy → kolejne numery KSeF, gdy
  mieszczą się w tytule, albo identyfikator zbiorczy nadany przez
  KSeF) oraz wartości pola numeru faktury dla komunikatu MPP.
  Identyfikatory pochodzą wyłącznie z rzeczywistych danych faktur
  w SALDO — SALDO nie generuje identyfikatora zbiorczego lokalnie,
  bo nadaje go wyłącznie KSeF.
- `validatePaymentPackage` (src/domain/autonomy.ts) przyjmuje listę
  faktur pakietu; tytuł jest wtedy generowany deterministycznie,
  a pakiet z brakującym lub nieprawidłowym identyfikatorem pada na
  walidacji przygotowania — przed utworzeniem operacji i przed
  akceptacją człowieka — z komunikatem wskazującym fakturę.
- Klient KSeF: `generateCollectiveIdentifier` (POST
  /collective-identifiers, ≥2 faktury jednego sprzedawcy, domyślny
  limit 500, uprawnienie InvoiceRead/InvoiceWrite/
  CollectiveIdentifierManage) oraz `getCollectiveIdentifierInvoices`
  (POST /collective-identifiers/invoices — odczyt składu
  identyfikatora do weryfikacji pokrycia faktur pakietu).
- SALDO nadal wyłącznie przygotowuje pakiet do akceptacji człowieka
  i nie wykonuje przelewów.

Ograniczenia: status czynnego podatnika VAT odbiorcy ustala się na
dzień płatności według wykazu z art. 96b ustawy o VAT — walidacja
pakietu nie odpytuje wykazu, więc warunek ten potwierdza człowiek
przy akceptacji; reguły oznaczania kluczem mają datę płatności
i rodzaj faktur (KSeF/offline). Metody identyfikatora zbiorczego
klienta zweryfikowano testami z mockowanym API wg oficjalnej
dokumentacji; wywołanie na żywym środowisku KSeF wymaga tokenu
organizacji z uprawnieniem do identyfikatorów zbiorczych.

## Ograniczenia tego przyrostu

- Wysyłka tylko interaktywna, jedna faktura na sesję; brak sesji wsadowej
  (batch), korekt (KOR/ZAL/ROZ), walut obcych, załączników, trybu offline
  i harmonogramu synchronizacji. Adnotacje specjalne (metoda kasowa,
  samofakturowanie, odwrotne obciążenie, MPP, marża, JST/GV) są zawsze
  „nie” — faktury ich wymagające nie są jeszcze obsługiwane.
- Token KSeF do wysyłki musi mieć uprawnienie `InvoiceWrite`
  (do odczytu zakupów `InvoiceRead`); SALDO nie rozróżnia uprawnień
  tokenu przed wywołaniem — brak uprawnienia wraca jako błąd KSeF.
- Test end-to-end na środowisku TEST wykonano na żywo 2026-12-15
  (sekcja „Weryfikacja na żywo” wyżej); testy z mockowanym API wg
  oficjalnych schematów pozostają w repozytorium jako regresja.
  Generator XML nie był walidowany przeciwko XSD narzędziem
  zewnętrznym — walidacją jest akceptacja FA(3) przez api-test
  (status 200 dla wysłanych faktur).
