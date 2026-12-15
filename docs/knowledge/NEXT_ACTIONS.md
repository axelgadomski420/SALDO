# NEXT_ACTIONS — SALDO

Wersja: 2026-12-15. Kolejność wg promptu 3.0 Część XIV.

0. Port D1 ZROBIONY w kodzie 2026-12-15 (docs/D1_PORT.md):
   adapter D1 + translator dialektu, schemat 292 tabel generowany
   z PG, runner migracji, testy adaptera 16/16 i usług D1 5/5,
   suita jednostkowa 1031/0. DO ZROBIENIA po stronie właściciela:
   Workers Paid + ważny token API Cloudflare dla wranglera;
   potem: wrangler d1 create saldo → database_id do wrangler.jsonc
   → migrate-d1 --remote → sekrety → deploy → weryfikacja na żywo
   → podmiana przycisku w reklamie saldo-reklama.

1. Etap B (produkt) ZROBIONY 2026-12-14: COMMAND CENTER głównym
   ekranem po zalogowaniu, dashboardy czterech profili z
   przełącznikiem i izolacją, poziomy autonomii LEVEL 0–5 z kill
   switchem, centrum powiadomień (docs/COMMAND_CENTER.md).
2. Etap C (inteligencja) ZROBIONY 2026-12-14: kolektyw 21 agentów
   z kontraktami, MEMORY/GOVERNMENT/DOCUMENT/PAYMENT/SUPPLIER/GRANT,
   RED TEAM niezależna weryfikacja, GUARDIAN bramki
   (docs/SALDO_BRAIN.md). Future 4 scenariusze dla obywatela jako
   dalsze rozszerzenie.
3. LEGAL INTELLIGENCE i IDENTITY ZROBIONE 2026-12-14 (migracja
   0032, docs/LEGAL_IDENTITY.md): rejestr aktów ELI + ręczne
   MF/ZUS/RCL z etapem legislacyjnym, wpływ na profile z dowodami,
   alerty 90/30/7/0, reprezentacja KRS, CEIDG za tokenem,
   pełnomocnictwa, mojeID/mObywatel ACCESS_REQUIRES_AGREEMENT.
4. CONTRACT INTELLIGENCE ZROBIONE 2026-12-14 (migracja 0033,
   docs/CONTRACTS.md): rejestr umów 13 typów, szablony szkicowe,
   ryzyka z cytatami, terminy, płatności cykliczne do prognozy,
   SignProvider jawnie nieskonfigurowany do Etapu D.
5. Etap D SIGN+SMS ZROBIONY 2026-12-14 (migracja 0034,
   docs/SIGN_SMS.md): koperty AutoSignly, webhooki HMAC, SMS
   JustSend za zgodą; IMPLEMENTED_BUT_UNVERIFIED do kluczy
   właściciela. Pozostałe integracje: bramka e-Deklaracje/JPK,
   e-Doręczenia i Poczta po umowach, KSeF na tokenie testowym,
   token CEIDG właściciela, konta AutoSignly/JustSend.
6. Etap E (autonomia i skalowanie) ZROBIONY w kodzie 2026-12-14
   (migracja 0041, docs/AUTONOMY_SCALING.md): detekcja proaktywna,
   autonomia delegowana, kolejka z priorytetami/backpressure,
   cache/paginacja/indeksy, load i restore test. Pozostaje
   właścicielskie: staging UE, CI, monitoring, backup PITR,
   pilot, disaster recovery.

Plan P0–P3: P0 bezpieczeństwo/dane/błędy finansowe (staging, CI,
KSeF test, prawnik); P1 kluczowe funkcje profili i COMMAND
CENTER; P2 kompletność operacyjna (SIGN, SMS, rejestry);
P3 optymalizacja (embeddingi, Redis, wydajność).

NIP/GUS ZROBIONE 2026-12-14 (migracja 0046,
docs/NIP_GUS_VERIFICATION.md): pobieranie po NIP z GUS REGON
w CRM, onboardingu, ustawieniach organizacji i fakturze
(podgląd różnic, zapis po akceptacji, historia pobrań) oraz
weryfikacja łączona rejestrów z alertami GUARDIAN. Środowisko
testowe GUS zweryfikowane na żywo; pozostaje właścicielskie:
bezpłatny klucz produkcyjny BIR (wniosek na regon_bir@stat.gov.pl)
i token CEIDG — po ich podaniu weryfikacja produkcyjna GUS/CEIDG
przechodzi z IMPLEMENTED_BUT_UNVERIFIED do żywego sprawdzenia.

