# Bezpieczeństwo SALDO

Bezpieczeństwo jest częścią architektury, nie dodatkiem.

- Izolacja danych klientów na poziomie każdej tabeli (`organization_id`)
  i każdej operacji; testy izolacji tenantów są obowiązkowe.
- Szyfrowanie w transmisji i w spoczynku; sekrety wyłącznie w menedżerze
  sekretów, nigdy w kodzie ani repozytorium.
- MFA dla użytkowników; RBAC + ABAC; agenci bez stałych uprawnień
  płatniczych — wykonanie tylko przez krótkotrwały token mandatu.
- Audyt append-only z łańcuchem hashy; eksport audytu dla właściciela.
- Ochrona przed prompt injection: treść dokumentów i API to dane, nie
  instrukcje; plany agentów weryfikuje niezależny Guardian.
- Dane osobowe i finansowe trafiają do dostawcy AI tylko przy odpowiedniej
  podstawie, umowie i ocenie warunków przetwarzania; darmowe modele nie są
  domyślnie dopuszczone do poufnych dokumentów.
- Minimalizacja danych, polityki retencji, kontrola eksportu, kopie zapasowe
  i procedury awaryjne; przygotowanie do RODO.
- Zmiany reguł podatkowych, uprawnień i mechanizmów bezpieczeństwa wymagają
  wersjonowania, testów regresji i kontrolowanego wdrożenia — agenci nie
  zmieniają ich samodzielnie.

## Hardening HTTP (P0, wdrożone)

Middleware (`src/middleware.ts`) dokłada do każdej odpowiedzi:

