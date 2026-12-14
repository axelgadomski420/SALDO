# SALDO SIGN + SMS — AutoSignly i JustSend (Etap D)

Wersja: 2026-12-14. Migracja `0034_sign_sms.sql`. Status integracji:
**IMPLEMENTED_BUT_UNVERIFIED** — kod, API, UI i e2e na fixture są
gotowe; weryfikacja na żywych kontach właściciela (klucze AutoSignly
i JustSend) jeszcze nie nastąpiła. Bez kluczy w env status jest jawnie
`not_configured`, wysyłka koperty/SMS zwraca 503 i nic nie jest
wysyłane ani oznaczane jako wysłane. Cennik SALDO bez zmian
(PRIVATE 99 / JDG 149 / COMPANY 499 / FOUNDATION 499 zł brutto);
ceny poniżej to koszty netto dostawców, nie ceny dla klienta.

## Źródła oficjalne (zweryfikowane 2026-12-14)

- AutoSignly: dokumentacja API i webhooków
  `docs.16it.eu/docs/autosignly/integrations/api` (+ `/webhooks`),
  OpenAPI `app.autosignly.eu/api/q/openapi`, cennik `autosignly.eu`.
  Publiczne REST API v1: `app.autosignly.eu/api/publics/v1`.
- JustSend: `justsend.pl` — REST API 3.0 (`justsend.pl/api-docs/download/v3`:
  `singlemessage`, postbacki sekcja 11), cennik `justsend.pl`.

## AutoSignly (SALDO SIGN)

Poziomy podpisu w SALDO: `SES`, `SES_SMS`, `QES`.

- `SES` — prosty podpis elektroniczny.
- `SES_SMS` — SES z weryfikacją tożsamości SMS. API przyjmuje dla
  niego `signatureType=AES` + `verificationMethod=SMS`, ale **bez
  pisemnego potwierdzenia dostawcy nie jest to zaawansowany podpis
  elektroniczny eIDAS (AES)** i tak go nie prezentujemy.
- `QES` — kwalifikowany podpis elektroniczny (własny certyfikat).

Cennik netto za podpisującego (progi miesięczne do 100 / do 300 /
powyżej 300): SES 0,30 / 0,25 zł; weryfikacja SMS 0,70 / 0,65 /
0,60 zł + SMS weryfikacyjny od 0,18 zł; QES 1,99 / 1,49 / 0,99 zł.
Koszt koperty (`cost_minor`) liczy deterministyczny kod domenowy
(`signatureCostMinor`) z wolumenu miesięcznego organizacji.

Przepływ:

1. `POST /api/sign-sms` akcja `send-signing` (`contracts:manage`):
   umowa + PDF (dokument umowy albo `pdfDocumentId`, musi być PDF)
   + sygnatariusze (imię, e-mail, telefon wymagany dla `SES_SMS`).
   Bez konfiguracji: 503 `not_configured`, koperta nie powstaje.
   Idempotencja po `(organization_id, idempotency_key)`.
2. Webhook `POST /api/webhooks/autosignly` (surowy body, HMAC-SHA256
   `v1=<hex>` z `${timestamp}.${rawBody}`, tolerancja 300 s; bez
   `AUTOSIGNLY_WEBHOOK_KEY` 503, zły podpis 401). Idempotencja po
   `event_id` w `sign_webhook_events`.
   - `DOCUMENT_SIGNED` → koperta `in_progress`.
   - `DOCUMENT_ALL_SIGNATURES_DONE` → pobranie podpisanego PDF od
     dostawcy, zapis przez `storeDocumentBytes` z Evidence ID,
     koperta `signed`, umowa `signed_at` +
     `signature_method='autosignly'` +
     `signature_evidence_document_id`. Umowa nigdy nie staje się
     podpisana bez pobranego dokumentu dowodowego (constraint w DB).
   - `DOCUMENT_CANCELLED` → koperta `cancelled` z powodem.
   - `DOCUMENT_RESTORED` → koperta wraca do `in_progress`.
3. **Anulowanie i przypomnienie: API v1 nie ma takich endpointów.**
   Akcje `cancel-request` / `remind` zwracają jawny status
   `manual_panel_required` z instrukcją panelu AutoSignly i zapisują
   audyt; przypomnienie tworzy lokalne powiadomienie właściciela,
   nie wiadomość do sygnatariusza. SALDO nie udaje wykonania akcji.

Nazwy nagłówków webhooka (timestamp/signature) przyjmujemy w kilku
wariantach (`x-autosignly-*`, `webhook-*`, `x-*`) — do potwierdzenia
na koncie właściciela przy pierwszej weryfikacji na żywo.

Env: `AUTOSIGNLY_API_KEY`, `AUTOSIGNLY_API_SECRET`,
`AUTOSIGNLY_WEBHOOK_KEY` — wszystkie wymagane.

## JustSend (SMS)

Warianty SALDO → API JustSend (`bulkVariant`): `BASIC` → ECO
(nadawca numeryczny) 0,07 zł netto/segment, `UNIQUE` → FULL
0,08 zł, `DYNAMIC` → PRO (własny nadpis do 11 znaków) 0,09 zł.
Segmenty: GSM-7 160/153 znaków, Unicode (polskie znaki) 70/67;
koszt = segmenty × cena wariantu, liczony deterministycznie
(`smsSegments`, `smsCostMinor`). Szablony alertowe PL/EN bez znaków
diakrytycznych (GSM-7), przycinane jawnie do 2 segmentów.

