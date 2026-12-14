# SALDO — Autonomous Financial Intelligence

> Zanim problem się pojawi, SALDO już zna rozwiązanie.

SALDO to autonomiczna platforma finansowo-księgowa nowej generacji dla polskich
jednoosobowych działalności gospodarczych, spółek oraz fundacji i stowarzyszeń,
z architekturą przygotowaną do rozszerzenia na Unię Europejską.

SALDO nie jest kolejną aplikacją do wystawiania faktur ani chatbotem księgowym.
Docelowo obserwuje zdarzenia finansowe przedsiębiorstwa, rozumie jego stan
(Digital Twin), przewiduje ryzyka (SALDO FUTURE), opracowuje strategie,
wykonuje dozwolone działania w ramach mandatu i weryfikuje ich rzeczywiste
rezultaty — przy pełnej rozliczalności każdej operacji.

## Status

**Etap I — SALDO FOUNDATION (kompletny; przetestowany integracyjnie na żywej bazie PostgreSQL, 2026-12-12).**

Ten etap obejmuje fundament: model organizacji i ról, deterministyczny rdzeń
pieniężny i księgowy, rejestr audytu, schemat bazy danych, pulpit ze stanami
pustymi oraz dokumentację architektury. Działa już uwierzytelnianie
(rejestracja z weryfikacją email, logowanie z TOTP MFA i kodami
odzyskiwania, reset hasła, zaproszenia i członkowie organizacji, sesje
z limitem bezczynności; szczegóły w [docs/AUTH.md](docs/AUTH.md)) i tworzenie
organizacji JDG/spółka/NGO z walidacją NIP oraz przyjęcie dokumentów
(PDF/JPEG/PNG/WebP/XML) z Evidence ID i deduplikacją po SHA-256 — wymaga
PostgreSQL pod `DATABASE_URL`; bez bazy API uczciwie zwraca 503. Pliki trafiają do magazynu za interfejsem `DocumentStorage`: lokalnego
(`DOCUMENT_STORAGE_DIR`, domyślnie `.data/documents`, dev/staging) albo
S3-compatible (`STORAGE_BACKEND=s3` + `S3_*`, produkcja; checksum
weryfikowany przy odczycie, brak konfiguracji = jawny błąd, bez cichego
fallbacku). Kopie zapasowe bazy (pg_dump + manifest + retencja,
opcjonalne szyfrowanie) i odtwarzanie z bramkami bezpieczeństwa opisuje
[docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md). Działają też płatności
i subskrypcje PRO przez Stripe Billing (Checkout, portal klienta,
webhooki z weryfikacją podpisu, okres próbny i łaski, bramkowanie zapisu
402 z dostępem read-only i eksportem; cennik brutto: PRIVATE 99 zł,
JDG 149 zł, COMPANY 499 zł, FOUNDATION 499 zł (MASTER BUILD PROMPT
3.0), rozliczenie VAT przez Stripe Tax;
bez kluczy Stripe
jawny status nieskonfigurowania). LEGAL INTELLIGENCE (rejestr aktów ELI API Sejmu, wpływ na profile, alerty przed wejściem w życie) i IDENTITY (profil tożsamości, reprezentacja KRS, CEIDG za tokenem, pełnomocnictwa) opisuje [docs/LEGAL_IDENTITY.md](docs/LEGAL_IDENTITY.md). CONTRACT INTELLIGENCE (rejestr umów, szablony szkicowe do weryfikacji prawnika, analiza ryzyk z cytatem i paragrafem, terminy i płatności cykliczne; podpis tylko z dowodem) opisuje [docs/CONTRACTS.md](docs/CONTRACTS.md). SIGN+SMS Etapu D (koperty AutoSignly SES/SES z weryfikacją SMS/QES z webhookami HMAC i podpisanym PDF z Evidence ID, anulowanie/przypomnienie przez panel dostawcy; SMS JustSend tylko za zgodą, z limitem i postbackami; bez kluczy właściciela jawny status nieskonfigurowania, IMPLEMENTED_BUT_UNVERIFIED) opisuje [docs/SIGN_SMS.md](docs/SIGN_SMS.md). HOUSEHOLD budżet domowy PRIVATE (plan kontra wykonanie z banku i wpisów ręcznych, rachunki z duplikatami, subskrypcje z kosztem rocznym, cele/fundusz awaryjny, zobowiązania, prognoza końca miesiąca Future Engine) opisuje [docs/HOUSEHOLD.md](docs/HOUSEHOLD.md). GOVERNANCE COMPANY i FOUNDATION (organy i kadencje, wspólnicy i udziały, zgromadzenia i uchwały z kworum, terminy sprawozdań/KRS/CRBR z zadaniami, statut i rozdzielenie działalności fundacji, sprawozdanie do ministra/OPP, wolontariat; zgłoszenia do rejestrów ręczne) opisuje [docs/GOVERNANCE.md](docs/GOVERNANCE.md). CONTROLLING budżetowanie i kontroling (budżety z wersjami i rewizjami, centra kosztów, plan przychodów/kosztów/wyniku/capex z importem CSV, wykonanie z ksiąg i dokumentów, wariancja kwota i %, prognoza końca roku, alerty progów, miękka blokada wydatku z uzasadnieniem, KPI marża/EBITDA/break-even/DSO/DPO) opisuje [docs/CONTROLLING.md](docs/CONTROLLING.md). Etap E autonomia i skalowanie (proaktywna detekcja schedulerem z deduplikacją i ciszą nocną, autonomia delegowana poziom 4–5 tylko dla bezpiecznych akcji w mandacie z limitami dziennymi i miesięcznymi, kolejka OPERATORA z priorytetami i backpressure, cache TTL, paginacja kursorowa, load test z p95) opisuje [docs/AUTONOMY_SCALING.md](docs/AUTONOMY_SCALING.md). PROJECTS & TIME projekty i czas pracy (projekty z klientem i budżetem godzin/kosztów, kamienie milowe i zadania, powiązanie z centrum kosztów kontrolingu i projektem grantowym NGO bez dublowania, czas pracy timer i ręczny ze stawkami per osoba/projekt, zatwierdzanie czasu, faktura z zatwierdzonego czasu co do grosza, rentowność i marża projektu, podstawowa ewidencja czasu pracy KP z nieobecnościami HR) opisuje [docs/PROJECTS_TIME.md](docs/PROJECTS_TIME.md). Bezpieczeństwo P2 (migracja 0039): composite FK izolacji tenantów, safeFetch SSRF fail-closed z pinowaniem IP, rate limiting w PostgreSQL, idempotencja claim-first i watermarki webhooków Stripe opisuje [docs/SECURITY.md](docs/SECURITY.md). Centrum pomocy w aplikacji (/help: instrukcja krok po kroku ze zrzutami i wyszukiwarką, instalacja PWA), baner i rejestr ciasteczek zgodny z rzeczywistym użyciem w kodzie oraz rozbudowane centrum RODO (sprostowanie, historia zgód z eksportem CSV, kontakt administratora/IOD) opisuje [docs/HELP_PRIVACY_COOKIES.md](docs/HELP_PRIVACY_COOKIES.md). Panel administratora platformy premium /admin (kokpit z MRR, kolejka obsługi żądań RODO, integracje, dead-letter, koszty, komunikaty systemowe, globalny kill switch, audyt platformy) opisuje [docs/ADMIN_PANEL.md](docs/ADMIN_PANEL.md), a odrębne tożsamości wizualne profili PRIVATE/JDG/COMPANY/FOUNDATION i poziomów autonomii 0–5 (akcent, ikona i etykieta, kontrasty AA) opisuje [docs/PROFILE_THEMES.md](docs/PROFILE_THEMES.md). Audyt braków produkcyjnych z czystą produkcją (strażnik trybów testowych, walidacja startowa env, skaner demo) i innowacjami (wykrywanie oszczędności subskrypcji, „Co nowego” w pomocy, kokpit gotowości produkcyjnej admina) opisuje [docs/PRODUCTION_GAPS_AUDIT.md](docs/PRODUCTION_GAPS_AUDIT.md). Uzupełnienie braków kodowych z tego audytu (migracja 0047: rezerwacje budżetu AI, egzekwowanie kontraktów agentów, twardy limit ulgi na dziecko, ogłoszone parametry 2027, skan AV uploadów, reaper zadań, job retencji, rejestr naruszeń 72 h, month-close, raport tygodniowy, aktywacja per profil, CSP nonce) opisują [docs/OPERATIONS_MODULES.md](docs/OPERATIONS_MODULES.md) i [docs/TAX_RULES_2027.md](docs/TAX_RULES_2027.md). Klauzule odpowiedzialności AI (oznaczenia „AI · niezweryfikowane” przy wynikach, stopki dokumentów, regulamin pkt 6 — szkice dla prawnika, z uczciwymi granicami ochrony) opisuje [docs/LIABILITY_AI.md](docs/LIABILITY_AI.md), a monitoring dotacji, grantów i konkursów (prawdziwe źródła bez atrap, dopasowanie do profilu, komplety wniosków z checklistą, pakiet ZIP i złożenie ręczne bez udawanej wysyłki) opisuje [docs/GRANTS_MONITORING.md](docs/GRANTS_MONITORING.md). Integrację magazynową Base (zamówienia i faktury do SALDO bez duplikatów, stany dwukierunkowe z jawnymi konfliktami) oraz import plików CSV/XLSX z presetami Base/Subiekt/Optima, a także kolory UI per organizacja (każda spółka/fundacja ma własny kolor z rodziny profilu, kontrasty AA), opisują [docs/WAREHOUSE_BASE_IMPORT.md](docs/WAREHOUSE_BASE_IMPORT.md) i [docs/PROFILE_THEMES.md](docs/PROFILE_THEMES.md). Szczegóły i źródła:
[docs/BILLING.md](docs/BILLING.md).
Działa też warstwa RODO: eksport danych organizacji i konta (ZIP/CSV
z manifestem Evidence ID, jednorazowy link 24 h, także w read-only),
usuwanie konta i organizacji z 14-dniową karencją i legal hold dla
księgowości/podatków, zgody wersjonowane z wymuszeniem nowej wersji
dokumentów, rejestr podprocesorów i szablony dokumentów prawnych
(szkice do weryfikacji prawnika). Szczegóły:
[docs/PRIVACY_GDPR.md](docs/PRIVACY_GDPR.md), ekran `/settings/privacy`.

