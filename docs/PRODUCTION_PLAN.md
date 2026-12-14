# SALDO — audyt gotowości produkcyjnej i plan na produkcję

Data audytu: 2026-12-12. Podstawa: kod i dokumentacja repozytorium na
commicie `22a5b3d` (235 plików na GitHubie), nie deklaracje. Cennik PRO
aktualny cennik: osoba prywatna 149 zł brutto, spółka z o.o. 499 zł brutto, JDG 159 zł netto, NGO 499 zł netto miesięcznie (decyzja 2026-12-14; dokument historyczny planu produkcyjnego).

Wniosek w jednym zdaniu: **SALDO ma kompletny, przetestowany fundament
produktowy (Etapy I–III), ale nie ma jeszcze warstwy operacyjnej
produkcji** — wdrożenia, migracji, kopii zapasowych, obserwowalności,
płatności i dokumentów prawnych. Pierwszy płacący klient jest realny po
zamknięciu listy P0 (szacunkowo 3–5 tygodni pracy jednej osoby), nie
wcześniej.

## 1. Stan Etapów I–III w liczbach

| Miara | Wartość (2026-12-12) |
| --- | --- |
| Pliki w repozytorium (GitHub) | 235 |
| Kod źródłowy `src/` | ok. 44 000 linii TypeScript/TSX |
| Tabele PostgreSQL | 52 (+ 4 widoki, ok. 60 indeksów) |
| Endpointy API (`route.ts`) | 94 |
| Testy jednostkowe | 199/199 |
| Scenariusz e2e na żywej PostgreSQL 19 | 111/111 kroków |
| Agenci kolektywu | 13 (CEO, CFO, ACCOUNTANT, TAX, SCOUT, LEGAL, FUTURE, STRATEGIST, RED TEAM, GUARDIAN, OPERATOR, LEARNING, NGO) |
| Zależności produkcyjne | 6 (next, react, react-dom, pg, nodemailer, unpdf) |

### Co działa i jest przetestowane

- **Etap I FOUNDATION (kompletny):** rejestracja/logowanie (scrypt,
  sesje 30 dni, w bazie tylko hash tokenu, cookie httpOnly + SameSite=Lax
  + Secure w produkcji), weryfikacja TOTP MFA przy logowaniu,
  organizacje JDG/spółka/NGO z walidacją NIP i reżimami podatkowymi,
  RBAC przez `can()`, izolacja tenantów (404 zamiast wycieku istnienia),
  audyt append-only z łańcuchem hashy.
- **Dokumenty:** przyjęcie PDF/JPEG/PNG/WebP/XML (typ po magic bytes,
  limit 25 MB), Evidence ID, deduplikacja SHA-256, magazyn lokalny za
  interfejsem `DocumentStorage`, OCR warstwy tekstowej lokalnie (unpdf),
  ekstrakcja faktur zakupowych z confidence i kolejką weryfikacji człowieka.
- **KSeF 2.0 (kod kompletny, bez testu z prawdziwym tokenem):** odczyt
  faktur zakupowych i wysyłka sprzedażowych FA(3) z UPO, token szyfrowany
  AES-256-GCM, brak automatycznej ponownej wysyłki przy niejednoznacznym
  wyniku.
- **Bankowość read-only (kod, bez konta Salt Edge):** adapter Salt Edge
  AIS v6, import MT940/CSV działający bez dostawcy, dopasowania
  transakcja–faktura z potwierdzeniem człowieka, IBAN tylko maskowany + hash.
- **AI Router:** 6 dostawców za jednym interfejsem, dynamiczny katalog
  OpenRouter, polityka danych (poufne finansowe nigdy do modeli darmowych
  ani niezatwierdzonych), budżety i księga użycia w mikro-USD. Bez kluczy
  i bez zatwierdzonych DPA żaden dostawca nie jest aktywny dla danych
  poufnych — to świadomy, uczciwy stan.