Przegląd kompletności pomocy/RODO/cookies ZROBIONY 2026-12-14
(migracja 0044, docs/HELP_PRIVACY_COOKIES.md sekcja przeglądu):
zrzuty /help osadzone jako WebP data URI (kanał tekstowy),
6 nowych zadań pomocy (bank, kadry, raporty, projekty, budżet
domowy, NGO), wersja instrukcji i druk, WCAG banera (dialog,
fokus, Esc), rejestr żądań RODO ze statusami i terminem 30 dni,
EXPECTED_MIGRATION_VERSION naprawione na 44.

Rekomendacje po przeglądzie (bez wdrożenia, do decyzji):
- P1 ZROBIONE 2026-12-14 (migracja 0045, docs/ADMIN_PANEL.md):
  panel platform-admina /admin z kolejką obsługi żądań RODO
  (zmiana statusu, notatka rozstrzygnięcia, żądania po terminie
  wyróżnione w kokpicie), komunikatami systemowymi, globalnym
  kill switchem i audytem platformy; przy okazji tożsamości
  wizualne profili (docs/PROFILE_THEMES.md). Otwarte z tego
  wątku: alert o żądaniach po terminie działa w kokpicie
  (licznik), bez osobnego kanału powiadomień do administratora.
- P1: udokumentowana procedura naruszenia ochrony danych
  (ocena 72 h do UODO, rejestr naruszeń) jako moduł operacyjny,
  nie tylko opis — wymaga decyzji właściciela o procesie.
- P2: zrzuty ekranu dla 6 nowych zadań pomocy (bank/kadry/
  raporty/projekty/budżet/NGO) z konta demonstracyjnego,
  generowane tym samym skryptem co istniejące.
- P2: test przeglądarkowy banera cookies na stagingu (pokazuje
  się raz, fokus, Esc) — e2e pokrywa API, nie zachowanie klienta.
- P3: retencja w praktyce — zadanie schedulera czyszczące dane
  po okresach retencji poza legal hold (dziś retencja to polityka
  i legal hold, bez automatycznego czyszczenia kategorii).
- P3: wersjonowanie pomocy powiązane z wersją aplikacji
  (changelog „co nowego” w /help po wdrożeniach).

7. MASTER AUDIT & EXCELLENCE 2026-12-14 ZROBIONY
   (docs/MASTER_EXCELLENCE_AUDIT.md): naprawione F-01/CSRF/F-11A/B/
   F-06/F-07/F-17/F-16 oraz P1 F-02/API-01/FE-01/CI-01/IP-01
   (CI czeka na aktywację przez właściciela, docs/CI.md).
   F-13 zobowiązania w prognozie i F-04 RED TEAM w obliczeniach
   ZROBIONE 2026-12-14 (migracja 0036, docs/FUTURE_ENGINE.md).
   Budżet domowy PRIVATE ZROBIONY 2026-12-14 (migracja 0037,
   docs/HOUSEHOLD.md). GOVERNANCE COMPANY/FOUNDATION ZROBIONE
   2026-12-14 (migracja 0038, docs/GOVERNANCE.md): organy/kadencje,
   wspólnicy/udziały, zgromadzenia/uchwały z kworum, zadania
   KRS/CRBR, statut, rozdzielenie działalności, sprawozdanie
   ministra/OPP, wolontariat. Naprawy P2 bezpieczeństwa
   i idempotencji ZROBIONE 2026-12-14 (migracja 0039): SEC-02/DB-01
   composite FK, SEC-04 safeFetch, SEC-05 limiter w bazie, IDEM-01/02
   claim-first, BILL-02 watermarki; RLS wg planu w docs/SECURITY.md.
   Budżetowanie i kontroling ZROBIONE 2026-12-14 (migracja 0040,
   docs/CONTROLLING.md): budżety z wersjami/rewizjami, centra
   kosztów, wariancja, prognoza końca roku, miękka blokada wydatku,
   KPI, ustalenia CFO/STRATEGIST.
   Etap E autonomia i skalowanie ZROBIONY 2026-12-14 (migracja
   0041, docs/AUTONOMY_SCALING.md). Projekty i czas pracy
   ZROBIONE 2026-12-14 (migracja 0042, docs/PROJECTS_TIME.md):
   projekty z klientem/budżetem/alertami, kamienie milowe,
   zadania, czas timer/ręczny ze stawkami per osoba/projekt,
   zatwierdzanie, faktura z czasu, rentowność, ewidencja KP.
   Testy serwisów TEST-01 ZROBIONE 2026-12-14
   (tests/services-db.test.ts 19/19 na bazie, docs/TEST_COVERAGE.md;
   npm run test:services przy SALDO_SERVICE_TEST_DATABASE_URL).
   Centrum pomocy /help + RODO + ciasteczka w aplikacji ZROBIONE
   2026-12-14 (migracja 0043, docs/HELP_PRIVACY_COOKIES.md):
   instrukcja krok po kroku ze zrzutami (dane przykładowe)
   i wyszukiwarką, linki kontekstowe „Jak to zrobić?”, baner zgody
   na ciasteczka z rejestrem zgodnym z kodem (analityka/marketing
   obecnie nieużywane), historia zgód z eksportem CSV, sprostowanie
   danych, kontakt administratora/IOD z env właściciela.
   Kolejność dalej: staging.