Działa też adapter KSeF 2.0: połączenie tokenem (weryfikowane prawdziwym
uwierzytelnieniem w KSeF, token szyfrowany AES-256-GCM), synchronizacja
faktur zakupowych do dokumentów z Evidence ID oraz wystawianie faktur
sprzedażowych FA(3) i wysyłka ich w sesji interaktywnej z pobieraniem UPO
(bez ponownej wysyłki przy niejednoznacznym wyniku). Działa też onboarding klienta: kreator `/onboarding` (profil firmy,
bezpieczeństwo, integracje z uczciwymi statusami, dane startowe, aktywacja
z planem kont, pierwszym przebiegiem agentów i briefingiem), checklista
aktywacji na pulpicie wykrywana z prawdziwego stanu systemu oraz import
historycznych faktur zakupowych/sprzedażowych CSV z mapowaniem kolumn,
podglądem, raportem błędów per wiersz, deduplikacją i Evidence ID
(faktury sprzedażowe ze statusem `imported`, nigdy jako przyjęte przez KSeF).
Saldo początkowe można zadeklarować jawnie jako niezweryfikowane w banku.
Szczegóły: [docs/ONBOARDING.md](docs/ONBOARDING.md).
Działa też zunifikowany scheduler i monitoring: rejestr zadań systemowych
(OPERATOR, briefingi, raporty, backup, purge RODO, ocena prognoz, katalog
AI) z jednym dispatcherem `POST /api/cron/dispatch`, slotami idempotentnymi
i politykami nadrabiania, workerem `npm run worker`, panelem
`/settings/system` dla administratorów platformy, raportowaniem błędów
kompatybilnym z Sentry, metrykami Prometheus za tokenem, alertami
webhook/e-mail z cooldownem oraz health checkiem komponentów.
Szczegóły i runbooki: [docs/OPERATIONS.md](docs/OPERATIONS.md).

