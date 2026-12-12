# Integracja KSeF 2.0

Adapter pobierania faktur zakupowych z Krajowego Systemu e-Faktur.
Wysyłka faktur i pobieranie UPO to kolejny przyrost — ten dokument opisuje
tylko to, co jest zaimplementowane.

## Źródła (zweryfikowano 2026-12-12)

- Oficjalna dokumentacja API KSeF 2.0 (Ministerstwo Finansów / CIRF),
  wersja API 2.11.0: https://api.ksef.mf.gov.pl/docs/v2/index.html
- Specyfikacja OpenAPI (kontrakt endpointów i schematów):
  https://api.ksef.mf.gov.pl/docs/v2/openapi.json
- Portal KSeF z odnośnikami do dokumentacji, przewodnika integratora
  i bibliotek klienckich MF: https://ksef.mf.gov.pl/
- Rozszerzona dokumentacja integratora (repozytorium MF):
  https://github.com/CIRFMF/ksef-api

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

## Ograniczenia tego przyrostu

- Tylko faktury zakupowe (Subject2) i tylko odczyt. Brak wysyłki faktur,
  sesji interaktywnych/wsadowych i UPO.
- Brak harmonogramu synchronizacji — przebieg uruchamia użytkownik.
- Test end-to-end wymaga prawdziwego tokenu i żywej bazy PostgreSQL;
  w repozytorium są testy z mockowanym API wg oficjalnych schematów.