AUDYT BRAKÓW PRODUKCYJNYCH + CZYSTA PRODUKCJA + INNOWACJE
ZROBIONE 2026-12-14 (docs/PRODUCTION_GAPS_AUDIT.md, bez migracji):
strażnik produkcji src/server/productionGuard.ts (bramki fixture,
blokada GUS test, walidacja startowa fail-fast, kokpit gotowości
w /admin), skaner demo w testach, innowacje: wykrywanie
oszczędności subskrypcji w budżecie domowym (duplikaty po nazwie
i po kwocie, koszt roczny, rekomendacja z dowodem), „Co nowego”
w /help (src/domain/changelog.ts, instrukcja 1.2). Rekomendacje
na później: checklist zamknięcia miesiąca one-click (month-close
z księgowości/podatków/spraw), tygodniowy raport wartości SALDO
dla właściciela, adaptacyjna checklista aktywacji per profil,
panel operatora naruszeń RODO po decyzji o procesie.

UZUPEŁNIENIE BRAKÓW KODOWYCH ZROBIONE 2026-12-14 (migracja 0047,
docs/OPERATIONS_MODULES.md, docs/TAX_RULES_2027.md): F-03
rezerwacje budżetu AI, F-05 runWithContract (timeout/retry
kontraktów, finding contract_timeout), F-11C twardy limit ulgi
na jedno dziecko wg art. 27f ust. 1 i 2a (scenariusz C2 był
sprzeczny z ustawą — testy poprawione), F-15 parametry 2027
z ogłoszonych źródeł (płaca minimalna Dz.U. 2026 poz. 1213,
prognozowane przeciętne M.P. 2026 poz. 1098; pełne reguły roczne
2027 nadal jawnie niedostępne do obwieszczenia GUS I 2027
i limitów EUR), SEC-06 skan AV (ClamAV/REST, kwarantanna,
polityka AV_UNSCANNED_POLICY), F-18 reaper zadań operatora,
job retencji + dry-run/execute w panelu admina (legal hold
wygrywa), rejestr naruszeń RODO 72 h (założenie procesowe:
zgłoszenie po ocenie ryzyka, właściciel poza systemem),
month-close one-click, tygodniowy raport wartości, aktywacja
per profil, CSP nonce dla script-src. XSD: decyzja NIE
z powodem (brak silnika w stacku). RLS: krok przygotowawczy
withOrganizationContext (SET LOCAL app.organization_id).
Nadal kodowe otwarte: SEC-07, F-14/F-22, FE-02…FE-05, wyjątek
F-11C dla jedynaka z niepełnosprawnością (brak danej).

FUNDACJA RODZINNA — MONITORING OGŁOSZENIA: ustawa z 5.11.2026 r.
(druk 3148, CIT 19% od 2027) podpisana 27.11.2026, na 14.12.2026
nieogłoszona w Dz.U. Po ogłoszeniu: dodać wersję reguł FR-2027
(stawka 19% od pierwszego roku podatkowego po 31.12.2026, test
2 lat zbycia mienia, najem krótkoterminowy, CFC/exit, ukryte zyski)
przez LEGAL INTELLIGENCE; historyczne wyliczenia zostają na
snapshocie FR-2026.1. Szczegóły: docs/FAMILY_FOUNDATION_NGO.md.

