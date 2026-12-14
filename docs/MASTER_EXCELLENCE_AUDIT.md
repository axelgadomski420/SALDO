# SALDO — MASTER AUDIT & EXCELLENCE ENGINE

Forensic audit 2026-12-14. Baza: lokalny commit `61d294c`, zdalny head
przed audytem `965e0c9e50a5f23711944df36155dfec307d91c3` (Etap D).
Metoda: odczyt kodu/schematu/testów, grep, uruchomione testy, typecheck,
build, audyt a11y, pomiary. Ocena na podstawie kodu, nie README.
Ceny bez zmian: PRIVATE 99 / JDG 149 / COMPANY 499 / FOUNDATION 499 zł
brutto miesięcznie.

## A. Executive Summary

SALDO to szeroki, przetestowany modularny monolit (Next.js 15.5 / React
19.3 / TypeScript, PostgreSQL, 452 pliki src, ok. 148 tys. linii z
słownikami i18n, 206 tras API, 58 stron, 188 tabel, 34 migracje,
223 indeksy, 21 agentów), który **nie jest jeszcze produktem
produkcyjnym**: brak stagingu UE, CI na GitHubie, kont dostawców,
prawnika i pilota. Tylko 2 z 26 integracji zweryfikowano żywym
żądaniem (biała lista VAT, NBP).

Najważniejsze ryzyka znalezione w audycie:

1. **P1 — poufne dane finansowe mogły trafić do darmowych modeli AI**
   przez błędną klasyfikację w miejscach wywołania (ustalenia agentów,
   briefing, wolny endpoint) — naprawione w tym przyroście (F-01).
2. **P1 — zatwierdzenie polityki danych per dostawca** (OpenRouter =
   setki endpointów podwykonawców) — do decyzji właściciela (F-02).
3. **P2 — błędne liczby PIT** (samotny rodzic ze współmałżonkiem,
   ryczałt najmu bez progu 100 tys. zł) — naprawione (F-11A/B).
4. **P2 — prognoza płynności pomija zobowiązania zakupowe i zaliczki
   PIT/CIT/ZUS** — strukturalnie optymistyczna (F-13).
5. **P2 — RED TEAM/GUARDIAN z Etapu C to martwy kod** poza testami;
   harmonogram odświeżał 9/21 agentów — harmonogram naprawiony,
   wpięcie RED TEAM do obliczeń pozostaje (F-04/F-06).

Zalety potwierdzone dowodami: pieniądze w groszach/BigInt, reguły
podatkowe ze źródłem i bramką roku, PCAFE z mandatem i tokenem
jednorazowym, uczciwe statusy integracji, izolacja tenantów w
zapytaniach (organization_id w 1441 miejscach warstwy serwerowej),
webhooki z weryfikacją podpisu, brak sekretów w kodzie (skan grep),
0 TODO/FIXME, 1 `any`, 0 `dangerouslySetInnerHTML`.

Gotowość produkcyjna: **kod gotowy do pilota po stagingu; produkcja
NIE** (sekcja N).

Pięć rekomendacji: (1) staging UE + CI + pilot; (2) zatwierdzanie
polityki AI per model; (3) zobowiązania i zaliczki w prognozie;
(4) RED TEAM wpięty w PIT/podatki/terminy; (5) budżet domowy PRIVATE
+ governance COMPANY/FOUNDATION (największe luki produktowe).

## B. Architecture Map

Modularny monolit, trzy warstwy: `src/domain` (czysta logika,
deterministyczne silniki: money, tax, payroll, forecast, brain,
autonomy, pricing), `src/server` (serwisy per moduł, pool pg, guardy
organizacji, adaptery integracji), `src/app` (58 stron, 206 tras API,
middleware: nagłówki bezpieczeństwa, limity ciała, rate limiting,
od tego przyrostu CSRF Origin). Baza: migracje SQL 0001–0034 źródłem
prawdy, checksumy, 188 tabel, 504 FK, 522 CHECK, 120 UNIQUE, kwoty
`*_minor bigint` (158 kolumn; 6 `int` — do przeglądu przy skali).
Kolejki: operator/scheduler w bazie (claim atomowy, backoff,
dead-letter). Brak Redis/Qdrant/Prisma/Python — świadomie, mimo
wczesnej specyfikacji. Punkty pojedynczej awarii: jedna instancja
(rate limit w pamięci), jeden pool, brak lease/reapera zadań (F-18).
Architektura właściwa dla tysięcy użytkowników; mikroserwisy
nieuzasadnione. Skala wymaga: Redis rate-limit, worker osobny,
PITR, read replica dopiero po pomiarach.