- **Etap II INTELLIGENCE:** Digital Twin z provenance, Health Score
  z jawną formułą, prognoza płynności 90 dni (4 scenariusze), Tax Engine
  z regułami 2025/2026 ze źródłami prawnymi (brak reguł = jawny brak,
  nie ekstrapolacja), Daily Briefing (cron z sekretem, email SMTP
  opcjonalny), księgowość z dekretacją za zatwierdzeniem człowieka,
  rejestry VAT/KPiR, NGO PRO z Grant Firewall, raporty finansowe
  z miesięcznym raportem autonomicznym.
- **Etap III COLLECTIVE (fundament):** 14 agentów regułowych, pamięć
  zweryfikowanych doświadczeń (wpływ tylko na priorytet ±15 pkt),
  CEO/STRATEGIST/RED TEAM/GUARDIAN z pakietami decyzyjnymi, SCOUT
  z prawdziwymi kursami NBP z oficjalnego API, LEGAL z kalendarzem
  compliance i podstawami prawnymi, OPERATOR z kolejką bezpiecznych zadań
  (operacje mandatowe odrzucane w kodzie i w bazie), LEARNING ze
  strojeniem shadow i rollbackiem. Żaden agent nie wykonuje operacji
  finansowych — to granica do Etapu IV.

### Czego audyt NIE znalazł w kodzie

Brak (stan audytu; migracje, rate limiting, nagłówki i logi JSON
wdrożone w przyroście P0 hardening — patrz statusy P0 niżej): kopii
zapasowych, metryk/alertów, CSRF tokenów (ochrona oparta o SameSite=Lax),
płatności/subskrypcji (zero kodu Stripe/billing), i18n EN (interfejs
wyłącznie PL, `lang="pl"`, formatowanie `pl-PL` na sztywno w wielu
miejscach), PWA (brak manifestu i service workera), OpenAPI własnego API,
wersjonowania API, eksportu/usuwania danych RODO, skanowania antywirusowego
dokumentów, magazynu S3 (tylko lokalny dysk), Redis/Qdrant (architektura
docelowa, nie kod), testów obciążeniowych, testów dostępności WCAG
(55 wystąpień aria/role/alt w UI — obecne, ale nieaudytowane).
Endpoint `/api/health` w audycie zwracał statyczne `ok`; po P0
sprawdza bazę i wersję migracji, a `/api/health/live` jest liveness.

## 2. Blokady: P0 / P1 / P2

Szacunki: dni robocze jednej osoby znającej kod, bez czasu oczekiwania
na decyzje i konta zewnętrzne.

### P0 — przed pierwszym płacącym klientem

