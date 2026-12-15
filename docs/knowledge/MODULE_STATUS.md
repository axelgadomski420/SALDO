# MODULE_STATUS — SALDO

Wersja: 2026-12-14. Źródło: `src/modules/registry.ts` (status
foundation tylko przy rzeczywistym kodzie) i `docs/MASTER_AUDIT.md` oraz `docs/MASTER_EXCELLENCE_AUDIT.md` (audyt forensic 2026-12-14, oceny modułów i backlog P0–P4).

TEST-01 (2026-12-14): warstwa serwisów ma bezpośrednie testy
integracyjne — tests/services-db.test.ts (19/19 na prawdziwej bazie,
docs/TEST_COVERAGE.md); 52/115 plików src/server z importem
bezpośrednim w testach, pozostałe jawnie e2e + testy domenowe.

Działa w kodzie i testach lokalnych (fundament): księgowość i
dekretacja, VAT/JPK_V7, KSeF FA(3)/KOR/ZAL/ROZ, Tax Engine,
CIT-8/PIT roczny, kadry i płace, środki trwałe, sprawozdania,
magazyn, e-commerce OSS, CRM, windykacja, oferty, PWA/WCAG,
banki AIS + agent BANKING, samouczenie agentów, sprawy/MAILBOX,
PIT i ZUS obywatela, szablony spraw, pamięć i propozycje uczenia
(Etap A 3.0), COMMAND CENTER z dashboardami profili i poziomami autonomii
(Etap B 3.0), SALDO BRAIN 21 agentów z kontraktami
(Etap C 3.0), LEGAL INTELLIGENCE (rejestr aktów ELI, wpływ na
profile, alerty) i IDENTITY (profil, reprezentacja KRS, CEIDG za
tokenem, pełnomocnictwa; migracja 0032), CONTRACT INTELLIGENCE
(rejestr umów, szablony szkicowe, ryzyka z cytatami, terminy;
migracja 0033), SIGN+SMS (koperty AutoSignly SES/SES_SMS/QES,
webhooki HMAC, SMS JustSend za zgodą; migracja 0034,
IMPLEMENTED_BUT_UNVERIFIED), naprawy P1 audytu (polityka AI per
model z rejestrem decyzji migracja 0035, wrapper błędów API na 268
handlerach, słownik EN async chunk, workflow CI w docs/CI.md do
aktywacji, rejestr licencji), Future Engine ze zobowiązaniami
i RED TEAM w obliczeniach (migracja 0036, docs/FUTURE_ENGINE.md),
HOUSEHOLD budżet domowy PRIVATE (plan vs wykonanie z banku i wpisów
ręcznych, rachunki z duplikatami, subskrypcje z kosztem rocznym,
cele/fundusz awaryjny, zobowiązania, prognoza końca miesiąca;
migracja 0037, docs/HOUSEHOLD.md), GOVERNANCE COMPANY/FOUNDATION
(organy/kadencje, wspólnicy/udziały, zgromadzenia/uchwały z kworum,
terminy KRS/CRBR/sprawozdań, statut, rozdzielenie działalności,
sprawozdanie ministra/OPP, wolontariat; migracja 0038,
docs/GOVERNANCE.md), naprawy P2 bezpieczeństwa i idempotencji
(composite FK, safeFetch, limiter w bazie, claim-first, watermarki
Stripe; migracja 0039), CONTROLLING budżetowanie i kontroling
(budżety z wersjami/rewizjami, centra kosztów, plan
przychodów/kosztów/wyniku/capex, import CSV, wykonanie z ksiąg
i dokumentów, wariancja, prognoza końca roku, alerty i miękka
blokada wydatku, KPI; migracja 0040, docs/CONTROLLING.md),
PROJECTS & TIME projekty i czas pracy (projekty z klientem,
budżetem godzin/kosztów i alertami, kamienie milowe, zadania,
link do centrum kontrolingu i projektu grantowego NGO, czas
timer/ręczny ze stawkami per osoba/projekt, zatwierdzanie,
faktura z czasu co do grosza, rentowność/marża, ewidencja KP
z nieobecnościami HR; migracja 0042, docs/PROJECTS_TIME.md),
HELP & PRIVACY centrum pomocy /help z instrukcją krok po kroku
i zrzutami (dane przykładowe), wyszukiwarką PL/EN i linkami
kontekstowymi, baner i rejestr ciasteczek zgodny z rzeczywistym
użyciem w kodzie (analityczne/marketingowe nieużywane), centrum
RODO ze sprostowaniem danych, historią zgód i eksportem CSV oraz
kontaktem administratora/IOD z konfiguracji operatora
(migracja 0043, docs/HELP_PRIVACY_COOKIES.md); przegląd
kompletności 2026-12-14: zrzuty osadzone WebP data URI,
18 zadań pomocy, rejestr żądań RODO ze statusami i terminem
30 dni (migracja 0044),
ADMIN PANEL platformy /admin premium (kokpit, MRR, kolejka
obsługi żądań RODO, integracje, dead-letter, koszty, komunikaty
systemowe, globalny kill switch, platform_audit_log; migracja
0045, docs/ADMIN_PANEL.md), NIP → GUS REGON i weryfikacja łączona
kontrahenta (pełne raporty BIR obu typów + PKD, pobieranie po NIP
z podglądem różnic i historią pobrań w CRM/onboardingu/
ustawieniach organizacji/fakturze, agregacja REGON + biała lista
+ VIES + KRS + CEIDG z kompletnością, rozbieżnościami między
rejestrami i alertami GUARDIAN; migracja 0046,
docs/NIP_GUS_VERIFICATION.md; środowisko testowe GUS zweryfikowane
na żywo 2026-12-14, produkcja IMPLEMENTED_BUT_UNVERIFIED bez
klucza właściciela), PODTYPY FOUNDATION: fundacja rodzinna
(beneficjenci z grupą podatkową i proporcją mienia, spis mienia,
fundusz założycielski min. 100 000 zł, świadczenia z CIT 15%
art. 24q i PIT 0/10/15% wg grup policzonym co do grosza, audyt
co 4 lata, katalog działalności art. 5 z ostrzeżeniem 25%),
fundacje zwykłe i stowarzyszenia (składki członkowskie) — podtypy
w ramach jednego profilu FOUNDATION bez zmiany ceny, OPP jako
cecha; migracja 0048, docs/FAMILY_FOUNDATION_NGO.md; stawka 19%
od 2027 świadomie niezakodowana (ustawa podpisana, nieogłoszona
w Dz.U. na dzień weryfikacji) i tożsamości wizualne profili
(akcent/ikona/etykieta per PRIVATE/JDG/COMPANY/FOUNDATION,
pasek profilu, poziomy autonomii 0–5 z kolorem i nazwą,
kontrasty AA w testach; docs/PROFILE_THEMES.md),
Etap E autonomia i skalowanie (detekcja proaktywna schedulerem
z deduplikacją/ciszą nocną, autonomia delegowana 4-5 w mandacie
z limitami dziennymi, kolejka priorytetowa/backpressure, cache,
paginacja kursorowa, load/restore test; migracja 0041,
docs/AUTONOMY_SCALING.md), billing Stripe, RODO
eksport/usuwanie, API publiczne i webhooki, autonomia mandatowa PCAFE.