## C. Module Audit (oceny 0–100: bezpieczeństwo/poprawność/kompletność/wydajność/UX/testy/utrzymanie/produkcja)

| Moduł | Ocena łączna | Dowód / główny brak |
| --- | ---: | --- |
| Auth/MFA/RBAC | 82 | scrypt, TOTP, recovery, sesje hashowane; brak rotacji kluczy |
| Księgowość/dekretacja | 78 | Wn/Ma, okresy zamknięte; brak XSD |
| Tax Engine/JPK/CIT/PIT JDG | 74 | źródła i lata; estoński CIT/IP Box brak |
| PIT/ZUS osoby prywatnej | 68 | po naprawie F-11; brak PIT-OP, ulg art. 21 |
| KSeF | 62 | pełny cykl w kodzie, zero żywych testów tokenem |
| Bankowość AIS | 66 | Salt Edge+Kontomatik, niezweryfikowane; PIS brak celowo |
| AI Router | 70 | polityka rdzenia dobra; F-01 naprawione, F-02/F-03 otwarte |
| Agenci/BRAIN | 64 | 21 kontraktów-szablonów; RED TEAM martwy (F-04/F-05) |
| COMMAND CENTER/UX | 72 | a11y statycznie czyste; brak loading/error boundaries |
| Umowy/SIGN/SMS | 70 | ryzyka z cytatami; dostawcy niezweryfikowani |
| NGO/Grant Firewall | 72 | firewall egzekwowany; brak governance fundacji |
| Płatności Stripe | 74 | gross inclusive, snapshoty; brak żywego konta |
| RODO/eksport/usuwanie | 78 | legal hold, anonimizacja audytu |
| Operacje/monitoring | 60 | metryki/alerty w kodzie; brak stagingu i CI |
| Pamięć/uczenie | 70 | typowana, superseding; brak semantyki |

## D. Security Report