Zasady:

- SMS tylko za **zgodą użytkownika** (`sms_consents`): numer
  szyfrowany AES-256-GCM (`SALDO_SMS_PHONE_KEY`, awaryjnie
  `HR_SECRET_KEY`/`AUTH_SECRET_KEY`), w API/eksporcie tylko maska
  `+48 *** *** 123`. Bez zgody kanał powiadomienia ma status
  `skipped_no_consent` i nic nie jest wysyłane.
- Limit miesięczny na organizację: `JUSTSEND_MONTHLY_LIMIT`
  (domyślnie 200 wysłanych SMS); przekroczenie zapisuje próbę jako
  `failed` z powodem, bez wysyłki.
- Powiadomienia COMMAND CENTER: kanał `sms` dostarcza tylko gdy
  JustSend skonfigurowane + zgoda + telefon; cisza nocna i priorytety
  bez zmian (krytyczne przebijają ciszę). Status doręczenia wraca
  postbackiem i aktualizuje `sms_messages` oraz kanał powiadomienia.
- Postback `POST /api/webhooks/justsend` (surowy body): dokumentacja
  JustSend **nie opisuje podpisu HMAC**, więc autentyczność opieramy
  na własnym sekrecie operatora `JUSTSEND_WEBHOOK_SECRET` (nagłówek
  `x-saldo-webhook-secret` albo `?secret=` w URL postbacka),
  porównywanym stałoczasowo. Bez sekretu w env: 503, zły sekret: 401.
  Idempotencja po provider id + status; stany terminalne
  (delivered/undelivered/expired/rejected) nie cofają się do `sent`.
  Payload postbacku zapisujemy bez treści i pełnego numeru.

Env: `JUSTSEND_APP_KEY`, `JUSTSEND_SENDER` (wymagane),
`JUSTSEND_VARIANT` (domyślnie `DYNAMIC`), `JUSTSEND_WEBHOOK_SECRET`,
`JUSTSEND_MONTHLY_LIMIT`.

## Dane, RODO, audyt

Tabele: `sign_envelopes`, `sign_webhook_events`, `sms_messages`,
`sms_consents`. Eksport RODO zawiera koperty (sygnatariusze bez
telefonów), historię SMS i zgody wyłącznie z maskami numerów; purge
usuwa wszystkie cztery tabele przed umowami/powiadomieniami.
Każda wysyłka, zgoda, anulowanie/przypomnienie (panel), test
połączenia i podpisanie umowy zapisuje zdarzenie audytu.

## UI i API

- `/settings/integrations` — status dostawców, brakujące env, test
  połączenia (owner/admin), zgoda SMS z telefonem, historia kopert
  i SMS, koszty netto bieżącego miesiąca. PL/EN.
- `/contracts` — wysyłka do podpisu (poziom + sygnatariusze), status
  kopert umowy, anulowanie/przypomnienie z komunikatem panelu.
- API: `GET/POST /api/sign-sms` (akcje `send-signing`,
  `cancel-request`, `remind`, `sms-consent`, `sms-revoke`,
  `test-connection`), webhooki jak wyżej. Uprawnienia:
  `contracts:manage` wysyłka, `command:manage` zgoda SMS,
  `operator:manage` + rola owner/admin test połączenia.

## Testy i fixture e2e

E2E nie woła żywych dostawców. Tryb fixture (odpowiedzi o kształcie
dokumentacji z pliku) włącza się wyłącznie jawnie:
`SALDO_SIGN_SMS_FIXTURE_FILE=tests/fixtures/sign-sms-fixture.json`
+ `SALDO_ALLOW_FIXTURES=1` w aplikacji (blokowane przy
`SALDO_ENV=production`), `SALDO_E2E_SIGN_SMS_FIXTURE=1` +
`SALDO_E2E_AUTOSIGNLY_WEBHOOK_KEY` + `SALDO_E2E_JUSTSEND_WEBHOOK_SECRET`
w teście; aplikacja musi mieć te same sekrety w
`AUTOSIGNLY_WEBHOOK_KEY` / `JUSTSEND_WEBHOOK_SECRET` oraz dummy
`AUTOSIGNLY_API_KEY`/`AUTOSIGNLY_API_SECRET`/`JUSTSEND_APP_KEY`/
`JUSTSEND_SENDER`. Wyniki fixture są oznaczone `fixture=true`.
Bez fixture e2e sprawdza uczciwe stany nieskonfigurowane (503).

## Ograniczenia / konta właściciela

- Konta i klucze AutoSignly oraz JustSend zakłada właściciel;
  prepaid JustSend i limity AutoSignly po jego stronie.
- Brak endpointów cancel/remind w API AutoSignly v1 (panel).
- `SES_SMS` nie jest eIDAS AES bez pisemnego potwierdzenia.
- Nazwy nagłówków webhooka i kształt odpowiedzi API do potwierdzenia
  przy pierwszym podpisie/SMS na żywo (status
  IMPLEMENTED_BUT_UNVERIFIED do tego czasu).