Planowane/niepełne: API ARCHITECT,
weryfikacja SIGN/SMS na kontach właściciela (klucze AutoSignly
i JustSend), IDENTITY usługi państwowe (mojeID/mObywatel/e-dowód
po umowie), POST OFFICE i e-Doręczenia (umowy), GRANT INTELLIGENCE
(wyszukiwanie konkursów), płatności PIS,
wyszukiwanie semantyczne pamięci (embeddingi).

Uzupełnienie braków kodowych (migracja 0047, 2026-12-14):
moduły operacyjne z docs/OPERATIONS_MODULES.md — rezerwacje
budżetu AI, egzekwowanie kontraktów agentów, reaper zadań,
skan AV uploadów, retencja z jobem i panelem admina, rejestr
naruszeń RODO 72 h, month-close, raport tygodniowy, aktywacja
per profil; parametry podatkowe 2027 częściowo (ogłoszone),
F-11C twardy limit ulgi na dziecko.

Klauzule AI i monitoring grantów (migracja 0049, 2026-12-14):
oznaczenia AI (AiBadge przy wynikach, stopka globalna, stopki
dokumentów z appendDocumentFooter, klauzule regulaminu pkt 6 —
szkice dla prawnika; docs/LIABILITY_AI.md z granicami ochrony
i rekomendacją OC/prawnika) oraz GRANTS MONITORING: rejestr źródeł
(portale bez udawanych feedów; RSS operatora SALDO_GRANT_FEEDS),
kandydatury z feedów promowane przez człowieka z terminem
z regulaminu, deterministyczne dopasowanie z alertami,
komplety wniosków z blokującą checklistą, pakiet ZIP z manifestem,
złożenie wyłącznie ręczne z potwierdzeniem (docs/GRANTS_MONITORING.md).
GRANT INTELLIGENCE z listy braków: wyszukiwanie konkursów wdrożone
w zakresie uczciwych kanałów — bez scrapingu portali.