Potwierdzone dobre: parametryzowane zapytania (brak interpolacji SQL
w `query(\`...${`)`), magic bytes uploadu + limit 25 MB, CSP/frame
deny/nosniff/HSTS warunkowe, rate limiting auth/cron/webhooków,
SSRF guard webhooków wychodzących (DNS + IP prywatne,
`src/domain/publicApi.ts:126`), timing-safe porównania (19 miejsc),
sekrety tylko env, szyfrowanie AES-256-GCM poświadczeń.
Znaleziska: CSRF tylko SameSite=Lax → **naprawione** Origin/
Sec-Fetch-Site w middleware; CSP `unsafe-inline` do czasu nonce
(P2, znane); rate limit per proces (P2 przed skalą); brak skanu
antywirusowego uploadów (P2); brak rotacji kluczy szyfrujących (P2);
zależności: 7 pakietów runtime, wersje bieżące, `npm audit` bez
wyniku w środowisku offline — zweryfikować w CI (P3).
IDOR: guardy organizacji/dokumentu/członka na trasach, zapytania
filtrowane organization_id, e2e sprawdza granicę tenanta 404 w
każdym module — nie znaleziono trasy bez guardu poza publicznymi
(health, reset hasła, webhooki z podpisem).

## E. AI Audit

21 agentów deterministycznych z kontraktami (wersja+hash przebiegu),
CEO/STRATEGIST/RED TEAM critique w cyklu strategii, GUARDIAN pakietów
PCAFE (`autonomy.ts:611`). Braki: F-01 naprawione (floor
confidential-financial); F-02 zatwierdzanie per dostawca zamiast per
model (P1, rekomendacja); F-03 budżet AI bez rezerwacji — równoległe
wywołania przechodzą bramkę (P2); F-04 `redTeamVerify*`/`guardianGate`
tylko w testach (P2); F-05 kontrakty identyczne szablony, timeout/
retry nieegzekwowane (P2); F-06 harmonogram 9/21 → **naprawione** na
16 agentów produkujących ustalenia; F-07 wyjaśnienia AI w transakcji
DB → **naprawione** (przed transakcją). Koszty: micro-USD BigInt,
budżety per organizacja, prompt nie jest zapisywany, `verified:false`.

## F. Integration Register

Bez zmian względem `docs/knowledge/INTEGRATION_REGISTER.md` i kodu:
IMPLEMENTED_AND_VERIFIED: biała lista VAT, NBP. IMPLEMENTED_BUT_
UNVERIFIED: KSeF, REGON, VIES, Salt Edge, Kontomatik, Stripe,
Allegro/Shopify/Woo, AI providers, SMTP, S3, Sentry, ELI, KRS, CEIDG
(token), AutoSignly, JustSend. DOCUMENTED_NOT_IMPLEMENTED:
e-Deklaracje/JPK bramka. ACCESS_REQUIRES_AGREEMENT: e-Doręczenia,
Poczta Polska, eZUS, mojeID/mObywatel. NO_PUBLIC_API: e-Urząd
Skarbowy/Twój e-PIT, CRBR. BLOCKED: ePUAP korespondencja ogólna.
Workflow manualny z dowodem istnieje dla kanałów zablokowanych
(MAILBOX `blocked_no_integration`, potwierdzenie ręczne z Evidence ID).

## G. Financial & Tax Correctness

Rdzeń: grosze/BigInt, alokacje largest-remainder, korekty ze znakiem,
zaokrąglenia art. 63, reguły 2025/2026 ze źródłem, rok bez reguł =
jawna odmowa. Naprawione: F-11A/B. Otwarte: F-11C limit ulgi na jedno
dziecko tylko ostrzega i testuje podstawę zamiast dochodu (P2,
rekomendacja — zmiana krytycznego obliczenia do zatwierdzenia);
F-13 prognoza bez zobowiązań/zaliczek (P2); F-14 ścieżki float
(payroll chorobowe, SCOUT FX) ograniczone do ≤1 gr, niespójność
SCOUT vs twin (P3); F-15 horyzont reguł 2026, brak procesu alertu na
2027, parametry ZUS osoby niekluczowane rokiem (P3). Cennik: jedno
źródło `pricing.ts`, brutto wszędzie w kodzie; **naprawione** stare
„499 zł netto” w README/docs/NGO i martwych frazach i18n, skaner
rozszerzony (F-16).

## H. UX & Product Audit

58 stron, PL/EN kompletne (skaner fraz), a11y statyczne 58 stron 0
naruszeń, cele 44px, kontrast pilnowany testem. Braki: brak
`loading.tsx`/`error.tsx` (0 plików) — stany ładowania/błędu per
komponent, brak granicy błędu trasy (P2); 63 komponenty klienckie,
First Load JS ok. 247–257 kB/stronę (P3); PRIVATE bez budżetu
domowego (F-08, P2), COMPANY bez uchwał/governance (F-09, P2),
FOUNDATION bez statutu/organów/wolontariatu (F-10, P2) — największe
luki względem wizji czterech profili.

## I. Performance & Scalability

Pomiary lokalne 2026-12-14: `npm test` 593 testy 23 s; build 1 m 53 s;
First Load JS 247–257 kB, shared 103 kB, `.next/static` 2,9 MB;
typecheck ok. 10 s. Brak testów obciążeniowych (P2) — przygotować
scenariusze: 1000 dokumentów, odświeżenie agentów 16×, briefing,
eksport RODO. Listy limitowane (limit 100 w brain-context/invoices),
brak paginacji kursorowej w API publicznym częściowo. N+1: nie
znaleziono wzorca zapytania w pętli po wierszach w próbce serwisów;
wyjaśnienia AI sekwencyjne do maxFindings (koszt, nie DB — F-07
naprawione transakcyjnie). Koszt użytkownika: AI budżet domyślny
5 USD/mies. ogranicza ryzyko; SMS/podpisy liczone per operacja.

## J. Test Coverage & Reliability

593 testy jednostkowe (53 pliki), e2e 326 kroków na PostgreSQL 19
(migracje od zera), a11y statyczne, skanery cen/i18n. Luki: brak
testów obciążeniowych i failure-recovery (crash w `executing`),
brak axe/czytnika ekranu, brak XSD, integracje na fixture, brak CI
na GitHubie (ci.yml tylko lokalnie — uprawnienie Workflows).
Każda naprawa tego przyrostu ma test regresji.

## K. Priority Backlog

Format: ID · priorytet · moduł · lokalizacja · dowód · wpływ/ryzyko ·
rozwiązanie · zależności · test · złożoność.

- **F-01 · P1 · AI · `agents/service.ts:52`, `briefing/service.ts:267`,
  `api/ai/complete/route.ts:90`** · sensitivity internal dla treści z
  kwotami/kontrahentami, klient mógł obniżyć klasyfikację · poufne
  dane do darmowych modeli · floor confidential-financial ·
  brak · test `effectiveSensitivity` · S · **NAPRAWIONE**.
- **F-02 · P1 · AI · `server/ai/service.ts:222`, `providers.ts:40`** ·
  `dataPolicyApproved` per provider · OpenRouter zatwierdza setki
  podwykonawców · zatwierdzanie `provider:model` + ZDR · decyzja
  właściciela/DPA · test selekcji · M · **NAPRAWIONE** (przyrost P1:
  allowlista per model i klasa, rejestr decyzji migracja 0035,
  legacy env ignorowane, OCR Mistral per model).
- **CSRF · P1 · bezpieczeństwo · `middleware.ts`** · tylko
  SameSite=Lax · atak same-site · Origin/Sec-Fetch-Site · brak ·
  test hardening · S · **NAPRAWIONE**.
- **F-11A/B · P2 · PIT · `domain/personal-tax.ts`** · gałąź joint dla
  single_parent; ryczałt 8,5% bez progu · błędny podatek · kolejność
  gałęzi + podział 8,5/12,5% · brak · testy personal-tax · S ·
  **NAPRAWIONE**.
- **F-06 · P2 · agenci · `operator/service.ts:412`,
  `strategy/service.ts:43`** · harmonogram 9/21 · terminy urzędowe i
  duplikaty płatności nieodświeżane · lista 16 agentów · brak ·
  e2e · S · **NAPRAWIONE**.
- **F-07 · P2 · agenci · `agents/service.ts`** · AI w transakcji DB ·
  blokada połączenia · wyjaśnienia przed transakcją · brak · e2e · S ·
  **NAPRAWIONE**.
- **F-17 · P3 · PCAFE · `domain/autonomy.ts`** · blocked tylko →
  cancelled · operacja nie do wznowienia po naprawie konfiguracji ·
  blocked → planned (pełna rewalidacja) · brak · test autonomy · S ·
  **NAPRAWIONE**.
- **F-16 · P3 · cennik/docs · README, docs/NGO, i18n** · „499 zł
  netto” · dezinformacja cenowa · poprawka + szerszy skaner · brak ·
  test cases-mailbox · S · **NAPRAWIONE**.
- **F-03 · P2 · AI budżet** · brak rezerwacji · przekroczenie budżetu
  przy równoległości · rezerwacja transakcyjna · migracja · test
  współbieżności · M.
- **F-04 · P2 · RED TEAM** · **NAPRAWIONE 2026-12-14** (migracja
  0036, docs/FUTURE_ENGINE.md): niezależne przeliczenie prognozy,
  podatków, płac, pakietów płatności, sprawozdań i zeznań rocznych
  w produkcji, rejestr `red_team_verifications`, rozbieżność
  blokuje zatwierdzenie (test celowo błędnego wyniku).
- **F-05 · P2 · kontrakty agentów** · szablon, timeout nieegzekwowany
  · kontrakty per agent + enforcement · brak · test runnera · M.
- **F-08/F-09/F-10 · P2 · profile** · budżet domowy, governance
  spółki, statut/organy fundacji · wizja profili niepełna · moduły
  per profil · decyzje produktowe · e2e · L każde.
- **F-11C · P2 · PIT** · limit ulgi na dziecko · zawyżona ulga ·
  hard-stop/override jawny · zatwierdzenie właściciela · test · S.
- **F-13 · P2 · prognoza** · **NAPRAWIONE 2026-12-14** (migracja
  0036, docs/FUTURE_ENGINE.md): zobowiązania zakupowe i zaliczki
  do dostawców, podatki VAT/PIT/CIT i ZUS z kalendarza, płace,
  umowy/raty kredytów i leasingu, raty windykacyjne, sezonowość
  z 12+ miesięcy, transze grantów poza gotówką swobodną,
  horyzonty 30/90/180, luka płynności z działaniami.
- **F-18 · P3 · workflow** · brak lease/reapera · zawieszone
  executing/running · reaper → needs_reconciliation/requeue ·
  scheduler · test recovery · M.
- **F-14/F-15/F-22 · P3** · float w ścieżkach pobocznych; horyzont
  reguł 2027; skaner sekretów pamięci (PESEL bez etykiety) · S–M.
- **UX · P2** · brak loading/error boundaries · dodać per sekcja · S.
- **P0 właścicielskie** · staging UE, CI, token KSeF, prawnik, konta
  dostawców, pilot — bez nich produkcja niedopuszczalna.

## L. Implemented Improvements

W tym przyroście (każda z testem regresji): floor poufności AI
(F-01), CSRF Origin, PIT single_parent i próg ryczałtu (F-11A/B),
harmonogram 16 agentów (F-06), wyjaśnienia AI poza transakcją
(F-07), PCAFE blocked→planned (F-17), cennik w docs + skaner (F-16).
Weryfikacja: patrz raport końcowy przyrostu (testy/typecheck/build/
a11y/e2e).

## M. Remaining Work

Backlog sekcji K poza naprawionymi; architektura docelowa: monolit
modularny + osobny worker + Redis (rate limit/kolejki) + staging UE
z PITR/S3 wersjonowanym + CI + monitoring zewnętrzny; modernizacja
bez przepisywania: najpierw F-02/F-03/F-04/F-13, potem moduły
profili, potem skala. IP: rejestr `docs/knowledge/OWNERSHIP_IP.md`
istnieje; braki do transferu: umowy z dostawcami, wycena, dokumenty
przeniesienia (prawnik), rejestr kosztów rozwoju bieżąco.

## N. Production Readiness

**NIE gotowe do produkcji komercyjnej.** Gotowe do pilota po:
stagingu UE, CI, tokenie testowym KSeF, kontach AutoSignly/JustSend/
Stripe test, weryfikacji prawnej dokumentów i szablonów. Kod,
testy i uczciwość statusów są na poziomie umożliwiającym pilot
1–3 firm; ryzyka P1 z audytu naprawione lub jawnie przypisane
decyzji właściciela (F-02).

## Uzupełnienie: audyty obszarowe (bezpieczeństwo/backend/DB, frontend/testy/IP)

Trzy równoległe audyty read-only dostarczyły dodatkowych znalezisk;
najważniejsze naprawiono w drugiej partii tego przyrostu:

- **SEC-01 · P1 · SSRF przez endpoint Web Push — NAPRAWIONE.**
  Walidacja przyjmowała dowolny https i http://localhost w każdym
  środowisku, wysyłka bez timeoutu/redirect guard, a upsert pozwalał
  przejąć cudzy endpoint. Teraz: publiczny https port 443 (reguły
  webhooków), loopback tylko za jawnym `SALDO_PUSH_ALLOW_LOOPBACK`,
  `redirect:"error"`, timeout 10 s, endpoint innego użytkownika → 409.
- **BILL-01 · P1 · podwójna subskrypcja Stripe przy równoległym
  checkout — NAPRAWIONE.** Losowy klucz idempotencji zastąpiony
  deterministycznym per organizacja+plan+wersja cennika+dzień UTC.
- **SEC-03 · P2 · host poisoning linków email — NAPRAWIONE.**
  Produkcja bez poprawnego `APP_BASE_URL` fail-closed zamiast origin
  z nagłówka Host.
- **SEC-09 · P3 · CSV formula injection — NAPRAWIONE** w obu
  eksporterach CSV (prefix `'` dla `= + - @`).
