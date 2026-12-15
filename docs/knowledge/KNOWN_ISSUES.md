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

- Audyt braków produkcyjnych 2026-12-14
  (docs/PRODUCTION_GAPS_AUDIT.md): naprawione GAP-01 bramki
  fixture ujednolicone w src/server/productionGuard.ts (CRM
  kluczował tylko na NODE_ENV), GAP-02 GUS_BIR_ENV=test twardo
  blokowane na produkcji, GAP-03 walidacja startowa env
  produkcyjnych fail-fast (register w instrumentation, raport
  tylko nazwy zmiennych), GAP-04 skaner demo
  tests/production-hygiene.test.ts. Otwarte kodowe P2/P3:
  F-03 rezerwacja budżetu AI, F-05 timeout/retry kontraktów
  agentów, F-11C limit ulgi na dziecko, F-15 reguły 2027,
  skan AV uploadów, RLS (plan), Redis przed skalą, CSP nonce,
  procedura naruszenia RODO (decyzja właściciela), job retencji,
  F-18 reaper zadań, XSD, embeddingi.

2026-12-14 (migracja 0047): F-11C — wyjątek od limitu ulgi na
jedno dziecko dla jedynaka z niepełnosprawnością (art. 27f
ust. 2e) nie jest liczony, bo formularz ulg nie zbiera danej
o niepełnosprawności dziecka; do uzupełnienia przy rozbudowie
formularza. Dochód do limitu liczony bez dochodów liniowych
(art. 30c) — formularz PIT osobistego ich nie zbiera.

2026-12-14 (migracja 0050, PFRON etap 1): F-11C DOMKNIĘTE —
flaga onlyChildDisabled przy uldze na dzieci
(personal_reliefs.only_child_disabled), zasilana z rejestru
orzeczeń modułu PFRON albo oświadczenia podatnika, wyłącza limit
z art. 27f ust. 1 zgodnie z ust. 2e; testy w tests/pfron.test.ts.
Pozostałość F-11C bez zmian: dochód do limitu bez dochodów
liniowych (art. 30c), bo formularz ich nie zbiera.

2026-12-15 (redesign premium): zrzuty ekranu w public/guide/
i w /help (src/guide-images) pokazują poprzedni wygląd aplikacji.
Próba odświeżenia w środowisku budowania nie powiodła się:
lokalna instancja Chromium odrzuca nawigację do http://127.0.0.1
(ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS) niezależnie od flag
i polityk; pliki nadpisane stroną błędu przywrócono z kopii
~/workspace/user-guide/assets. Odświeżenie wymaga przeglądarki
z prawem dostępu do localhost (sesja użytkownika) — patrz
NEXT_ACTIONS. Ekrany zbudowane z gołej semantyki bez klas
wspólnych (poza przebudowanymi w tym przyroście) dostały tylko
globalną typografię i styl tabel, bez indywidualnego projektu.
- Port D1 (2026-12-15, docs/D1_PORT.md): backend Cloudflare D1
  dokłada się obok PostgreSQL. Znane różnice: transakcje z
  UPDATE/DELETE wykonują zapisy natychmiastowo pod mutexem
  (rollback ich nie cofa — ochroną są UNIQUE i idempotencja),
  brak FTS w pamięci (gałąź ilike), 2 pominięte CHECK-i tablicowe
  (walidacja w aplikacji), progi czasu co do sekundy. Deploy na
  żywo czeka na Workers Paid i ważny token API wranglera —
  token w folderze operatorskim nie przechodzi weryfikacji CF.