PFRON / SODiR etap 1 (migracja 0050, 2026-12-14): rejestr
orzeczeń o niepełnosprawności przy pracowniku (stopień, schorzenie
specjalne, symbol przyczyny i numer orzeczenia wyłącznie jako
szyfrogram kluczem HR, odczyty audytowane, dostęp hr:read/
payroll:run, alerty ważności 30/14/3 w detekcji proaktywnej),
deterministyczny kalkulator dofinansowań Wn-D z art. 26a ustawy
o rehabilitacji (stawki 2760/1550/575 zł + zwiększenia
1380/1035/690 zł zweryfikowane w tekście jednolitym Dz.U. 2026
poz. 884, proporcja etatu i okresu, limit 75% kosztów płacy dla
działalności gospodarczej / 90% pozostałych, blokady ust. 1a
i 1a1, warunek wypłaty na rachunek), pakiety Wn-D + INF-D-P jako
dane przygotowawcze (korekty jako nowe wersje; złożenie ręczne
w SODiR rejestrowane jako sprawa z dowodem — brak zweryfikowanego
API, bez udawanej wysyłki), refundacja Wn-U-G z art. 25a
(100/60/30%), termin pfron-wn-d 25. dnia miesiąca w kalendarzu
obowiązków (ustawowy), dofinansowanie jako wpływ oczekiwany
w Digital Twin/Future (nie wolna gotówka do potwierdzenia
wypłaty), domknięcie F-11C flagą onlyChildDisabled (art. 27f
ust. 2e PIT). Etap 2 (kalkulator wpłat DEK) niezrobiony —
osobna decyzja. Docs: docs/PFRON_SODIR.md.

Magazyn Base + import plików (migracja 0051, 2026-12-14): adapter
Base API (connector.php, X-BLToken, getOrders/getInvoices/
getInventoryProductsStock/updateInventoryProductsStock, throttle
<=90/min przy limicie 100/min), token wyłącznie jako szyfrogram,
status not_configured bez tokenu; zamówienia/faktury Base -> faktury
SALDO z idempotentną deduplikacją (base_external_records); stany
dwukierunkowe ze źródłem prawdy per połączenie (saldo/base/manual),
konflikty manualne rozstrzygane jawnie w UI; import CSV/XLSX
(presety Base/Subiekt/Optima/generic) z podglądem, raportem błędów
per wiersz i zapisem dopiero po zatwierdzeniu. Ekran
/warehouse-sync, moduł w nawigacji. Docs: docs/WAREHOUSE_BASE_IMPORT.md.

Kolory UI per organizacja (migracja 0051): organizations.color_variant
— po 3 warianty AA w rodzinie profilu (COMPANY: miedź/platyna/
grafit-błękit + bazowe złoto), rotacyjne przypisanie przy tworzeniu,
zmiana w ustawieniach organizacji, pasek profilu z nazwą koloru,
kropki kolorów na liście organizacji w /command, atrybut
data-org-variant w CSS. Docs: docs/PROFILE_THEMES.md; testy
tests/org-colors.test.ts. Samouczek /help 1.3 i instrukcja
użytkownika 1.3 (HTML+PDF) zaktualizowane o kolory i magazyn Base.

Kalkulator finansowania (migracja 0052, 2026-12-15): faktoring
(mBank, ING, NFG, SMEO, PragmaGO), pożyczka (PragmaCash/Brutto,
SMEO) i katalog ubezpieczeń na ekranie /financing. Obliczenia
deterministyczne w groszach z opublikowanych taryf — każda taryfa
ze źródłem i datą weryfikacji (2026-12-14); taryfa starsza niż
180 dni = status „do potwierdzenia u dostawcy” bez liczenia;
stawki „od …” jako estimate_minimum z etykietą, SMEO pożyczka jako
individual bez kwoty. Warunki brzegowe jawne: oferta odrzucona
pokazuje powody. Bez umowy partnerskiej i bez API dostawców —
przekierowanie zwykłym linkiem zewnętrznym, kliknięcie w audycie
(financing_redirect_clicks, bez kwot). Ubezpieczenia wyłącznie
porównanie zakresów z notą KNF (SALDO nie sprzedaje polis).
Sugestia faktoringu przy należnościach przeterminowanych 14+ dni;
koszt faktycznego finansowania jako propozycja dekretacji
Wn 751/Ma 130 (source_type financing-cost). Docs:
docs/FINANCING_CALCULATOR.md.