- **SEC-06 CSRF** potwierdzone niezależnie — naprawione w partii 1.

Naprawione 2026-12-14 (migracja 0039, testy regresji
tests/security-p2.test.ts + e2e): SEC-02 cross-tenant FK (composite
FK dla wszystkich powiązań tenanta + walidacja parentContractId,
mailbox documentId/caseId, SMS notificationId), DB-01 composite FK
(RLS odroczone z planem w docs/SECURITY.md — rola aplikacji +
kontekst organizacji per transakcja), SEC-04 SSRF e-commerce/webhooki
(safeFetchHttps: DNS fail-closed, pinowanie IP, bez redirectów),
SEC-05 rate limiting w PostgreSQL + domyślny sufit zapisów API +
nieznane IP bez wspólnego kubełka, IDEM-01 claim-first (faktury,
public API, koperty, SMS), IDEM-02 atomowy claim wysyłki mailbox,
BILL-02 watermarki zdarzeń Stripe. **Doprecyzowane 2026-12-14:**
pierwotna reguła BILL-02 blokowała też przejścia statusu sterowane
fakturami — opóźnione `invoice.payment_failed` (utworzone 8 dni przed
watermarkiem subskrypcji) było odrzucane i subskrypcja zostawała
`active` zamiast `past_due` (wykryte w e2e z fake Stripe przy
przyroście GUS 0046). Reguła rozdzielona: watermark chroni snapshoty
obiektów, a przejścia past_due/active zapadają na podstawie stanu
faktury i grafu przejść (`subscriptionStatusAfterInvoiceEvent`,
docs/BILLING.md). Testy: jednostkowe reguły przejść
(tests/billing.test.ts), integracyjny scenariusz kolejności zdarzeń
na bazie (tests/services-db.test.ts) i pełne e2e z fake Stripe —
krok past_due przechodzi, cały wariant fake PASS.
Pozostałe znaleziska obszarowe (backlog, dowody w raportach audytów):
SEC-07 limity ciała omijane chunked w webhookach/multipart (P3),
AUTH-01 sesje 30 dni bez idle timeout domyślnie, scrypt N=16384 (P3),
WH-01/02 replay webhooków Salt Edge/sklepów i współbieżne duplikaty
AutoSignly/JustSend (P3), DB-02 brakujące indeksy org/FK (23 tabele,
P3), PERF-01 N+1 CRM/assets (P3).
Frontend/testy/IP: FE-01 słownik i18n PL+EN 480 KB w każdym kliencie
(P1) — **NAPRAWIONE** (PL bez słownika w initial bundle, EN async
chunk 229 695 B tylko dla EN; przed: chunk 479 532 B), CI-01 ci.yml
lokalny, test przed install, bez e2e/a11y (P1) — **NAPRAWIONE
w kodzie** (poprawny workflow + docs/CI.md; aktywacja czeka na
uprawnienie Workflows albo ręczne wgranie przez właściciela),
TEST-01 warstwa serwisów bez unit testów, jeden monolityczny e2e (P1) —
**NAPRAWIONE dla serwisów krytycznych** (2026-12-14: tests/services-db.test.ts
19/19 na prawdziwej bazie, loader aliasu @/ w tests/helpers, mapa pokrycia
52/115 plików src/server w docs/TEST_COVERAGE.md; pozostałe serwisy nadal
e2e + testy domenowe, jawna lista w TEST_COVERAGE.md),
API-01 72 handlery bez obsługi błędów (P1) — **NAPRAWIONE** (wrapper
`withApiErrors` na wszystkich 268 handlerach, kontrakt JSON),
IP-01 rejestr licencji brak — 14 pakietów LGPL-3.0 (sharp/libvips)
nieuwzględnionych w OWNERSHIP_IP, brak LICENSE (P1) —
**NAPRAWIONE** (docs/LICENSES.md generowany z lockfile + test,
LICENSE szkic właścicielski), FE-02 fałszywe puste stany przed
fetch (P2), FE-03 parsowanie kwot zamienia „1 000,50” w 0 zł po cichu
(P2), FE-04 duplikacja fetchJson ×37 (P2), FE-05 brak app shell (P2),
A11Y-01 audyt a11y to wąski regex (P2), I18N-01 skaner ma false
negatives (P2), ARCH-01 cykle importów 7 serwisów (P2), PERF-01
lokalizacja EN regex ~700 szablonów/string (P2), DEP-01 typy
nodemailer 2 majory w tyle (P2).