PFRON/SODiR etap 1 ZBUDOWANY (migracja 0050, docs/PFRON_SODIR.md):
rejestr orzeczeń szyfrowany z alertami 30/14/3, kalkulator Wn-D
art. 26a co do grosza, pakiety Wn-D + INF-D-P jako dane
przygotowawcze (złożenie ręczne w SODiR jako sprawa z dowodem),
Wn-U-G art. 25a, termin pfron-wn-d w kalendarzu, dofinansowanie
jako wpływ oczekiwany w Future (nie wolna gotówka), F-11C
domknięte flagą onlyChildDisabled. ETAP 2 (osobna decyzja):
kalkulator wpłat DEK na PFRON dla pracodawców ≥25 etatów
(art. 21 ustawy o rehabilitacji) z deklaracjami DEK-I/DEK-II
jako danymi przygotowawczymi.

BASE + IMPORT MAGAZYNOWY + KOLORY PER ORGANIZACJA ZBUDOWANE
(migracja 0051, docs/WAREHOUSE_BASE_IMPORT.md): prawdziwe połączenie
wymaga tokenu Base użytkownika; synchronizacja jest na żądanie
(Base nie ma webhooków dla tych zasobów) — opcjonalny kolejny krok:
cykliczny polling w schedulerze. Dalsze integracje magazynowe wg
researchu: Apilo i Sellasist (publiczne REST API), Subiekt nexo
i Comarch Optima drogą importu plików/mostka (brak web API).

KALKULATOR FINANSOWANIA ZBUDOWANY (migracja 0052,
docs/FINANCING_CALCULATOR.md): taryfy wymagają re-weryfikacji co
najwyżej co 180 dni (po tym czasie moduł sam przechodzi w status
„do potwierdzenia u dostawcy”) — najbliższa re-weryfikacja stawek
faktoringu/pożyczek do połowy czerwca 2027. Ewentualna umowa
partnerska PragmaGO (embedded finance: API/widżet) to decyzja
właściciela — moduł działa bez niej na przekierowaniu; po podpisaniu
ten sam ekran dostaje prawdziwe API zamiast linku.

PAKIET AUTOMATYZACJI ZBUDOWANY (migracja 0053,
docs/MAINSTREAM_AUTOMATION.md): do pełnego działania na produkcji
potrzebuje tylko konfiguracji właściciela — produkcyjny klucz GUS
BIR (bezpłatny), token CEIDG dla organizacji, SMTP do przypomnień
biura. Opcjonalny kolejny krok: kanał SMS JustSend w ściganiu
dokumentów (dziś e-mail + szkice) oraz polling re-weryfikacji
rozszerzony o własną organizację użytkownika (dziś kontrahenci).

REDESIGN PREMIUM ZBUDOWANY (2026-12-15, docs/DESIGN_SYSTEM.md):
zrzuty ekranu do samouczka NIE zostały odświeżone w tym przyroście —
utwardzona przeglądarka środowiska blokuje nawigację do aplikacji
lokalnej (Local Network Access), a screeny z poprzedniego wyglądu
przywrócono w nienaruszonym stanie z kopii user-guide/assets.
Do zrobienia przy najbliższej okazji z dostępem do przeglądarki
użytkownika: świeże screeny desktop+mobile (04, 08, 18, 19, 23)
oraz nowe dashboardy COMPANY/FOUNDATION/PRIVATE i ekran
/financing, potem regeneracja src/guide-images
(scripts/generate-guide-images.mjs) i aktywów instrukcji.

PREMIUM MASTERPIECE domknięte (migracja 0054): paleta, dzień
w SALDO, budżet wydajności i wirtualizacja są w kodzie i testach.
Pilnować przy kolejnych przyrostach: `node scripts/perf-budget.mjs`
po buildzie — przekroczenie progu First Load JS wymaga świadomej
zmiany perf-budget.json razem z docs/PREMIUM_EXPERIENCE.md.
Wirtualizacja obejmuje dokumenty, faktury i transakcje; kolejne
długie listy podłączać przez src/app/VirtualList.tsx.