Pakiet automatyzacji mainstream (migracja 0053, 2026-12-15):
ekran /automation i API /api/automation. Przejęcie firmy po NIP/KRS
jako propozycja z diffem (KRS + GUS + biała lista; akceptacja tworzy
organizację, snapshot reprezentacji w IDENTITY i sprawę braków);
kreator sald otwarcia jako bilans otwarcia z walidacją Wn=Ma co do
grosza i wpisem dziennika (Evidence ID przy dokumencie); kreator
spółki „S24-ready" (projekt umowy z notą przygotowawczą, checklista
sprawy, status filed_manually wyłącznie z dowodem ręcznego złożenia
— S24 nie ma API składania); monitoring zmian KRS kontrahentów
(snapshot + diff + alert GUARDIAN, tylko z prawdziwego odpisu);
miesięczna re-weryfikacja białej listy/CEIDG/VIES z alertem przy
zmianie statusu lub wykreśleniu; ściganie dokumentów klientów biura
(braki z prawdziwych liczników, przypomnienia SMTP albo szkice,
eskalacja); paczki zamknięcia miesiąca zatwierdzane przez człowieka
(closePeriod); obiegi HR onboarding/offboarding jako sprawy
z terminami typowanymi (ZUS ręcznie przez PUE); wstępny roczny PIT
z zebranych PIT-11 w module C2 z wyszczególnionymi brakami. Cztery
nowe joby schedulera. Docs: docs/MAINSTREAM_AUTOMATION.md.

Redesign premium interfejsu (2026-12-15, bez migracji): nowy
design system na warstwie tokenów w globals.css (typografia,
odstępy, promienie, powierzchnie, cienie jako informacja, ruch) —
docs/DESIGN_SYSTEM.md. Centrum dowodzenia przebudowane: dashboard
z atrybutem data-dash i własnym charakterem per profil (PRIVATE
ciepły, JDG zadaniowy, COMPANY gęste dane, FOUNDATION spokojny),
prognoza jako hero-metric z dużą kwotą, wszystkie kolejki jako
list-rows z chipami stanów. /financing: page-stack, karty ofert
z kosztem jako liczbą główną; /warehouse-sync: listy wierszowe.
Pozostałe ekrany dziedziczą system przez komponenty wspólne.
Harness: 843 testy (812 zaliczonych, 0 fail), services-db 31/31,
e2e 394 kroki PASS, a11y 67 stron 0 naruszeń, First Load JS bez
zmian (shared 103 kB). Instrukcja 1.5 (HELP_GUIDE_VERSION,
changelog, HTML+PDF użytkownika).

PREMIUM MASTERPIECE (migracja 0054, docs/PREMIUM_EXPERIENCE.md):
Command Palette Ctrl/Cmd+K z prawdziwym API /api/search (org-scoped,
command:read), „Dzień w SALDO” w Centrum dowodzenia (deterministyczne
reguły: termin ustawowy > akceptacja > ryzyko płynności > należności,
zero LLM), skeletony, optymistyczne odświeżanie tylko zadań
i dokumentów (finanse zawsze z serwera), wirtualizacja list >200
(dokumenty, faktury, transakcje), budżet First Load JS egzekwowany
skryptem scripts/perf-budget.mjs (progi w perf-budget.json; pomiary
bez wzrostu: / 116,3, /command 111,4, /invoices 122,4 kB), offline
kolejka + rodzaj task i jawny zakaz operacji finansowych offline,
guide-images 1:1 z odświeżenia screenów, instrukcja 1.7.
Harness: 885 testów (846 zaliczonych, 0 fail), services-db 39/39,
e2e 443 kroki PASS, a11y 68 stron 0 naruszeń.