Szczegóły i źródła:
[docs/KSEF.md](docs/KSEF.md).

Działa też bankowość w trybie odczytu: adaptery Salt Edge i Kontomatik
(Open Banking AIS, zgoda w banku przez redirect — bez przechowywania danych
logowania; wybór dostawcy per połączenie, harmonogram synchronizacji
OPERATORA, alerty zgody PSD2 180 dni, webhooki z weryfikacją podpisu),
import wyciągów MT940/CSV z Evidence ID, dedupe transakcji między źródłami,
kategoryzacja regułami uczącymi się z korekt użytkownika (jawne, usuwalne)
oraz propozycje dopasowań transakcji do faktur potwierdzane przez
użytkownika (nic nie księguje się samo). Agent BANKING (15. w kolektywie)
pilnuje zgód, synchronizacji i anomalii, a LEARNING mierzy sześć pętli
sprzężenia i proponuje reguły z progiem dowodów i shadow porównaniem —
zawsze do akceptacji człowieka. Bez skonfigurowanego dostawcy import
wyciągów działa, a połączenie z bankiem uczciwie zgłasza brak konfiguracji.
Szczegóły i źródła: [docs/BANKING.md](docs/BANKING.md),
[docs/BANKING_LEARNING.md](docs/BANKING_LEARNING.md). Działa też AI Router: jeden klient OpenAI-compatible dla OpenRouter,
Gemini, Groq, Mistral, Cerebras i Cloudflare, dynamiczny katalog modeli
z cenami, deterministyczny wybór najtańszego modelu, twarda polityka
danych (poufne finansowe nigdy do modeli darmowych ani dostawców bez
zatwierdzonej polityki), budżety i księga użycia w mikro-USD. Router nie
wykonuje obliczeń finansowych — odpowiedź modelu jest niezweryfikowaną
propozycją. Szczegóły i źródła: [docs/AI_ROUTER.md](docs/AI_ROUTER.md).
**Etap II — SALDO INTELLIGENCE (w toku).** Digital Twin agreguje
stan firmy z potwierdzonych danych (każda wartość z provenance), Company
Health Score liczy przejrzysta formuła wagowa, SALDO FUTURE prognozuje
płynność 30/90/180 dni w czterech scenariuszach z jawnymi założeniami
(należności, zobowiązania zakupowe i zaliczki, podatki/ZUS, płace,
umowy i raty, sezonowość; luka płynności z działaniami zapobiegawczymi),
RED TEAM przelicza niezależnie prognozę, podatki, płace, pakiety
płatności, sprawozdania i zeznania roczne (rejestr weryfikacji,
rozbieżność blokuje zatwierdzenie; docs/FUTURE_ENGINE.md), a agenci
regułowi CFO/FUTURE/TAX/GUARDIAN/ACCOUNTANT/NGO zgłaszają ustalenia z dowodami — analizują
i ostrzegają, nie wykonują operacji finansowych. Szczegóły:
[docs/DIGITAL_TWIN.md](docs/DIGITAL_TWIN.md). Działa też Tax Engine:
wersjonowane reguły podatkowe ze źródłami prawnymi (2025/2026), kalendarz
obowiązków VAT/PIT/CIT/ZUS z przesunięciami terminów, deterministyczne
obliczenia z rozbiciem i dowodami (VAT naliczony z ekstrakcji faktur
zakupowych FA XML) oraz ekran /taxes. Obliczenia są szacunkami do
weryfikacji księgowej, nie deklaracjami. Szczegóły i źródła researchu:
[docs/TAX_ENGINE.md](docs/TAX_ENGINE.md).