LUMEN wdrożony (2026-12-15, docs/LUMEN_STYLE.md): pilnować reguł —
linia tylko z prawdziwej serii prognozy albo spoczynek z etykietą;
punkt świetlny wyłącznie dla terminów statutory; pieczęć wyłącznie
przy potwierdzonym dowodzie. Nowe wartości świetlne dodawać jako
tokeny --lumen-* z testem kontrastu w tests/lumen.test.ts.

POJAZDY I DELEGACJE (migracja 0055): tabela diet zagranicznych to
zweryfikowany podzbiór załącznika do rozporządzenia — rozszerzać
wyłącznie o stawki zweryfikowane u źródła, z podbiciem wersji
PERDIEM. Reguły podatkowe pojazdów zweryfikowane do 2026 r.;
przed 2027 r. zweryfikować projekt podwyżki diet i ewentualne
zmiany stawek kilometrówki (projekt MI: napęd/moc zamiast
pojemności) i podbić wersje reguł. Rozliczenie delegacji przyjmuje
zaliczkę w walucie delegacji — wielowalutowe zaliczki to osobny
krok, gdyby pojawiło się realne zapotrzebowanie.

ESKALACJA GŁOSOWA ALERTÓW KRYTYCZNYCH — ZBUDOWANA 2026-12-15
w przyroście LUMEN+ (migracja 0058, docs/LUMEN_PLUS.md): polityka
eskalacji per organizacja, wyzwalacze z prawdziwych rejestrów,
zdarzenia ze statusem kanału i fallback push/SMS działają; kanał
głosowy czeka na mostek CF-14 po stronie CORE
(CORE_VOICE_BRIDGE_AVAILABLE=false). Oryginalna decyzja właściciela
2026-12-15: alerty krytyczne i wymagane zatwierdzenia eskalują
do połączenia telefonicznego do użytkownika, gdy: (a) termin
ustawowy upływa za mniej niż 24 godziny i nadal brakuje wymaganej
akceptacji albo działania, (b) akceptacja PCAFE oczekuje dłużej
niż X godzin bez decyzji (X do ustalenia przy budowie), (c) wystąpi
zdarzenie bezpieczeństwa wymagające natychmiastowej reakcji.
Kanałem głosowym ma być CORE z numeracją Zadarma; dopóki mostek
głosowy CORE (CF-14, SIP/RTP) nie działa na żywo, status kanału
jest jawny — „kanał głosowy nieskonfigurowany” — a eskalacja spada
na fallback: powiadomienie push i SMS (JustSend, za zgodą), nigdy
udawane połączenie. Połączenie eskalacyjne nie wykonuje żadnej
akcji finansowej ani prawnej — wyłącznie informuje i zbiera
decyzję człowieka, jak każda akceptacja PCAFE.