LUMEN — autorski styl wizualny SALDO (2026-12-15, bez migracji,
docs/LUMEN_STYLE.md): żywa linia płynności na dashboardach profili
i /future — prawdziwa seria bazowa prognozy cashflow rysowana
światłem w barwie profilu/organizacji (src/app/LumenLine.tsx,
geometria src/domain/lumen.ts); brak danych = linia w stanie
spoczynku z etykietą „brak danych”, nigdy wymyślony wykres; ciepły
punkt świetlny najbliższego terminu ustawowego na linii + etykieta;
sygnatura na logowaniu i pustym Centrum dowodzenia. Tokeny --lumen-*
per motyw (ciemny: glow; jasny: ciężar i kolor; kontrast: linia 4 px,
zero glow), świetlna typografia kwot hero, poświata kolejki
akceptacji PCAFE, papier i szkło list dokumentów/faktur oraz
świetlna pieczęć dowodu przy potwierdzonych statusach (ekstrakcja
confirmed, UPO). Kontrakt: tests/lumen.test.ts (geometria, kontrast
AA --lumen-warm, brak glow poza ciemnym). Instrukcja 1.8.

Pojazdy, paliwo, kilometrówka i delegacje (migracja 0055,
2026-12-15): ekrany /vehicles i /trips, API /api/vehicles
i /api/trips, uprawnienia vehicles:read/manage. Deterministyczny
silnik reguł src/domain/vehicles.ts z wersjami VEHICLES-TAX-2026.1
(VAT 50%/100% z blokadą przy braku VAT-26 lub ewidencji przebiegu,
koszt 75%/20%/100%, podstawy: art. 86a VAT, art. 23 ust. 1 pkt 46
PIT), MILEAGE-2023.1 (stawki rozporządzenia MI 0,89/1,15/0,69/0,42 zł)
i PERDIEM-2023.1 (dieta krajowa 45 zł, ryczałt noclegowy 67,50 zł,
limit hotelu 900 zł, tabela zagraniczna krajów zweryfikowanych).
Faktury kosztowe z KSeF/OCR przypisywane do pojazdu wyłącznie jako
propozycje (numer rejestracyjny w treści dokumentu) zatwierdzane
przez człowieka; koszt jako propozycja dekretacji Wn 401/222/761,
Ma 240 (source_type vehicle-cost). Import CSV kart paliwowych
z deduplikacją, anomalie spalania >20% normy jako alert liczbowy.
Delegacje jako sprawy z terminem rozliczenia typowanym jako
wewnętrzny; kraj spoza tabeli diet = jawna odmowa rozliczenia.
Docs: docs/VEHICLES_TRIPS.md. Instrukcja 1.9.

Mózg CORE (migracja 0056, 2026-12-15): integracja SALDO ↔ CORE
Brain API jako warstwa aplikacji. Ekran /core-brain, API
/api/core-brain, uprawnienia core:read/manage. Konfiguracja tylko
env SALDO_CORE_URL/SALDO_CORE_API_KEY; brak = jawny
core_not_configured i pełna samodzielność SALDO. Sprawa wysyłana
jako zadanie piramidy CORE (szablony company-research/market-scan
z seeda CORE) wyłącznie z kontekstem po scrubberze PESEL/NIP/
e-mail/telefon; wynik wraca wyłącznie jako propozycja do kolejki
akceptacji Centrum dowodzenia (źródło core) — mózg niczego nie
wykonuje; decyzja człowieka wraca do CORE jako feedback
rozliczający prognozę FORECAST. /future pokazuje trafność
prognoz mózgu (Brier) jako liczbę z CORE. Panel: status, zdrowie
/healthz, mapowanie organizacji (potwierdzane z provenance),
licznik zadań, kill switch; job core-brain-sync co 15 min; audyt
każdego wywołania bez treści wrażliwych (core_brain_calls).
Docs: docs/CORE_BRAIN_INTEGRATION.md. Instrukcja 1.10.

Domknięcie Mózgu CORE (2026-12-15, bez nowej migracji): audyt
kontraktu pole po polu wobec bieżącego kodu CORE po CF-17/CF-18/
CF-19/CF-10 — kontrakt radar-brain/1 w częściach używanych przez
SALDO bez zmian (lista punktów w docs/CORE_BRAIN_INTEGRATION.md).
Klient waliduje wersję koperty (obca wersja = jawny contract_
mismatch w panelu, nigdy ciche puste dane); pola kontraktu
wersjonowane w CORE_BRAIN_CONTRACT_FIELDS z dwukierunkowym testem
kontraktu na fixture zaktualizowanym do bieżącego kształtu CORE.
Panel: diagnostyka żywego wdrożenia (healthz + readyz + sonda
klucza; stany m.in. core_alive_key_missing vs core_unreachable)
i obserwowalność wywołań (30 dni: wolumen, błędy, p50/p95 z
core_brain_calls). Odczyty ponawiają się z backoffem (do 4 prób,
408/429/502/503/504) bez duplikowania zadań. CORE JEST wdrożone
na żywo (core.axelgadomski.workers.dev; healthz ok, readyz ready
— zweryfikowane odczytami 2026-12-15); do żywego połączenia
brakuje wyłącznie własnego klucza aplikacji SALDO w CORE (akcja
właścicielska w docs/CORE_BRAIN_INTEGRATION.md). Instrukcja 1.14.