Działa też ekstrakcja dokumentów: faktury zakupowe PDF czyta lokalnie
warstwa tekstowa, skany i zdjęcia wyłącznie zatwierdzony dostawca OCR/wizji
(polityka danych poufnych finansowych), a wynik z poziomami pewności trafia
do kolejki weryfikacji — dopiero potwierdzenie człowieka zasila VAT
naliczony. Szczegóły: [docs/DOCUMENT_INTELLIGENCE.md](docs/DOCUMENT_INTELLIGENCE.md).

Działa też Autonomous Daily Briefing: codzienny raport z sekcjami zmian,
przyszłości, działań SALDO, spraw wymagających uwagi i możliwości,
generowany deterministycznie z twina, prognozy, Tax Engine i agentów,
idempotentny per dzień i strefę czasową, z dostawą w aplikacji i opcjonalnie
emailem przez SMTP. Szczegóły: [docs/DAILY_BRIEFING.md](docs/DAILY_BRIEFING.md).

Działa też pamięć doświadczeń agentów (Collective Learning): decyzje
użytkownika, korekty ekstrakcji, kalibracja prognoz i wyniki podatkowe
zapisują się jako zweryfikowane doświadczenia, które w jawnych granicach
wpływają na priorytet kolejnych rekomendacji — nigdy na reguły podatkowe,
uprawnienia ani kod. Szczegóły: [docs/COLLECTIVE_LEARNING.md](docs/COLLECTIVE_LEARNING.md).

Działa też FOUNDATION PRO (499 zł brutto/mies.) dla fundacji i stowarzyszeń:
projekty grantowe z budżetem, transzami i alokacjami kosztów o
deterministycznej kwalifikowalności, wkład własny (środki własne,
darowizny, wolontariat), Grant Firewall oddzielający gotówkę zastrzeżoną
projektowo od swobodnej w Digital Twin, prognozie i briefingu, rejestr
darowizn, raporty dla grantodawców (CSV/HTML), terminy sprawozdawcze
i agent NGO. Szczegóły: [docs/NGO.md](docs/NGO.md).

Profil FOUNDATION obejmuje też podtypy bez dopłaty: fundację rodzinną
(beneficjenci z grupami podatkowymi i proporcją mienia, spis mienia,
fundusz założycielski, świadczenia z deterministycznym CIT/PIT,
audyt co 4 lata) oraz stowarzyszenia ze składkami członkowskimi.
Szczegóły i źródła prawne: [docs/FAMILY_FOUNDATION_NGO.md](docs/FAMILY_FOUNDATION_NGO.md).

Działa też księgowość z dekretacją: plan kont (pełny dla ksiąg
rachunkowych, uproszczony dla JDG), propozycje dekretacji generowane
regułami deterministycznymi z faktur i transakcji — z uzasadnieniem,
dowodami i jawnie uczonymi regułami kontrahent → konto kosztu. Wpis do
księgi powstaje dopiero po zatwierdzeniu przez człowieka; korekta jest
wpisem odwracającym, a zamknięty okres nieedytowalny. Rejestry VAT/KPiR
z eksportem CSV, rozrachunki z wiekowaniem, zestawienie obrotów i sald
oraz agent ACCOUNTANT pilnujący kolejki dekretacji. Szczegóły:
[docs/ACCOUNTING.md](docs/ACCOUNTING.md).

Działają też raporty finansowe (Autonomous Reporting): rachunek wyników
uproszczony z zaksięgowanych wpisów (przy ich braku jawnie oznaczony
fallback z dokumentów), bilans uproszczony z pozycją wyrównującą —
wprost nie sprawozdanie finansowe — przepływy pieniężne z transakcji,
struktura kosztów z koncentracją i progiem rentowności, wiekowanie
należności/zobowiązań z DSO/DPO, porównanie z poprzednim okresem
i wykresy 12-miesięczne na ekranie /reports. Raport miesięczny generuje
się autonomicznie endpointem cron za poprzedni miesiąc (idempotentnie,
z powiadomieniem w briefingu), a zapisane raporty eksportują się do CSV
i drukowalnego HTML. Szczegóły: [docs/REPORTS.md](docs/REPORTS.md).