MÓZG CORE — ZROBIONE 2026-12-15 (migracja 0056,
docs/CORE_BRAIN_INTEGRATION.md): integracja SALDO ↔ CORE Brain
API zbudowana i przetestowana na fixture zgodnym z kontraktem.
DOMKNIĘCIE 2026-12-15: audyt kontraktu po poprawkach CORE
(CF-17/18/19/10) bez zmian kontraktu w używanych częściach;
walidacja wersji koperty, diagnostyka żywego wdrożenia,
obserwowalność wywołań, backoff odczytów, test kontraktowy.
CORE jest WDROŻONE na żywo (core.axelgadomski.workers.dev,
healthz/readyz zweryfikowane 2026-12-15). JEDYNA otwarta akcja
właścicielska: utworzyć w CORE aplikację „saldo” i jej własny
klucz API (scope'y brain:tasks:read/write, brain:feedback:write;
klucze powstają na poziomie D1 — polecić utworzenie Muse'owi
z kontem Cloudflare), wartość wkleić jednorazowo jako
SALDO_CORE_API_KEY w env serwera SALDO (z SALDO_CORE_URL=
https://core.axelgadomski.workers.dev), po czym jedno żywe
zadanie testowe z panelu /core-brain. Klucz osobisty właściciela
nie może zostać użyty jako klucz aplikacji.

CYKL ŻYCIA FIRMY (migracja 0057) — zbudowane 2026-12-15.
Do zweryfikowania przed 2027 r.: ewentualne zmiany Prawa
przedsiębiorców (zawieszenie) i stawek/procedur CEIDG oraz KSH;
reguły LIFECYCLE-2026.1 zweryfikowane na 2026-12-15. Otwarte
rozszerzenia, gdyby pojawiło się zapotrzebowanie: CIT likwidacyjny
w Tax Engine (dziś jawny no_scope), bilans otwarcia likwidacji jako
pełne sprawozdanie z księgi (dziś pakiet danych), powiązanie
uchwały likwidacyjnej z konkretnym rekordem Governance po dodaniu
przedmiotu uchwały „rozwiązanie/likwidacja” w module Governance.

DOMKNIĘCIE CYKLU ŻYCIA — weryfikacja automatyzacji, pisma
i poradniki zbudowane 2026-12-15 (docs/COMPANY_LIFECYCLE.md,
sekcja końcowa; rejestr FILING-GUIDES-2026.1). Do okresowej
re-weryfikacji (co najmniej raz w roku i przy każdej zmianie
procedur): statusy automatyzacji i opłaty w poradnikach złożeń
oraz zrzuty ekranu portali (public/guide/lifecycle/) — wprost
z oficjalnych źródeł, z aktualizacją FILING_GUIDES_VERIFIED_ON.
Znana zmiana na horyzoncie: od 1.01.2027 VAT-Z co do zasady
zbędny przy wykreśleniu z CEIDG/KRS (art. 96 ust. 6a–6b ustawy
o VAT) — poradnik vat-z już o tym mówi; przy wejściu w życie
zweryfikować brzmienie i datę.

PROGRAM PRODUKCYJNY (migracja 0059) — zbudowane 2026-12-15
(docs/PRODUCTION_PROGRAM.md). Otwarte kroki właścicielskie, które
odblokowują pełną wartość przyrostu: (1) klucz aplikacji SALDO
w CORE jako SALDO_CORE_API_KEY + SALDO_CORE_URL na serwerze —
bez niego czat działa w trybie zapytań lokalnych (akcje
niedostępne z powodem, zgodnie z projektem); (2) SMTP produkcyjne
— linki transferu własności i zaproszeń działają dziś po ręcznym
przekazaniu linku z panelu; (3) zewnętrzny monitoring uptime —
dopiero wtedy strona /status może uczciwie pokazać historię
dostępności; (4) analityka behawioralna — decyzja o rewizji po
pilocie, nie przed (dziś: brak trackerów, metryki operacyjne
w panelu admina).

PRZEGLĄD UPRASZCZAJĄCY (migracja 0060) — zbudowane 2026-12-15
(docs/SIMPLICITY_REVIEW.md). Naturalne rozszerzenia, gdyby
właściciel chciał pogłębić zasadę: (1) podpowiedzi kont
księgowych z wcześniejszych dekretacji w kolejce weryfikacji
dokumentów zakupowych (ten sam wzorzec źródła co termin/waluta);
(2) objęcie ShowMore pozostałych ekranów roboczych (bankowość,
podatki, raporty) tym samym pomiarem; (3) synchronizacja
preferencji „Pokaż więcej” w czasie rzeczywistym między
urządzeniami (dziś: zapis na serwerze + stan lokalny na starcie).

DEPLOY CLOUDFLARE PWA (wariant Workers) — adaptacja zbudowana
2026-12-15 (docs/CLOUDFLARE_DEPLOY.md, sekcja „Wykonanie wariantu
Workers”). Bundle zmierzony: 26 269,63 KiB po minify (limit
64 MiB) — rozmiar NIE jest bramką. Otwarte akcje właścicielskie:
(1) Workers Paid (CPU 10 ms na Free + Cron Triggers 5/5 na
koncie) — panel Cloudflare, min. 5 USD/mies.; (2) darmowy
PostgreSQL Neon w UE (region Frankfurt) i wklejenie connection
stringu jednym oknem — potem agent: Hyperdrive, migracje
0001–0060, seed demo, sekrety, deploy, weryfikacja na żywo.
Sekrety Workera już wygenerowane (folder operatorski
cloudflare-workers.env); SALDO_CORE_API_KEY czeka na wklejenie
uniwersalnego klucza CORE przez właściciela.