Cykl życia firmy (migracja 0057, 2026-12-15): sprawy cyklu życia —
zawieszenie i wznowienie JDG (CEIDG), zamknięcie JDG, likwidacja
spółki z o.o., rozwiązanie fundacji i fundacji rodzinnej. Ekran
/lifecycle, API /api/lifecycle, uprawnienia lifecycle:read/manage,
silnik reguł src/domain/lifecycle.ts (LIFECYCLE-2026.1). Etapy mają
bramki dokumentów/złożeń (canCompleteStage); dokumenty generowane
z danych (remanent z sald magazynu co do grosza, wykaz składników
art. 24 ust. 3a PIT, VAT remanentu art. 14 ustawy o VAT, treść
ogłoszenia MSiG, dane ZUS ZWUA/ZWPA). Złożenia do CEIDG/KRS/ZUS
składa człowiek — status submitted_confirmed wyłącznie z dowodem
(data + sygnatura/UPO). Terminy typowane w case_deadlines sprawy
(KRS 7 dni ustawowy; wierzyciele 3 mies. i podział ≥6 mies. od
ogłoszenia MSiG — art. 279 i 286 § 1 KSH; wznowienie JDG =
urzędowy). Ukończenie zamknięcia/likwidacji/rozwiązania ustawia
organizations.lifecycle_state='closed' + retencję (≥5 lat);
strażnik API zamraża zapisy (odczyt/eksport/billing otwarte).
CIT likwidacyjny: jawny brak zakresu Tax Engine (no_scope).
Docs: docs/COMPANY_LIFECYCLE.md. Instrukcja 1.11.

Domknięcie cyklu życia — weryfikacja automatyzacji, pisma
i poradniki (2026-12-15, bez nowej migracji): rejestr
src/domain/lifecycle-guides.ts (FILING-GUIDES-2026.1, weryfikacja
2026-12-15 w oficjalnych źródłach) — dla wszystkich 8 rodzajów
złożeń status automatyzacji jest jawny i żaden nie jest
automatyczny (brak API składania CEIDG/KRS/ZUS/MF dla programów
księgowych; API KRS = tylko odpisy): 5× półautomatyczna z pismem
(CEIDG zawieszenie/wznowienie/zamknięcie, MSiG, ZUS ZWPA/ZWUA,
VAT-Z), 2× ręczna z poradnikiem (otwarcie likwidacji i wykreślenie
KRS przez PRS/S24). Akcja generate-letter generuje pismo z danych
organizacji i sprawy (blokada 422 z listą braków zamiast
dopisywania; pola spoza SALDO oznaczone do uzupełnienia).
Szczegóły sprawy zwracają poradniki (kroki PL/EN, portal, opłata,
źródło) z prawdziwymi zrzutami publicznych stron urzędowych
(public/guide/lifecycle/, 7 plików; ekrany po zalogowaniu opisane
tekstowo). Dowód złożenia przyjmuje plik z archiwum organizacji
(lifecycle_filings.evidence_document_id z 0057; walidacja własności
dokumentu w serwisie). Instrukcja 1.18.

LUMEN+ (migracja 0058, 2026-12-15): styl podkręcony (przepływ
światła wzdłuż linii płynności tylko w dark i bez reduced-motion,
przejścia View Transitions z graceful degradation, oddychające
skeletony, tryb skupienia kolejki akceptacji — przestawia, nigdy
nie filtruje), centrum powiadomień z kategoriami przebijającymi
ciszę i opt-in digestem dziennym (idempotentny per dzień, budowany
tylko z istniejących powiadomień), ekran /team „Zespół SALDO”
(21 agentów na prawdziwych danych tygodnia, zerowy stan jawny,
tryb pokazu z maskowaniem kwot i linkiem tylko do odczytu —
token SHA-256, 7 dni, odwoływalny), paczka miesiąca ZIP
z manifestem SHA-256 i audytem, szablony szybkich odpowiedzi
w ściganiu dokumentów (PL/EN, pola sprawy), polityka eskalacji
alertów krytycznych z jawnym statusem kanału głosowego
(CORE_VOICE_BRIDGE_AVAILABLE=false do czasu mostka CF-14;
fallback push/SMS). Docs: docs/LUMEN_PLUS.md. Instrukcja 1.12.