Działa też fundament Etapu III (SALDO COLLECTIVE): STRATEGIST symuluje
scenariusze decyzyjne (podwyżka cen z wariantem utraty klientów, redukcja
kosztów, skrócenie DSO, nadwyżka powyżej bufora bez rekomendacji
produktów finansowych, tempo wydatkowania dotacji NGO) z jawnymi
założeniami i rankingiem, RED TEAM krytykuje je z danych i pamięci
doświadczeń, GUARDIAN weryfikuje pakiet (przeliczenie liczb, Grant
Firewall, brak rekomendacji wymagających mandatu), a CEO deduplikuje
ustalenia agentów, wykrywa konflikty, ustala Top 3 priorytety (sekcja
w briefingu) i przygotowuje pakiety decyzyjne na ekranie /strategy.
Decyzja człowieka zasila pamięć doświadczeń; agenci nadal niczego nie
wykonują finansowo. Szczegóły: [docs/COLLECTIVE.md](docs/COLLECTIVE.md).

Działają też agenci SCOUT i LEGAL: SCOUT
wykrywa okazje z danych firmy (rosnący i uśpieni kontrahenci, koszty
rosnące szybciej niż przychody, sezonowość, nadwyżka ponad bufor) ze
szacunkową wartością i dowodami oraz wycenia faktury walutowe kursem
średnim NBP pobieranym wyłącznie na żądanie z oficjalnego API (cache
z datą kursu, jawne błędy, bez kursów zastępczych); rejestr źródeł
zewnętrznych uczciwie pokazuje status GUS BDL/MF/ZUS. LEGAL prowadzi
kalendarz compliance per rodzaj organizacji z podstawą prawną
(sprawozdania finansowe, CIT-8/PIT, CRBR, KRS, OPP, KSeF, RODO) i rejestr
zmian prawnych wyłącznie ze zweryfikowanymi źródłami — informacyjnie,
nie jako porada prawna. Ekran /scout-legal, szczegóły w
[docs/SCOUT_LEGAL.md](docs/SCOUT_LEGAL.md).