| # | Blokada | Uzasadnienie | Szacunek |
| --- | --- | --- | --- |
| P0-1 | **System migracji bazy** ✅ zrobione (runner z advisory lockiem, checksumami, baseline i dry-run; docs/MIGRATIONS.md) | `schema.sql` działa tylko od zera. Pierwsza zmiana schematu na produkcji z danymi klienta bez migracji = ręczne SQL i ryzyko utraty danych. Potrzebne: wersjonowane migracje (np. node-pg-migrate lub własny runner), tabela wersji, migracja bazowa = obecny schemat, test migracji w e2e. | 2–3 dni |
| P0-2 | **Wdrożenie staging + produkcja** | Produktu nie da się dziś pokazać klientowi. Hosting aplikacji, zarządzany PostgreSQL, TLS, domena, zmienne środowiskowe (sekcja 3). | 2–4 dni |
| P0-3 | **Kopie zapasowe i odtwarzanie** ✅ zrobione w kodzie (pg_dump custom + manifest/checksumy + opcjonalne szyfrowanie AES-256-GCM + retencja 7/4/6 + alert briefingu + restore z bramkami; odtworzenie przetestowane w e2e; docs/BACKUP_RESTORE.md). Zastrzeżenia: prawdziwy bucket i PITR hostingu po stronie właściciela, test kwartalny jako procedura | Dane finansowe klientów bez backupu to ryzyko egzystencjalne i prawne. Automatyczny backup PostgreSQL (PITR lub dzienne snapshoty) + backup magazynu dokumentów + **przetestowane odtworzenie** na osobnym środowisku. | 1–2 dni |
| P0-4 | **Magazyn dokumentów S3-compatible** ✅ zrobione w kodzie (adapter SigV4 put/get/head/delete/list/presign, checksum przy odczycie, STORAGE_BACKEND, skrypt migracji plików lokalnych; testy na fake'u protokołu + e2e dokumentów na S3). Zastrzeżenie: prawdziwy bucket z wersjonowaniem/SSE podłącza właściciel | Lokalny dysk nie przeżyje redeploya w większości hostingów i nie skaluje się. Interfejs `DocumentStorage` istnieje — potrzebny adapter S3, szyfrowanie w spoczynku, wersjonowanie obiektów. | 1–2 dni |
| P0-5 | **Dokończenie auth** ✅ zrobione w kodzie (enrollment MFA z QR lokalnie i kodami odzyskiwania, weryfikacja email, reset hasła z anty-enumeracją, zaproszenia/członkowie, sesje z bezczynnością, polityka MFA organizacji; migracja 0004, docs/AUTH.md). Zastrzeżenie: prawdziwa dostawa email wymaga SMTP produkcyjnego (P1-3) | Brak: enrollment MFA w UI (TOTP działa tylko przy logowaniu, sekret TOTP szyfrowany AES-256-GCM od P0 hardeningu, z lazy re-encrypt), reset hasła, weryfikacja adresu email, zaproszenia i zarządzanie członkami organizacji. Bez resetu hasła pierwszy klient, który zapomni hasła, wymaga ręcznej interwencji w bazie. | 4–6 dni |
| P0-6 | **Rate limiting i nagłówki bezpieczeństwa** ✅ zrobione (middleware: CSP/HSTS/limity body/429; liczniki w pamięci jednej instancji, Redis przed skalą) | Brak limitu prób logowania/rejestracji (brute force, spam kont), brak CSP/HSTS/X-Frame-Options. Minimum: limit per IP+email na endpointach auth, nagłówki w `next.config.ts`/middleware, blokada konta po serii błędów. | 1–2 dni |
| P0-7 | **Observability minimum** ✅ zrobione w kodzie (logi JSON, request id, health z komponentami baza/migracje/storage/scheduler/backup, raportowanie błędów kompatybilne z Sentry ze scrubbingiem i samplingiem, metryki Prometheus za tokenem, alerty webhook/e-mail z dedupe i cooldownem; migracja 0008, docs/OPERATIONS.md). Zastrzeżenia: konto Sentry/GlitchTip, Prometheus/Grafana i zewnętrzny monitor uptime po stronie właściciela | Zero logów strukturalnych, metryk i alertów = awarię zgłosi klient. Minimum: logi JSON z request id, Sentry (lub odpowiednik) na błędy, health check sprawdzający bazę, alert uptime i alert błędów 5xx, dashboard podstawowych metryk. | 2–3 dni |
| P0-8 | **Płatności i subskrypcje** ✅ zrobione w kodzie (Stripe Checkout/Portal/webhooki z podpisem i idempotencją, trial i okres łaski konfigurowalne, bramkowanie zapisu 402 z read-only i eksportem, ekran /billing, migracja 0005, docs/BILLING.md). Zastrzeżenia: prawdziwe konto Stripe + Stripe Tax (rejestracja PL/OSS) + konfiguracja portalu + ewentualny BLIK recurring po stronie właściciela; test na kluczach testowych Stripe przed live; długość triala/łaski do decyzji właściciela | Cennik istnieje w kodzie, ale nie ma jak pobrać pieniędzy: Stripe (lub polski operator) — checkout, webhooki, okres próbny, faktury za abonament, obsługa nieudanej płatności, blokada/ograniczenie po zaległości, anulowanie. | 4–7 dni |
| P0-9 | **Dokumenty prawne i RODO** ◐ częściowo (eksport ZIP/CSV z jednorazowym linkiem, usuwanie konta/organizacji z karencją i legal hold, zgody wersjonowane, rejestr podprocesorów, szablony regulaminu/prywatności/DPA/cookies jako szkice, migracja 0006, docs/PRIVACY_GDPR.md). Zastrzeżenia: treści prawne, okresy retencji, rejestr podprocesorów i procedura incydentów wymagają prawnika/właściciela | Brak regulaminu, polityki prywatności, umowy powierzenia (DPA), rejestru czynności, procedury incydentów, eksportu i usuwania danych klienta. Bez tego sprzedaż firmom jest ryzykowna prawnie; DPA będzie wymagane przez każdego poważnego klienta i przez dostawców AI/bankowych. Treść prawna wymaga prawnika — inżynieria: strony, akceptacja przy rejestracji, eksport danych organizacji, usuwanie konta. | 3–5 dni inżynierii + czas prawnika |
| P0-10 | **CI na GitHubie** | `.github/workflows/ci.yml` istnieje tylko lokalnie — aplikacja Muse nie ma uprawnienia Workflows, więc testy nie biegną automatycznie przy pushu. Właściciel musi dodać plik ręcznie przez interfejs GitHuba albo nadać uprawnienie; do tego czasu każdy push jest niezweryfikowany maszynowo poza lokalnym e2e. | 0,5 dnia (decyzja właściciela) |
| P0-11 | **Test KSeF na środowisku testowym MF** | Kod KSeF nigdy nie rozmawiał z prawdziwym KSeF. Obowiązek KSeF wchodzi 1.02.2026 (duzi) i 1.04.2026 (pozostali) — to główny powód zakupu dla wielu firm. Potrzebny token środowiska testowego/demo, przejście pełnego cyklu wysyłka→UPO i odczyt, poprawki po realnych odpowiedziach API. | 2–4 dni po uzyskaniu tokenu |
| P0-12 | **Scheduler produkcyjny** ✅ zrobione w kodzie (rejestr 7 zadań systemowych Europe/Warsaw, jeden dispatcher POST /api/cron/dispatch, sloty idempotentne w job_runs z blokadami advisory, polityki run-once-late/skip, timeouty, worker scripts/worker.mjs, panel /settings/system dla platform adminów, alerty o porażkach; docs/OPERATIONS.md). Zastrzeżenie: harmonogram/worker na hostingu i PLATFORM_ADMIN_EMAILS konfiguruje właściciel przy wdrożeniu (P0-2) | Briefing/raporty/OPERATOR działają przez endpointy cron z sekretem, ale nikt ich nie wywołuje. Potrzebny zewnętrzny harmonogram (cron hostingu / osobny worker) + monitoring, że zadania faktycznie się wykonują. | 1 dzień |
| P0-13 | **Onboarding klienta** ✅ zrobione w kodzie (kreator /onboarding 5 kroków wg rodzaju organizacji z zapisywanym postępem i jawnym pomijaniem, checklista aktywacji wykrywana z prawdziwego stanu, import historycznych faktur CSV z mapowaniem/podglądem/raportem błędów/deduplikacją/Evidence ID i statusem `imported`, saldo początkowe jawnie deklarowane, puste stany z przewodnikiem, e-mail powitalny z uczciwym statusem SMTP, metryki aktywacji w audycie, migracja 0007, docs/ONBOARDING.md). Zastrzeżenia: import tylko PLN bez korekt sprzedażowych; prawdziwy SMTP/token KSeF/konto Salt Edge po stronie właściciela/klienta | Jest rejestracja i tworzenie organizacji, ale brak ścieżki pierwszego uruchomienia: podłączenie KSeF/banku, import historii, ustawienia podatkowe, zaproszenie księgowej. Bez tego pilot utknie na pustym koncie. Minimum: checklist onboardingowa w UI i import danych startowych. | 3–5 dni |

Razem P0: **ok. 27–45 dni roboczych**, część równolegle (prawnik,
konta zewnętrzne). Realistycznie 3–5 tygodni kalendarzowych przy pracy
w pełnym wymiarze.

### P1 — przed skalą (kilkunastu–kilkudziesięciu klientów)

| # | Obszar | Uzasadnienie | Szacunek |
| --- | --- | --- | --- |
| P1-1 | Konto Salt Edge + test bankowości na żywo | Bez tego bankowość to import wyciągów. Umowa partnerska, weryfikacja firmy, test zgód w polskich bankach. | 3–5 dni + czas dostawcy |
| P1-2 | Klucze AI + DPA/ZDR dostawców | Bez zatwierdzonego dostawcy OCR skanów i wyjaśnienia AI nie działają dla danych poufnych. Wybrać 1–2 dostawców, podpisać DPA, włączyć w polityce danych. | 2–3 dni + czas dostawcy |
| P1-3 | SMTP produkcyjny (SPF/DKIM/DMARC) | Briefing email i reset hasła wymagają dostarczalności; własny SMTP bez reputacji trafi do spamu. Usługa transakcyjna + konfiguracja domeny. | 1–2 dni |
| P1-4 | Skanowanie antywirusowe dokumentów | Uploady klientów to wektor ataku; magic bytes nie wystarczą. ClamAV lub usługa skanująca w pipeline przyjęcia. | 2–3 dni |
| P1-5 | Testy obciążeniowe i wydajnościowe | Pool bazy max 10, brak cache, agregacje twina liczone na żądanie. Zmierzyć przy 50/200 organizacjach, dodać indeksy/cache tam, gdzie boli. | 3–5 dni |
| P1-6 | Rotacja sekretów i zarządzanie kluczami | Klucze szyfrujące (`KSEF_CREDENTIAL_KEY`, `BANKING_CREDENTIAL_KEY`) bez procedury rotacji; sekrety tylko w zmiennych środowiskowych hostingu. Procedura + wersjonowanie kluczy w szyfrogramach. | 2–3 dni |
| P1-7 | Dostępność WCAG 2.2 AA | Wymagana prawnie dla części klientów (NGO/OPP, sektor publiczny) i dobra praktyka. Audyt + poprawki kontrastu, focusa, etykiet. Motyw wysokiego kontrastu zapowiedziany w architekturze, niezaimplementowany. | 4–7 dni |
| P1-8 | i18n EN i PWA | Specyfikacja wymaga PL+EN i PWA od początku; dziś tylko PL i brak manifestu. Ekstrakcja stringów to duża, mechaniczna praca — im później, tym drożej. | 7–12 dni |
| P1-9 | OpenAPI i wersjonowanie API | 94 endpointy bez kontraktu; integracje partnerów i przyszły frontend mobilny tego potrzebują. | 3–5 dni |
| P1-10 | KSeF: korekty, waluty obce, tryb offline | Korekty faktur to codzienność księgowości; bez nich klient wraca do starego systemu. | 5–8 dni |
| P1-11 | JPK_V7 generowanie pliku | Tax Engine liczy, ale nie generuje pliku JPK do wysyłki. Dla wielu firm to warunek rezygnacji z obecnego oprogramowania. Wymaga walidacji schematu MF. | 5–8 dni |
| P1-12 | Procedury operacyjne (runbooki) | Incydent, odtworzenie z backupu, rotacja kluczy, komunikacja z klientami, status page. | 2–3 dni |

### P2 — później (Etapy IV–V i rozwój)

- Etap IV AUTONOMOUS: mandaty, tokeny wykonawcze, kontrolowane płatności
  (wymaga osobnej analizy prawnej: usługi płatnicze/PSD2, odpowiedzialność).
- Agenci BANKING i API ARCHITECT, embeddingi/Qdrant, negocjacje LLM.
- Redis/kolejki wydzielone, gdy OPERATOR na bazie przestanie wystarczać.
- Środki trwałe/amortyzacja, kadry/płace, sprawozdania finansowe w
  rozumieniu ustawy o rachunkowości, OPP/KRS sprawozdania, 1,5% podatku.
- Ekspansja UE: lokalne systemy podatkowe, waluty, języki (Etap V).
- Certyfikacje (ISO 27001/SOC 2) — dopiero gdy zażądają tego klienci
  korporacyjni.

## 3. Plan stagingu i produkcji

### Kryteria wyboru hostingu

1. Region danych w UE (RODO, klienci finansowi) — warunek twardy.
2. Zarządzany PostgreSQL z automatycznymi backupami i PITR.
3. Object storage S3-compatible w tym samym regionie.
4. Sekrety w menedżerze sekretów, nie w repo; TLS automatyczny.
5. Cron/worker do wywoływania endpointów harmonogramu.
6. Koszt przewidywalny przy małej skali; droga wyjścia (brak vendor
   lock-in poza standardami: Next.js, PostgreSQL, S3 API).
7. Logi i metryki dostępne bez budowania własnej platformy.

### Wariant minimalny (staging + pilot)

- Jedna usługa aplikacyjna Next.js (kontener lub platforma PaaS
  z regionem UE), 1 instancja, autoskalowanie wyłączone.
- Zarządzany PostgreSQL (najmniejszy plan z backupami automatycznymi).
- Bucket S3-compatible na dokumenty (po P0-4); do tego czasu staging
  może używać dysku trwałego, produkcja nie.
- Zewnętrzny cron (harmonogram hostingu lub usługa cron) wywołujący
  `POST /api/cron/briefings`, `/api/cron/reports`, `/api/cron/operator`
  z nagłówkiem sekretu.
- Domena stagingowa (np. `staging.<domena>`) z osobną bazą i osobnymi
  sekretami; dane stagingowe nigdy nie są kopiami danych klientów.
- Ceny hostingu: **do zweryfikowania u dostawców w dniu wyboru** —
  ten plan świadomie nie podaje kwot bez źródła.

### Wariant docelowy (skala)

- Aplikacja bezstanowa, min. 2 instancje za load balancerem.
- PostgreSQL z repliką odczytową i PITR; osobny worker dla OPERATORA
  i zadań długich (OCR, synchronizacje).
- Redis na cache/kolejki, gdy pomiary wykażą potrzebę.
- Środowiska: staging (ciągłe wdrożenia z `main`) i produkcja
  (wdrożenia oznaczone tagiem, po akceptacji).
- Monitoring: metryki aplikacji i bazy, alerty SLO, status page.

### Zmienne środowiskowe (produkcja)

Z `.env.example`, wszystkie przez menedżer sekretów hostingu:
`DATABASE_URL`, `SESSION_COOKIE_SECURE=true`, `KSEF_ENV=prod` (staging:
`test`), `KSEF_CREDENTIAL_KEY`, `BANKING_CREDENTIAL_KEY`,
`SALT_EDGE_APP_ID/SECRET/PRIVATE_KEY`, `APP_BASE_URL`, klucze AI
(wybrani dostawcy) + `AI_DATA_POLICY_APPROVED_PROVIDERS` (tylko po DPA),
budżety AI, `CRON_SECRET`, `SMTP_*` (usługa transakcyjna). Po P0-4 dojdzie
konfiguracja S3; `DOCUMENT_STORAGE_DIR` tylko lokalnie/staging.

### Procedura wdrożenia i rollbacku

1. CI (po P0-10): testy jednostkowe, typecheck, build, e2e na bazie
   efemerycznej — zielone albo nie wdrażamy.
2. Migracje (po P0-1) wykonywane jako osobny krok przed startem nowej
   wersji; migracje wstecznie kompatybilne (expand → migrate → contract),
   żeby rollback aplikacji nie wymagał rollbacku bazy.
3. Wdrożenie na staging automatycznie z `main`; smoke test: health,
   logowanie, utworzenie organizacji, upload dokumentu, briefing.
4. Produkcja: wdrożenie oznaczonego commita, okno niskiego ruchu,
   obserwacja błędów 30 min.
5. Rollback: powrót do poprzedniej wersji aplikacji (obraz/commit);
   dane chronią backupy i kompatybilność migracji. Odtwarzanie bazy
   z backupu to ostateczność z procedurą z P0-3/P1-12.

## 4. Ścieżka do pierwszych klientów

1. **Staging dla właściciela** (P0-2 + P0-10 + P0-12): poklikanie
   produktu na prawdziwych danych testowych, lista uwag UX.
2. **Domknięcie P0** w kolejności: migracje → backupy/S3 → auth →
   bezpieczeństwo/observability → płatności → dokumenty prawne →
   onboarding → test KSeF.
3. **Pilot 1–3 firmy** (najlepiej po jednej z każdego pakietu: JDG,
   spółka, NGO), 4–6 tygodni, cena pilotażowa lub bezpłatnie w zamian
   za feedback i zgodę na referencje; wsparcie bezpośrednie właściciela.
   Warunek startu pilota: P0 zamknięte, backup przetestowany, regulamin
   i DPA podpisane, KSeF przetestowany na środowisku testowym MF,
   a dla pilota produkcyjnego — na koncie pilota.
4. **Co mierzyć w pilocie:** czas onboardingu do pierwszej faktury;
   % dokumentów zaksięgowanych bez korekty człowieka; trafność ustaleń
   agentów (potwierdzone/odrzucone — metryki LEARNING już istnieją);
   błąd prognozy płynności po 30 dniach; liczba zgłoszeń wsparcia na
   firmę/tydzień; retencja po okresie próbnym; koszt AI na organizację.
5. **Ryzyka pilota:** błędy obliczeń podatkowych (mitygacja: szacunki
   oznaczone jako szacunki, księgowa pilota weryfikuje, odpowiedzialność
   określona w regulaminie); niedostępność KSeF/banku (mitygacja:
   import plików jako ścieżka zapasowa już istnieje); przeciążenie
   wsparciem (limit pilota do 3 firm); dane osobowe (DPA, minimalizacja,
   brak danych poufnych u dostawców AI bez DPA).
6. **Po pilocie:** decyzja o sprzedaży publicznej na podstawie metryk,
   domknięcie wybranych P1 (KSeF korekty, JPK, Salt Edge), dopiero potem
   Etap IV.

## 5. Decyzje właściciela potrzebne

1. **Hosting i region** — wybór dostawcy wg kryteriów z sekcji 3
   (wariant minimalny na start) i budżet miesięczny na infrastrukturę.
2. **Domena** — nazwa i rejestrator; subdomeny staging/produkcja;
   konfiguracja SPF/DKIM/DMARC dla poczty.
3. **Podmiot prawny** — kto sprzedaje SALDO (JDG/spółka), NIP do faktur,
   regulamin, polityka prywatności, DPA — zlecenie prawnikowi.
4. **Płatności** — Stripe czy polski operator; okres próbny (długość),
   fakturowanie abonamentu (własne KSeF?), obsługa zaległości.
5. **KSeF** — token środowiska testowego MF do testów; decyzja, kiedy
   przełączamy pilota na `prod`.
6. **Salt Edge** — założenie konta partnerskiego, przejście weryfikacji
   firmy; alternatywnie odłożenie bankowości i pilot na imporcie wyciągów.
7. **Dostawcy AI** — wybór 1–2 dostawców do DPA/ZDR i kluczy produkcyjnych
   (rekomendacja z docs/AI_ROUTER.md: dostawca z endpointem EU do OCR).
8. **SMTP transakcyjny** — wybór usługi i domeny wysyłkowej.
9. **CI** — ręczne dodanie `.github/workflows/ci.yml` przez interfejs
   GitHuba albo nadanie aplikacji Muse uprawnienia Workflows.
10. **Pilot** — które firmy zapraszamy, warunki cenowe pilota, kto pełni
    wsparcie i weryfikację księgową.

## 6. Harmonogram orientacyjny

| Tydzień | Zakres |
| --- | --- |
| 1 | Decyzje właściciela (hosting, domena, CI); staging działa; migracje bazy; backupy + test odtworzenia |
| 2 | S3 na dokumenty; dokończenie auth (MFA enrollment, reset hasła, weryfikacja email, zaproszenia); rate limiting i nagłówki; observability |
| 3 | Płatności/subskrypcje; onboarding; scheduler produkcyjny; start prac prawnych (regulamin/DPA) |
| 4 | Test KSeF na środowisku MF i poprawki; eksport/usuwanie danych RODO; smoke testy i runbooki |
| 5 | Bufor na poprawki; rekrutacja pilota; produkcja gotowa na pilota |
| 6–11 | Pilot 1–3 firm; pomiary; poprawki; wybrane P1 (korekty KSeF, Salt Edge, DPA AI) |
| 12 | Decyzja: sprzedaż publiczna / kolejna iteracja pilota |

Harmonogram zakłada jedną osobę w pełnym wymiarze i decyzje właściciela
podejmowane na bieżąco; konta zewnętrzne (Salt Edge, DPA, prawnik) mogą
wydłużyć ścieżkę krytyczną niezależnie od kodu.