LUMEN ULTIMATE PRO (bez migracji, 2026-12-15): wspólny standard
wykonania SALDO × CORE przeniesiony na główne powierzchnie SALDO
(tokeny --ultimate-*: szkło, krawędź światła, powierzchnie raised,
waga liczb i język ruchu; dashboardy profili, kolejka i tryb
skupienia, faktury, /future, /team, /lifecycle, /vehicles, /trips,
/core-brain, ustawienia). Linia płynności zachowuje znak SALDO:
punkt przepływu ląduje wyłącznie na prawdziwych punktach serii
cashflow, a najwcześniejsze nadchodzące zdarzenie prognozy ma
własny punkt i etykietę z datą, nazwą i kwotą; termin ustawowy
pozostaje osobnym ciepłym punktem. Pieczęć dowodu ma wspólny
standard Ultimate. Wysoki kontrast usuwa szkło i poświatę,
reduced-motion zatrzymuje wejścia, puls i timer przepływu.
Docs: docs/LUMEN_STYLE.md. Instrukcja 1.13.

LUMEN X — Adaptive Context Color Identity (migracja 0062,
2026-12-15): centralny rejestr tożsamości src/domain/identity.ts
(7 tożsamości: 4 profile SALDO w nowych paletach — PRIVATE szafir/
lód, JDG elektryczny turkus, COMPANY fiolet/ultrafiolet, FOUNDATION
szmaragd/nefryt — kontekst CORE w indygo oraz rezerwowe RADAR
i MUSE), profileThemes i bloki CSS jako projekcje rejestru
(test zgodności trzech warstw), kolory semantyczne stałe
i zarezerwowane (dodane tokeny --info/--pending), akcenty modułów
jako podrzędne kropki w nawigacji /home, pasek profilu jako
wskaźnik kontekstu z data-identity + jednorazowe potwierdzenie
przełączenia kontekstu (ContextNotice), chip tożsamości CORE
w /core-brain, płynne przejście akcentów (@property, 450 ms,
reduced-motion = statyka), remap identyfikatorów wariantów
organizacji (PG 0062 + D1 0002). Docs: docs/LUMEN_STYLE.md,
docs/PROFILE_THEMES.md. Instrukcja 1.19.