- **Nagłówki bezpieczeństwa**: CSP (`default-src 'self'`,
  `frame-ancestors 'none'`, `object-src 'none'`; `unsafe-inline` dla
  skryptów/stylów wymagane przez bootstrap Next.js do czasu CSP
  z nonce), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy`, `Permissions-Policy`, COOP/CORP. **HSTS tylko**,
  gdy żądanie faktycznie przyszło po HTTPS — bezpośrednio albo przez
  zaufane proxy (`TRUST_PROXY=true` + `X-Forwarded-Proto: https`).
- **Limity body**: JSON maks. 1 MB (413), uploady multipart maks. 26 MB;
  zapisy API z treścią inną niż `application/json` (poza uploadami)
  dostają 415. `readJsonBody` egzekwuje limit także dla chunked body
  bez `Content-Length`.
- **Rate limiting** (429 + `Retry-After`, SEC-05, migracja 0039):
  logowanie per IP i per konto, rejestracja per IP i per konto, reset
  hasła, cron per IP, AI per organizacja, ekstrakcja dokumentów per
  sesja, odświeżanie zewnętrzne per sesja, klucz API per klucz oraz
  domyślny sufit dla każdego zapisu API (sesja + IP), więc żaden
  endpoint mutujący nie jest nielimitowany. Liczniki żyją w
  PostgreSQL (`rate_limit_windows`, klucze hashowane SHA-256) —
  wspólne dla wszystkich instancji i odporne na restart; przy braku
  bazy degradują do liczników w pamięci procesu zamiast znikać.
- **Request id**: przyjmowany z nagłówka (po walidacji formatu) albo
  generowany; zwracany w `X-Request-Id` i logowany.
- Cookie sesji: `HttpOnly`, `SameSite=Lax`, `Secure` zawsze
  w produkcji (nie da się wyłączyć), opcjonalnie wymuszane poza nią
  przez `SESSION_COOKIE_SECURE=true`.

`TRUST_PROXY=true` ustawiaj **tylko** za zaufanym proxy/load balancerem,
który nadpisuje `X-Forwarded-For`/`X-Forwarded-Proto`. Bez niego IP
klienta jest nieznane: reguły IP kluczują wtedy na hash user-agenta
(podrabialny, ale tylko wtórny sufit), żeby jeden wspólny kubełek nie
pozwalał atakującemu zablokować wszystkich użytkowników; główną
bramką pozostają reguły per konto/sesja/organizacja.

## Izolacja tenantów i SSRF (SEC-02/DB-01/SEC-04, migracja 0039)

- Każdy jednokolumnowy FK między tabelami tenanta jest composite FK
  `(kolumna, organization_id) -> (id, organization_id)`: powiązanie
  rekordu innej organizacji jest niemożliwe na poziomie bazy, także
  przy błędzie warstwy aplikacji (parentContractId, mailbox
  documentId/caseId, SMS notificationId walidowane też w serwisach).
- RLS świadomie nie jest włączone: aplikacja łączy się jedną rolą
  właściciela i nie ustawia kontekstu organizacji per transakcja,
  więc polityki byłyby pozorne albo blokowałyby cały ruch. Plan:
  osobna rola aplikacji bez własności tabel, `set local
  app.organization_id` w każdej transakcji tenanta, polityki
  `using (organization_id = current_setting(...))`, testy izolacji
  na poziomie SQL. Do tego czasu composite FK jest drugą linią obrony.
- Wychodzące żądania do adresów użytkownika (sklepy e-commerce,
  webhooki public API) idą przez `safeFetchHttps`: DNS fail-closed
  (błąd/pusta odpowiedź/prywatny adres = odmowa, także odpowiedź
  mieszana), połączenie pinowane do zwalidowanego IP przy zachowanym
  SNI/walidacji certyfikatu hosta (koniec TOCTOU rebindingu), bez
  redirectów, z timeoutem i limitem rozmiaru odpowiedzi.
- Idempotencja mutacji krytycznych jest claim-first (IDEM-01):
  faktury (`Idempotency-Key`), public API, koperty podpisu i SMS
  zajmują wiersz claim przed wykonaniem/wywołaniem dostawcy;
  powtórka odtwarza wynik, inny payload pod kluczem to 409, równoległa
  powtórka to 409 do ponowienia. Wysyłka mailbox zajmuje status
  `sending` atomowym UPDATE (IDEM-02). Webhooki Stripe mają watermark
  zdarzeń per obiekt (BILL-02): starsze zdarzenie nie cofa snapshota
  tego samego obiektu, status terminalny nie jest wskrzeszany bez
  ściśle nowszego zdarzenia dla tego obiektu. Przejścia statusu
  subskrypcji sterowane fakturami (past_due/active) zapadają jednak
  na podstawie stanu faktury i grafu przejść, nie daty zdarzenia —
  opóźnione `invoice.payment_failed` musi wylądować mimo nowszego
  snapshota subskrypcji (reguła doprecyzowana 2026-12-14,
  docs/BILLING.md).

## Sekrety w spoczynku

Tokeny KSeF, sekrety bankowe i sekrety TOTP są szyfrowane AES-256-GCM
kluczami z środowiska (`KSEF_CREDENTIAL_KEY`, `BANKING_CREDENTIAL_KEY`,
`AUTH_SECRET_KEY`; każdy 32 bajty base64, poza bazą). Brak klucza =
jawna odmowa zapisu/odczytu (503), nigdy zapis jawny. Wiersze TOTP
sprzed szyfrowania są przeszyfrowywane leniwie przy pierwszym odczycie.
Rotacja kluczy i KMS to pozycja P1 planu produkcji.

## Observability minimum

- Logi strukturalne JSON (jedna linia = jeden obiekt) na stdout/stderr:
  czas, poziom, zdarzenie, request id, metoda, ścieżka; odrzucenia
  middleware z kodem statusu i czasem; błędy nieobsłużone przez
  `onRequestError` (`src/instrumentation.ts`) z nazwą błędu i trasą.
  Pola wyglądające na sekrety są wycinane w loggerze; treści
  dokumentów, body żądań i danych finansowych nie logujemy.
- `GET /api/health` — readiness: `SELECT 1` z timeoutem 2 s + wersja
  zastosowanej migracji; 503 przy degradacji. `GET /api/health/live` —
  liveness bez bazy. Monitor uptime powinien sprawdzać readiness,
  a alerty 5xx podpinać pod logi/`onRequestError` (docelowo Sentry).
- Klient nigdy nie widzi stack trace'a: błędy API to komunikaty PL,
  a globalna strona błędu nie pokazuje wnętrzności serwera.

## Magazyn dokumentów i kopie zapasowe (P0-3, P0-4)

Dokumenty produkcyjnie leżą w magazynie S3-compatible
(`STORAGE_BACKEND=s3`): klucze tenant-scoped i content-addressed,
checksum SHA-256 weryfikowany przy każdym odczycie, presigned URL
maks. 15 minut, brak konfiguracji S3 to jawny błąd zamiast cichego
fallbacku na dysk. Bucket produkcyjny wymaga wersjonowania, SSE
i blokady publicznego dostępu. Kopie bazy (pg_dump custom, manifest
z checksumami, opcjonalne szyfrowanie klienta AES-256-GCM kluczem
spoza bucketu, retencja 7/4/6, alert briefingu przy braku świeżej
kopii) oraz bramki odtwarzania opisuje
[docs/BACKUP_RESTORE.md](BACKUP_RESTORE.md).

## Auth i członkowie (P0-5)

Enrollment MFA (pending sekret szyfrowany, QR generowany lokalnie, kody
odzyskiwania hashowane i jednorazowe, blokada replay TOTP), weryfikacja
email i reset hasła na tokenach hashowanych z anty-enumeracją,
zaproszenia bez roli właściciela, ochrona ostatniego właściciela,
polityka MFA organizacji z okresem łaski, sesje z metadanymi i limitem
bezczynności oraz audyt zdarzeń konta opisuje [docs/AUTH.md](AUTH.md).
Bez SMTP linki auth nie są wysyłane i status mówi to wprost.