Kadry i płace prowadzi agent HR/PAYROLL (kolektyw 15 agentów z BANKING): pracownicy
z szyfrowanym PESEL/IBAN, umowy o pracę/zlecenia/o dzieło, listy płac
ZUS/PIT, paski, dekretacja i dane do DRA/PIT-4R/PIT-11 (bez wysyłki
deklaracji) — ekran /payroll, szczegóły w [docs/PAYROLL.md](docs/PAYROLL.md).
API publiczne v1 dla integracji zewnętrznych: klucze API ze zakresami
(obszary wrażliwe niedostępne dla kluczy), OpenAPI 3.1 pod
`/api/openapi.json`, dokumentacja `/developers`, webhooki wychodzące
podpisane HMAC — ekran /settings/api, szczegóły w
[docs/API.md](docs/API.md).
Sprawozdania finansowe mikro/mała/inna/NGO z ksiąg (bilans, RZiS
porównawczy i kalkulacyjny, informacja dodatkowa, zmiany w kapitale,
przepływy, kontrole, zamknięcie roku, XML strukturalny MF,
zatwierdzenie owner+MFA; podpis i KRS poza systemem) — ekran
/statements, szczegóły w
[docs/FINANCIAL_STATEMENTS.md](docs/FINANCIAL_STATEMENTS.md).
Deklaracje roczne CIT-8 z ksiąg (korekty NKUP, dochody zwolnione,
CIT-8/O, rejestr strat 5 lat/50%, stawka 9/19% z weryfikacją małego
podatnika) oraz PIT-36/PIT-36L/PIT-28 dla JDG (ZUS, ulgi PIT/O,
PIT/B), kontrole kompletności, XML e-Deklaracji strukturalny,
zatwierdzenie owner+MFA; podpis i wysyłka poza systemem — ekran
/taxes/annual, szczegóły w
[docs/ANNUAL_TAX_RETURNS.md](docs/ANNUAL_TAX_RETURNS.md).
Magazyn i zaliczki: produkty/SKU/GTU, magazyny, dokumenty
PZ/WZ/RW/PW/MM i korekty inwentaryzacyjne z wyceną FIFO albo średnią
ważoną, blokada stanu ujemnego, koszt własny sprzedaży propozycją
dekretacji, PZ z faktury zakupowej, WZ do faktury, zamówienia oraz
faktury zaliczkowe ZAL i rozliczeniowe ROZ w FA(3) z korektami
KOR_ZAL/KOR_ROZ i VAT okresów bez podwójnego liczenia — ekran
/inventory, szczegóły w
[docs/INVENTORY_ADVANCES.md](docs/INVENTORY_ADVANCES.md).
E-commerce: połączenia Allegro/Shopify/WooCommerce z szyfrowanymi
poświadczeniami (bez kluczy jawnie nieskonfigurowane), import zamówień
z deduplikacją, faktura B2B/B2C z WZ i COGS, prowizje i rozliczenie
wypłat, webhooki z podpisem HMAC, polling, synchronizacja stanów oraz
OSS/WSTO (próg 42 000 zł, rejestr stawek UE ze źródłami, ewidencja
i dane do VIU-DO, WSTO_EE tylko poniżej progu) — ekran /ecommerce,
szczegóły w [docs/ECOMMERCE.md](docs/ECOMMERCE.md).
CRM i kontrahenci: kartoteka z kontaktami, adresami i rachunkami,
deduplikacja i scalanie, import CSV, automatyczne karty z faktur
i zamówień, weryfikacja biała lista VAT (nowy adres MF od 10.2026)
z identyfikatorem zapytania, VIES z numerem konsultacji, GUS BIR
za kluczem (bez klucza jawnie nieskonfigurowane) i KRS, scoring
płatniczy z jawnymi składnikami, limity kredytowe warn/block przy
fakturze, notatki/zadania/przypomnienia, oś czasu i pipeline ofert —
ekran /crm, szczegóły w
[docs/CRM_COUNTERPARTIES.md](docs/CRM_COUNTERPARTIES.md).
Pobieranie danych po NIP z GUS REGON (pełny raport z PKD, formą
prawną i statusem działalności; podgląd różnic i zapis dopiero po
akceptacji; historia pobrań) działa w CRM, kreatorze profilu,
ustawieniach organizacji i formularzu faktury, a weryfikacja łączona
jednym przyciskiem agreguje REGON, białą listę VAT, VIES, KRS
i CEIDG z oceną kompletności, rozbieżnościami między rejestrami
i alertami GUARDIAN — szczegóły w
[docs/NIP_GUS_VERIFICATION.md](docs/NIP_GUS_VERIFICATION.md).
Windykacja i przypomnienia: sekwencje per organizacja/kontrahent
z eskalacją tonu i szablonami PL/EN, automatyczna wysyłka wyłącznie
mandatem PCAFE (skan OPERATOR tworzy operacje, nie e-maile), odsetki
handlowe i ustawowe ze stawek obwieszczeń z datami (brak stawki =
jawna blokada), rekompensata 40/70/100 EUR kursem NBP, noty
odsetkowe z Evidence ID, alokacja wpłat koszty/odsetki/kapitał,
obietnice z monitoringiem, spory, plany ratalne, wezwania
przedsądowe, pakiety eskalacji i ulga na złe długi VAT art. 89a —
ekran /collections, szczegóły w
[docs/COLLECTIONS.md](docs/COLLECTIONS.md).
Oferty i zamówienia sprzedaży: oferty OFE z rabatami pozycyjnymi
i całościowymi, cenniki segmentowe/promocyjne z progami ilościowymi,
strażnik marży warn/block od kosztu magazynowego, HTML do druku,
wysyłka e-mail i publiczny link akceptacji (hash tokenu, dowód
czas/IP/dane, jednorazowa odpowiedź), wersjonowanie po wysyłce,
przypomnienia o wygasaniu, konwersja do zamówienia ZAM
z rezerwacją stanu, częściowe WZ z COGS, faktura częściowa i ZAL,
backlog i analityka konwersji, ustalenia SCOUT — ekran /sales,
szczegóły w [docs/SALES_OFFERS.md](docs/SALES_OFFERS.md).
PWA i dostępność: aplikacja instalowalna z manifestem i ikonami
generowanymi, service worker przechowujący wyłącznie powłokę
i statyki (odpowiedzi finansowe nigdy nie trafiają do cache), ekran
offline, kolejka bezpiecznych notatek z synchronizacją i jawnym
konfliktem, Web Push VAPID za zgodą urządzenia (bez kluczy jawnie
nieskonfigurowane), motywy jasny/ciemny/wysoki kontrast oraz audyt
WCAG 2.2 AA z testami kontrastu palety — ekran /settings/app,
szczegóły w [docs/PWA_ACCESSIBILITY.md](docs/PWA_ACCESSIBILITY.md).
Kolektyw domykają OPERATOR i LEARNING: OPERATOR wykonuje
z kolejki wyłącznie bezpieczne operacje wewnętrzne (odświeżanie ustaleń,
propozycje dekretacji, briefing, raport miesięczny, ocena prognoz, kursy
NBP, synchronizacja KSeF read-only, przypomnienia wewnętrzne, przegląd
LEARNING, cykl CEO) z harmonogramami, retry i dead-letter oraz śladem
PCAFE-lite — płatności, wysyłkę faktur, księgowanie bez człowieka
i e-maile do kontrahentów odrzuca jako operacje mandatowe — te wykonuje
wyłącznie protokół PCAFE poniżej.
LEARNING prowadzi karty skuteczności agentów, wykrywa dryf i proponuje
strojenie priorytetów po backteście shadow; parametry (±15 pkt) aktywuje
wyłącznie decyzja człowieka, są wersjonowane i odwracalne rollbackiem.
Ekrany /operator i /learning, szczegóły w
[docs/OPERATOR_LEARNING.md](docs/OPERATOR_LEARNING.md).

Rozpoczęty Etap IV (SALDO AUTONOMOUS): właściciel udziela mandatu
z hasłem i MFA (zakres akcji, limity pojedynczy/miesięczny, listy
kontrahentów, okno godzin, pewność, ważność), kill switch wyłącza
autonomię natychmiast, a każda operacja przechodzi pełny protokół
PCAFE — plan, pakiet dowodów, symulacja wpływu, kontrola GUARDIAN,
akceptacja automatyczna tylko w mandacie albo człowieka, wykonanie
OPERATORA z jednorazowym tokenem powiązanym z hashem pakietu,
ewaluacja rezultatu w źródle; nieudana ewaluacja wstrzymuje mandat
z alertem. Autonomicznie SALDO księguje propozycje w mandacie, wysyła
faktury do KSeF w mandacie i przypomnienia o należnościach tylko
z mandatem i SMTP. Płatności bankowych SALDO nie wykonuje: przygotowuje
pakiet przelewu (IBAN szyfrowany) do akceptacji człowieka. Ekran
`/autonomy`, szczegóły w [docs/AUTONOMY_PCAFE.md](docs/AUTONOMY_PCAFE.md).

