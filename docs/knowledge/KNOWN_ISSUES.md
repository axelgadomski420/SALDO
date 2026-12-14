# KNOWN_ISSUES — SALDO

Wersja: 2026-12-14.

- Brak stagingu/produkcji w UE, CI (uprawnienie Workflows GitHub
  albo ręczny ci.yml), kont dostawców, prawnika i pilota —
  system nie jest produktem produkcyjnym.
- Integracje zweryfikowane żywym żądaniem: tylko biała lista VAT
  i NBP. KSeF bez tokenu testowego MF; XML strukturalne bez
  walidacji XSD (JPK, e-sprawozdanie, e-Deklaracje).
- Rate limiting per proces (Redis przed skalą wieloinstancyjną),
  CSP z unsafe-inline do czasu nonce, brak rotacji kluczy.
- Axe-core/czytnik ekranu niezweryfikowane (brak przeglądarki w
  środowisku budowy); push niezweryfikowany na żywym FCM/APNs.
- Pamięć: wyszukiwanie semantyczne niedostępne bez providera
  embeddingów; klasyfikacja dokumentów deterministyczna może
  wymagać korekty człowieka.
- Szablony pism i dokumenty prawne wymagają weryfikacji prawnika
  przed produkcją; pisma nie są poradą prawną ani reprezentacją.
- Audyt 2026-12-14 (docs/MASTER_EXCELLENCE_AUDIT.md): F-03 budżet
  AI bez rezerwacji,
  F-11C
  limit ulgi na jedno dziecko tylko ostrzega, brak loading/error
  boundaries, brak testów obciążeniowych. Naprawione w audycie:
  F-01 floor poufności AI, CSRF Origin, F-11A/B PIT, F-06
  harmonogram agentów, F-07 AI poza transakcją, F-17 blocked→planned.
- Audyt obszarowy: TEST-01 serwisy bez unit testów. Naprawione
  2026-12-14 (tests/services-db.test.ts, 19 testów integracyjnych
  serwisów na prawdziwej bazie, loader aliasu @/ tests/helpers;
  mapa pokrycia docs/TEST_COVERAGE.md: 52/115 plików src/server z
  testem bezpośrednim, reszta e2e + domeny). Wcześniej naprawione
  2026-12-14 (migracja 0039): SEC-02/DB-01 composite FK (RLS
  odroczone z planem, docs/SECURITY.md), SEC-04 safeFetchHttps
  fail-closed z pinowaniem IP, SEC-05 rate limiting w PostgreSQL,
  IDEM-01 claim-first, IDEM-02 claim wysyłki mailbox, BILL-02
  watermarki Stripe (2026-12-14 doprecyzowane: watermark chroni
  snapshoty obiektów, przejścia past_due/active z faktur zapadają
  wg stanu i grafu przejść — opóźniony payment_failed ląduje;
  e2e fake Stripe PASS w całości). Naprawione: SEC-01 push SSRF,
  BILL-01 checkout idempotency, SEC-03 APP_BASE_URL, SEC-09 CSV
  injection oraz (przyrost P1 2026-12-14) F-02 polityka AI per
  model z rejestrem decyzji, API-01 wrapper błędów na 268
  handlerach, FE-01 słownik EN jako async chunk (PL bez słownika
  w initial bundle), CI-01 poprawny workflow w docs/CI.md (aktywacja
  czeka na uprawnienie Workflows/ręczne wgranie), IP-01 rejestr
  licencji docs/LICENSES.md + LICENSE szkic.
- Naprawione 2026-12-14 (migracja 0036, docs/FUTURE_ENGINE.md):
  F-13 prognoza ze zobowiązaniami, zaliczkami, podatkami/ZUS,
  ratami, sezonowością i luką płynności; F-04 RED TEAM w
  obliczeniach produkcyjnych z rejestrem weryfikacji i blokadą
  rozbieżności.