PROGRAM PRODUKCYJNY (migracja 0059, 2026-12-15): etap kodowy
zamknięcia braków z audytu 30x + minimalistyczne sterowanie przez
czat/CORE. Landing publiczny `/` (LUMEN, ceny z PLANS, zero fikcji
marketingowej; członek organizacji → redirect `/home`), własna 404
i `error.tsx`, publiczna strona statusu `/status` z checkReadiness
(bez wymyślonych uptime'ów), rejestr sporów Stripe w panelu admina
(procedura 6 kroków, termin dowodowy official z due_by; dowody
składa się w Stripe), transfer własności organizacji z akceptacją
obu stron (atomowa zamiana ról, jeden owner, audyt, token SHA-256,
TTL 7 dni; UI w Ustawienia → Członkowie + `/accept-transfer`),
analityka produktu: jawna decyzja bez trackerów (docs/
PRODUCTION_PROGRAM.md). Ekran Spokój `/home`: linia LUMEN,
dokładnie jedna rzecz główna z briefu dnia, okno rozmowy (migracja
0059: chat_conversations/chat_messages) — klasyfikacja
deterministyczna, zapytania odpowiadają liczbami z SALDO (agregat
zaległości identyczny z Centrum), polecenia akcji jako zadania
mózgu CORE → propozycje PCAFE, tryb lokalny z jawnym powodem bez
konfiguracji CORE, historia per użytkownik/organizacja, status
zadania i propozycji przy wiadomości, przyciski-pytania, wysyłka
tylko jawnym submittem. Cała aplikacja pod wejściem „Więcej”.
Docs: docs/PRODUCTION_PROGRAM.md. Instrukcja 1.15.

PRZEGLĄD UPRASZCZAJĄCY UI (migracja 0060, 2026-12-15): zasada
właściciela „mało na widoku, dużo w aplikacji” wdrożona na
głównych powierzchniach roboczych. Komponent ShowMore (treść
nierenderowana w DOM, dopóki zwinięta) ze stanem zapamiętanym
per użytkownik/organizacja (tabela user_view_preferences, API
/api/preferences, katalog 22 kluczy w src/domain/simplicity.ts):
faktury, dokumenty, Centrum dowodzenia, CRM, magazyn, kadry
i płace. Pomiar (scripts/simplicity-audit.mjs): widok domyślny
232 → 83 elementy interaktywne (−64%), nic nie usunięto (149
przeniesionych pod „Pokaż więcej”). Autofill formularza faktury:
GET /api/invoices/defaults — termin z karty CRM (payment_terms_days)
albo mediana z historii faktur nabywcy, waluta dominująca
z historii, adres sprzedawcy z danych organizacji; każda sugestia
z widocznym źródłem, bez nadpisywania pól dotkniętych przez
użytkownika (src/domain/simplicity.ts: suggestInvoiceDefaults).
Akceptacje i bezpieczeństwo nigdy ukryte (kolejka zatwierdzeń,
kill switch, potwierdzenia korekt, zatwierdzanie listy płac) —
kontrakty w tests/simplicity.test.ts. Wstępy ekranów przepisane
na prosty język PL/EN. Wspólny standard z CORE zapisany
w docs/LUMEN_STYLE.md („Zasada prostoty SALDO × CORE”).
Docs: docs/SIMPLICITY_REVIEW.md. Instrukcja 1.16.

UDOSKONALONY SAMOUK (migracja 0061, 2026-12-15): przewodnik krok
po kroku na /help (src/domain/tutorial.ts, src/server/tutorial/,
src/app/help/TutorialPanel.tsx) — 7 kroków od pierwszego logowania
do pierwszej wartości, każdy z jednym zdaniem i jedną akcją.
Postęp wykrywany z prawdziwych danych organizacji (NIP, bank/
transakcje, faktura, decyzja PCAFE, terminy/powiadomienia, eksport
paczki w audycie); tabela tutorial_progress trzyma tylko
pominięcia i odłożenie per (organizacja, użytkownik). Sekcja
„Jesteś w ekosystemie” z przekazem CORE jako podstawy (SALDO,
Halo jak klocki; zdanie o mostku głosowym Halo uczciwe).
Licznik świetlny postępu na /help. API: GET/PUT /api/tutorial.
Docs: docs/TUTORIAL.md. Instrukcja 1.17.

DEPLOY CLOUDFLARE (wariant Workers, OpenNext): adaptacja
w repo od 2026-12-15 — open-next.config.ts, wrangler.jsonc,
db.ts i productionGuard świadome bindingu Hyperdrive, buckety
R2 (saldo-cache/documents/backups) utworzone, sekrety
wygenerowane. Bundle 26,3 MB nieskompresowany (limit 64 MiB).
NIE wdrożone na żywo: czekają dwie akcje właścicielskie —
Workers Paid (CPU) i baza Neon UE (connection string).
Szczegóły i sekwencja dokończenia: docs/CLOUDFLARE_DEPLOY.md.

KSeF 2.0 — WERYFIKACJA NA ŻYWO, środowisko TEST (2026-12-15):
własny cykl SALDO (klient + usługi wysyłki/statusu/synchronizacji)
przeciwko api-test.ksef.mf.gov.pl w kontekście testowym
NIP 1182236802: uwierzytelnienie tokenem (InvoiceWrite +
InvoiceRead) OK; wysyłka FA(3) sesją interaktywną przyjęta
(status 200) — faktura FV/2026/2, numer KSeF
1182236802-20261215-67588A000000-FE (wcześniej FV/2026/1 →
1182236802-20261215-671887C00000-0A); UPO pobrane i zapisane
jako dokument SALDO; odczyt XML po numerze KSeF i zapytanie
metadanych zakupowych OK (kontekst bez faktur zakupowych,
found = 0); duplikat numeru własnego → KSeF 440 →
needs_reconciliation bez ponownej wysyłki. Wyłącznie TEST,
bez wartości prawnej; PROD wymaga kontekstu podatnika per
organizacja. Pełna relacja: docs/KSEF.md.