Rozpoczęty Etap V (SALDO GLOBAL): i18n EN i wielowalutowość — typowane
słowniki PL/EN z przełącznikiem języka (preferencja użytkownika > cookie
> Accept-Language > PL), przetłumaczony rdzeń UI (pulpit, auth;
częściowo billing, onboarding, ustawienia — pokrycie ekranów raportowane
w dokumentacji, nie udajemy pełnego tłumaczenia), e-maile transakcyjne
PL/EN, faktury EUR/USD z kursem NBP tabela A wg art. 31a ustawy o VAT
i przeliczeniem PLN dla VAT/księgowości, zrealizowane różnice kursowe
z propozycją dekretacji, raporty z ekspozycją walutową, twin z gotówką
per waluta, waluta bazowa i język organizacji. Szczegóły:
[docs/I18N_CURRENCIES.md](docs/I18N_CURRENCIES.md).

Działa też generowanie **JPK_V7M(3)/JPK_V7K(3)** (migracja 0011):
plik XML z potwierdzonych faktur sprzedaży i zakupu, numerami KSeF
albo oznaczeniami OFF/BFK/DI, GTU i procedurami, deklaracją
VAT-7(23)/VAT-7K(17) w pełnych złotych, walidacją kompletności
(blokady/ostrzeżenia), korektami z P_ORDZU, historią plików
z Evidence ID i wgrywaniem UPO. SALDO nie wysyła pliku do MF —
podpisanie i złożenie (Profil Zaufany / podpis kwalifikowany / dane
autoryzujące, np. Klient JPK_WEB) odbywa się poza SALDO, a status
złożenia jest zapisem użytkownika. Szczegóły i źródła MF:
[docs/JPK_V7.md](docs/JPK_V7.md).

Działają też **środki trwałe i amortyzacja** (migracja 0013): ewidencja
z numerami inwentarzowymi, przyjęciem z faktury zakupowej jednym
kliknięciem i dokumentem OT, deterministyczny plan odpisów podatkowych
(liniowa, degresywna z przejściem na liniową, indywidualna, jednorazowa
do 10 000 zł / de minimis 50 000 euro / fabrycznie nowe 100 000 zł)
i bilansowych jako osobne tory, ulepszenia, zawieszenie, sprzedaż
i likwidacja z protokołem LT i wynikiem na zbyciu, inwentaryzacja
z protokołem różnic, propozycje dekretacji (Wn 400 / Ma 070), koszt
amortyzacji w Tax Engine PIT/CIT i KPiR, środki trwałe netto w bilansie
raportu i twinie oraz ekran `/assets` PL/EN z eksportem CSV. Stawki KŚT
to zweryfikowany seed Wykazu — poza seedem ręczna stawka z uzasadnieniem.
Źródła ISAP/MF i pominięcia: [docs/FIXED_ASSETS.md](docs/FIXED_ASSETS.md).

Działają też **korekty KSeF i faktury korygujące** (migracja 0012):
korekta sprzedaży KOR z numeracją KOR, różnicami ze znakiem
(P_13/P_14/P_15), StanPrzed, łańcuchem korekt, wysyłką adapterem KSeF
i jawną ścieżką poza KSeF dla oryginałów bez numeru KSeF; korekta
zakupu rozpoznawana z XML KSeF/uploadu, powiązana z oryginałem
i potwierdzana w kolejce przed skutkiem w VAT naliczonym. Tax Engine,
rejestry VAT, JPK, dekretacja, rozrachunki i twin uwzględniają korekty
we właściwych okresach (art. 29a/86 ustawy o VAT), a wysyłka korekty
jest akcją mandatową PCAFE. Szczegóły i źródła MF:
[docs/KSEF_CORRECTIONS.md](docs/KSEF_CORRECTIONS.md).

Świadomie **nie** udajemy, że działają integracje, których jeszcze nie
ma: deklaracje roczne
pojawią się jako rzeczywiste moduły, a nie atrapy. Żadne fikcyjne dane nie są prezentowane
jako rzeczywiste; prognozy są oznaczone jako projekcje z założeniami.

## MASTER AUDIT & TRANSFORMATION (2026-12-14)

Audyt kodu i macierz integracji: `docs/MASTER_AUDIT.md`. Audyt forensic i naprawy P1: `docs/MASTER_EXCELLENCE_AUDIT.md` (F-02 polityka AI per model, API-01 wrapper błędów, FE-01 słownik EN async, CI-01 `docs/CI.md`, IP-01 `docs/LICENSES.md`). Plan etapów:
`docs/TRANSFORMATION_PLAN.md`. Fundament obywatelski (konto osoby
prywatnej, sprawy z terminami typowanymi, SALDO MAILBOX z rejestrem
wysyłki, ALERT ENGINE): `docs/CASES_MAILBOX.md`, UI `/cases` i `/mailbox`.
PIT osoby prywatnej C2: `docs/PERSONAL_PIT.md`, kreator `/personal/tax`.
ZUS obywatela C3: `docs/PERSONAL_ZUS.md`, ekran `/personal/zus`.
Szablony spraw i pism C4: `docs/CASE_TEMPLATES.md`, katalog procedur
`/cases/templates`.
Pamięć i uczenie (MASTER BUILD PROMPT 3.0, Etap A): dokumentacja
projektu `docs/knowledge/`, rejestr decyzji i propozycje uczenia
w UI `/memory`; cennik czterech profili PRIVATE/JDG/COMPANY/
FOUNDATION brutto, snapshot chroni historyczne subskrypcje.
COMMAND CENTER (Etap B): główny ekran po zalogowaniu `/command` —
rozmowa z deterministycznym rozpoznaniem intencji, kolejka
zatwierdzeń, dashboardy czterech profili, poziomy autonomii
LEVEL 0–5 z kill switchem, centrum powiadomień; dokumentacja
`docs/COMMAND_CENTER.md`.
SALDO BRAIN (Etap C): kolektyw 21 agentów z kontraktami —
MEMORY, GOVERNMENT, DOCUMENT, PAYMENT (blokada duplikatów, bez
przelewów), SUPPLIER, GRANT (nabory ręczne z regulaminem);
dokumentacja `docs/SALDO_BRAIN.md`, ekran `/agents`.
e-Doręczenia i Poczta Polska są jawnie zablokowane do czasu umów —
pismo jest przygotowane, nadanie ręczne wymaga dowodu.

## Cennik PRO (miesięcznie)

| Pakiet | Cena |
| --- | --- |
| SALDO PRIVATE | **99 zł brutto** (80,49 netto + 18,51 VAT) |
| SALDO JDG | **149 zł brutto** (121,14 netto + 27,86 VAT) |
| SALDO COMPANY (sp. z o.o.) | **499 zł brutto** (405,69 netto + 93,31 VAT) |
| SALDO FOUNDATION (fundacja) | **499 zł brutto** (405,69 netto + 93,31 VAT) |

Wszystkie profile korzystają z tego samego rdzenia inteligencji. Różnice
wynikają z rodzaju organizacji, zakresu obsługi, limitów operacyjnych
i odpowiedzialności prawnej. Ceny bazowe zmienia wyłącznie właściciel produktu.

## Zasady inżynierskie

- **Modularny monolit najpierw** — usługi wydzielamy dopiero, gdy uzasadnia to
  skala lub bezpieczeństwo.
- **Deterministyczne obliczenia finansowe** — LLM nigdy nie zastępuje silnika
  księgowego ani podatkowego; reguły są wersjonowane i testowane.
- **Dowody przed wykonaniem (PCAFE)** — każda operacja ma pakiet dowodowy,
  symulację, weryfikację Guardian i ograniczony token wykonawczy.
- **Audyt bez luk** — operacje są dopisywane do niezmiennego rejestru
  z łańcuchem hashy.
- **Pieniądze w jednostkach minimalnych** — kwoty przechowujemy jako liczby
  całkowite groszy/centów, nigdy jako liczby zmiennoprzecinkowe.
- **Bezpieczeństwo w architekturze** — izolacja danych klientów, RBAC/ABAC,
  MFA, szyfrowanie, ochrona przed prompt injection i wyciekiem danych.

## Uruchomienie lokalne

```bash
npm install
npm run dev     # pulpit deweloperski
npm run db:migrate  # migracje bazy (DATABASE_URL, docs/MIGRATIONS.md)
npm test        # testy rdzenia domenowego (Node, bez zależności)
npm run test:services  # testy integracyjne serwisów na bazie (SALDO_SERVICE_TEST_DATABASE_URL, docs/TEST_COVERAGE.md)
npm run test:integration  # scenariusz e2e na żywej bazie (docs/INTEGRATION_TEST.md)
npm run typecheck
```

## Dokumentacja

- [Architektura](docs/ARCHITECTURE.md)
- [Mapa etapów](docs/ROADMAP.md)
- [Bezpieczeństwo](docs/SECURITY.md)
- [Uwierzytelnianie i członkowie](docs/AUTH.md)
- [Audyt gotowości i plan na produkcję](docs/PRODUCTION_PLAN.md)
- [KSeF](docs/KSEF.md)
- [Korekty KSeF](docs/KSEF_CORRECTIONS.md)
- [Digital Twin, Future i agenci](docs/DIGITAL_TWIN.md)
- [Tax Engine](docs/TAX_ENGINE.md)
- [Bankowość](docs/BANKING.md)
- [Bankowość i samouczenie](docs/BANKING_LEARNING.md)
- [AI Router](docs/AI_ROUTER.md)
- [Autonomia: mandaty i PCAFE](docs/AUTONOMY_PCAFE.md)
- [i18n EN i wielowalutowość](docs/I18N_CURRENCIES.md)
- [PWA i dostępność WCAG](docs/PWA_ACCESSIBILITY.md)
- [Migracje bazy danych](docs/MIGRATIONS.md)
- [Snapshot schematu](db/schema.sql)
