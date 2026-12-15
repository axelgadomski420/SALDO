# Test integracyjny całości

Scenariusz end-to-end przez prawdziwe HTTP API na żywej bazie PostgreSQL:
rejestracja i sesja, organizacja JDG, upload dokumentu z Evidence ID
i deduplikacją, faktura sprzedażowa z mieszanymi stawkami VAT, import
wyciągu CSV, kategoryzacja i dopasowanie transakcji do faktury, Digital
Twin, prognoza i agenci, Tax Engine (ustawienia, kalendarz obowiązków
z przesunięciem terminu, zakupowa faktura FA XML, obliczenia VAT/PIT/ZUS,
oznaczenie obowiązku, agent TAX), ekstrakcja faktury zakupowej PDF (kolejka weryfikacji,
korekta, potwierdzenie, VAT naliczony w Tax Engine, skan bez dostawcy
OCR), Autonomous Daily Briefing (ustawienia, cron z sekretem, idempotencja, historia),
pamięć doświadczeń agentów, księgowość i dekretacja (plan kont, propozycje
i zatwierdzanie, reguła kontrahenta, rejestry VAT/KPiR, trial balance,
reversal, zamykanie okresu, agent ACCOUNTANT), NGO PRO (jawny komunikat
dla JDG, organizacja NGO, projekt z budżetem i transzą, alokacja faktury
zakupowej, blokady >100% źródła / po okresie / ponad limit linii,
wolontariat, darowizna celowa z alokacją, Grant Firewall w twinie,
raport CSV/HTML, agent NGO), raporty finansowe (summary z ksiąg grudnia,
bilans z wyrównaniem, zapis idempotentny, eksport CSV/HTML, cron raportów
miesięcznych), kolektyw CEO/STRATEGIST (scenariusze z krytyką RED TEAM
i weryfikacją GUARDIAN, cykl CEO z priorytetami i pakietami decyzyjnymi,
sekcja priorytetów w briefingu, decyzja człowieka i doświadczenie
strategy_outcome), SCOUT i LEGAL (sygnały rosnącego/uśpionego
kontrahenta z faktur, rejestr źródeł, kalendarz compliance JDG kontra
spółka, rejestr zmian prawnych i ostrzeżenie agenta LEGAL; odświeżenie
kursów NBP tylko gdy sieć dostępna — inaczej jawny błąd 502 i pominięcie
kroku), P0 S3 i backupy (verify-storage, backup-database, roundtrip backup→restore z odmową bez potwierdzenia), P0-5 auth (weryfikacja email z przechwyconej poczty testowej, enrollment MFA, logowanie TOTP i kodem odzyskiwania, zaproszenie i zmiana roli, sesje, reset hasła z anty-enumeracją), Etap IV mandaty i PCAFE (mandat z MFA i odrzucenie akcji płatności,
auto-akceptacja księgowania w mandacie, wykonanie OPERATORA z tokenem,
ewaluacja w księdze i zużycie limitu, duplikat operacji, operacja ponad
limit czeka na człowieka, kill switch zatrzymuje zatwierdzoną operację,
pakiet płatności przygotowany bez wykonania przelewu i akceptacja
człowieka odsłaniająca IBAN, briefing autonomii, granica tenanta;
wymaga AUTH_SECRET_KEY), P0 hardening (health z wersją migracji, nagłówki bezpieczeństwa,
413/415, rate limit logowania 429, opcjonalnie szyfrowanie TOTP
w bazie przy SALDO_E2E_DATABASE_URL), OPERATOR i LEARNING (kolejkowanie briefingu i propozycji,
idempotencja, odrzucenie płatności jako bezpośredniego zadania OPERATORA, harmonogram,
przetwarzanie cronem/przez API ze śladem PCAFE-lite, zablokowana
synchronizacja KSeF bez połączenia, anulowanie, karty skuteczności
21 agentów, propozycja strojenia z backtestem, zatwierdzenie parametru
i rollback), uczciwe statusy integracji
(KSeF/bankowość/AI nieskonfigurowane), granica tenanta, wylogowanie
i ponowne logowanie, sprawozdania finansowe (księgi roku spółki →
sprawozdanie mikro z równoważącym się bilansem → XML MF → zatwierdzenie
owner+MFA → oznaczenie złożenia KRS, granica tenanta; wymaga
SALDO_E2E_DATABASE_URL do seedowania ksiąg), deklaracje roczne
(księgi spółki → CIT-8 z NKUP i stratą → XML e-Deklaracji →
zatwierdzenie owner+MFA → złożenie; JDG PIT-36L z ZUS; granica
tenanta), magazyn i zaliczki (magazyn domyślny, import produktu CSV,
PZ z potwierdzonej faktury zakupowej i blokada duplikatu, blokada stanu
ujemnego, zamówienie → ZAL z XML FA(3) i VAT marca → ROZ z VAT tylko od
reszty w rejestrach kwietnia i blokada szkicu w podglądzie JPK, WZ i propozycja COGS Wn 731/Ma 330,
dekretacja ZAL/ROZ przez 241, alert niskiego stanu SCOUT, granica
tenanta), e-commerce i OSS (połączenie Shopify bez poświadczeń jawnie
nieskonfigurowane i polling 409, import fixture zamówienia DE B2C
i deduplikacja, automatyzacja: faktura OSS 19% o brutto zamówienia,
WZ/COGS, ewidencja OSS i dane VIU-DO, faktura OSS poza podglądem JPK,
granica tenanta), CRM i kontrahenci (faktura tworzy kartę nabywcy,
weryfikacja białej listy VAT na fixture z dowodem requestId i rachunkiem,
GUS bez klucza jawnie nieskonfigurowane, limit kredytowy block odrzuca
fakturę 422, import CSV z deduplikacją, scalanie duplikatu, zadanie
i pipeline z wartością ważoną, granica tenanta; kroki weryfikacji
wymagają SALDO_CRM_FIXTURE_FILE w aplikacji i SALDO_E2E_CRM_FIXTURE=1
w teście — bez sieci do rejestrów), windykacja (faktura
przeterminowana w kolejce z odsetkami i rekompensatą 40 EUR,
przypomnienie przez capture e-mail i blokada duplikatu kroku, nota
odsetkowa z Evidence ID, obietnica zatrzymuje sekwencję — 0 operacji
PCAFE, wpłata częściowa alokowana koszty/odsetki/kapitał, spłata
zamyka sprawę, granica tenanta; wysyłka wymaga
SALDO_EMAIL_TEST_CAPTURE_FILE w aplikacji i
SALDO_E2E_EMAIL_CAPTURE_FILE w teście, bez tego jawne 503), oferty
i zamówienia sprzedaży (cennik segmentu z progiem ilościowym, oferta
z rabatem całościowym, link akceptacji: viewed → accepted z dowodem,
druga odpowiedź 409 i zły token 404, konwersja z rezerwacją stanu,
częściowe WZ z COGS i faktura częściowa, blokada rezerwacji przy
braku wolnego stanu, edycja wysłanej oferty = wersja 2 ze snapshotem
i martwym starym linkiem, analityka konwersji, granica tenanta), PWA i WCAG (manifest PL/EN
z ikonami maskable i skrótami, service worker z API network-only,
ekran offline, ikony PNG generowane i 404 dla złego rozmiaru, push
bez kluczy VAPID jawnie nieskonfigurowane 503 i anonim 401, kolejka
offline created/duplicate/conflict i odrzucenie rodzaju finansowego,
HTML: lang, skip link, landmark main, manifest, brak blokady zoomu,
cookie motywu wysokiego kontrastu) oraz
P0-13 onboarding (świeża organizacja, kreator
z zapisywanym postępem i pomijaniem, import historycznych faktur CSV:
podgląd, wszystko-albo-nic z Evidence ID, import częściowy, deduplikacja
wobec bazy, faktura `imported` z zablokowaną wysyłką do KSeF, saldo
deklarowane w twinie, aktywacja z pierwszym briefingiem, granica tenanta).

AUTOMATYZACJA MAINSTREAM (migracja 0053): strona /automation; salda
otwarcia Wn != Ma odrzucone 422, zbilansowane księgowane wpisem
dziennika; kreator S24-ready odmawia pakietu przy niekompletnych
danych (422), komplet generuje projekt umowy z notą przygotowawczą;
paczka zamknięcia miesiąca bez zatwierdzenia nie zamyka okresu,
po zatwierdzeniu okres zamknięty; obieg HR tworzy sprawę; izolacja
tenanta. Przy SALDO_E2E_CRM_FIXTURE=1 dodatkowo przejęcie firmy po
NIP z fixture rejestrów (propozycja draft z nazwą z odpisu KRS,
akceptacja tworzy organizację). Scenariusze serwisowe (przejęcie,
salda, monitoring KRS z diffem, S24, zamknięcie miesiąca, HR,
re-weryfikacja z wykreśleniem z VAT) w tests/services-db.test.ts.

CONTRACT INTELLIGENCE (umowa najmu z szablonu, ryzyko kary umownej
z cytatem i paragrafem, termin wypowiedzenia jako zobowiązanie,
AutoSignly IMPLEMENTED_BUT_UNVERIFIED, podpis bez dowodu 422, aneks
jako wersja 2 ze snapshotem, granica tenanta), SIGN+SMS (bez kluczy:
status nieskonfigurowany, wysyłka koperty 503 bez koperty, webhooki
bez klucza/sekretu 503, zgoda SMS z maską i cofnięcie; na fixture:
koperta SES_SMS z kosztem netto, idempotencja wysyłki i webhooka,
manual_panel_required, DOCUMENT_ALL_SIGNATURES_DONE -> umowa signed
z Evidence ID, SMS bez zgody skipped, ze zgodą wysyłka fixture
i postback delivered, granica tenanta).

Skrypt: `tests/integration/e2e.mjs`. Tworzy świeże dane testowe z unikalnymi
emailami i NIP-em przy każdym uruchomieniu i nie zawiera sekretów.
Jedyny zewnętrzny wywołanie to publiczne API kursów NBP (bez klucza)
w kroku SCOUT; przy braku sieci krok jest jawnie pomijany po asercji
błędu 502.

## Wariant A: Docker (deweloper)

```bash
docker run -d --name saldo-pg -e POSTGRES_PASSWORD=saldo-dev \
  -e POSTGRES_DB=saldo -p 54329:5432 postgres:16
DATABASE_URL=postgres://postgres:saldo-dev@127.0.0.1:54329/saldo npm run db:migrate

DATABASE_URL="postgres://postgres:saldo-dev@127.0.0.1:54329/saldo" \
KSEF_CREDENTIAL_KEY="$(openssl rand -base64 32)" \
DOCUMENT_STORAGE_DIR="$(mktemp -d)" \
npm run build && npm run start -- -p 3000
```

W drugim terminalu:

```bash
npm run test:integration
```

## Wariant B: lokalny PostgreSQL bez Dockera

```bash
sudo apt-get install postgresql postgresql-contrib   # Debian/Ubuntu
initdb -D /tmp/saldo-pgdata
pg_ctl -D /tmp/saldo-pgdata -o "-p 54329 -k /tmp" start
createdb -h /tmp -p 54329 saldo
DATABASE_URL=postgres://127.0.0.1:54329/saldo npm run db:migrate
```

Następnie uruchom aplikację z `DATABASE_URL` wskazującym tę bazę (jak wyżej)
i `npm run test:integration`.

## Zmienne

| Zmienna | Znaczenie |
| --- | --- |
| `SALDO_BASE_URL` | adres działającej aplikacji (domyślnie `http://127.0.0.1:3000`) |
| `DATABASE_URL` | połączenie aplikacji z bazą testową |
| `KSEF_CREDENTIAL_KEY` | 32 bajty base64; w teście dowolny wygenerowany lokalnie |
| `DOCUMENT_STORAGE_DIR` | katalog magazynu dokumentów (tymczasowy) |
| `CRON_SECRET` | opcjonalny; gdy ustawiony w aplikacji i teście, scenariusz sprawdza cron briefingu (bez niego oczekiwane 503) |
| `AUTH_SECRET_KEY` | 32 bajty base64 w aplikacji; wymagany do kroku MFA |
| `SALDO_EMAIL_TEST_CAPTURE_FILE` | plik przechwytujący pocztę auth w aplikacji (tryb testowy, ignorowany w produkcji); tę samą ścieżkę podaj jako `SALDO_E2E_EMAIL_CAPTURE_FILE` w teście, aby włączyć scenariusz P0-5 |
| `SALDO_BASE_FIXTURE_FILE` + `SALDO_E2E_BASE_FIXTURE=1` | fixture odpowiedzi Base API (transport testowy aplikacji, zakazany w produkcji) włącza scenariusz magazynowy: token fixture → faktura z zamówienia → brak duplikatu → konflikt stanów jawnie rozwiązany |
| `SALDO_E2E_DATABASE_URL` | opcjonalny; gdy ustawiony, e2e sprawdza szyfrowanie sekretu TOTP w bazie (lazy re-encrypt) oraz — z `SALDO_E2E_RESTORE_URL` — roundtrip backup→restore skryptami |
| `SALDO_E2E_RESTORE_URL` | opcjonalny; pusta baza docelowa odtworzenia (wymaga `pg_dump`/`pg_restore` i celu backupu w env) |
| `SALDO_E2E_STRIPE_FAKE_URL` + `SALDO_E2E_STRIPE_WEBHOOK_SECRET` | włącza scenariusz P0-8 billing; aplikacja musi działać z `STRIPE_SECRET_KEY=sk_test_fake`, `STRIPE_API_BASE_URL=<fake>`, `STRIPE_WEBHOOK_SECRET=<ten sam sekret>` i `BILLING_TRIAL_DAYS=0` (fake: `node tests/helpers/fake-stripe.mjs <port>`) |
| `SALDO_E2E_DATABASE_URL` + `CRON_SECRET` | scenariusz P0-9 RODO purge: symulowana karencja i wygaśnięcie legal hold w bazie, purge przez cron OPERATORA; eksport/usunięcie z cofnięciem działają bez tych zmiennych |
| `SALDO_E2E_BACKUP` | `1` włącza krok zadania OPERATORA `backup-database` (aplikacja musi mieć `pg_dump` i cel backupu) |
| `METRICS_TOKEN` | włącza asercje metryk Prometheus (bez niego oczekiwane 503) |
| `SALDO_E2E_PLATFORM_ADMIN_EMAIL` | e-mail na allowliście `PLATFORM_ADMIN_EMAILS` aplikacji; włącza scenariusz panelu systemowego i alertu testowego |
| `SALDO_E2E_ALERT_CAPTURE_URL` | adres fake'a webhooka alertów (`node tests/helpers/fake-alert-webhook.mjs <port>`); aplikacja musi mieć `ALERT_WEBHOOK_URL=<fake>/alerts` |
| `SALDO_E2E_WEBHOOK_CAPTURE` | `1` włącza scenariusz webhooka document.created na lokalny capture server; aplikacja musi działać z `SALDO_WEBHOOK_ALLOW_LOOPBACK_TEST=true` (tylko testy) |
| `SALDO_CRM_FIXTURE_FILE` + `SALDO_E2E_CRM_FIXTURE=1` | włącza kroki weryfikacji CRM na fixture odpowiedzi rejestrów (biała lista/VIES/KRS) w aplikacji; bez tego kroki są pomijane, e2e nie woła rejestrów po sieci |
| `SALDO_SIGN_SMS_FIXTURE_FILE` + `SALDO_ALLOW_FIXTURES=1` + `SALDO_E2E_SIGN_SMS_FIXTURE=1` | włącza scenariusz SIGN/SMS na fixture AutoSignly/JustSend (`tests/fixtures/sign-sms-fixture.json`); aplikacja musi mieć dummy `AUTOSIGNLY_API_KEY`/`AUTOSIGNLY_API_SECRET`/`JUSTSEND_APP_KEY`/`JUSTSEND_SENDER` oraz `AUTOSIGNLY_WEBHOOK_KEY`/`JUSTSEND_WEBHOOK_SECRET` równe `SALDO_E2E_AUTOSIGNLY_WEBHOOK_KEY`/`SALDO_E2E_JUSTSEND_WEBHOOK_SECRET` w teście; bez tego e2e sprawdza stany nieskonfigurowane i nie woła dostawców po sieci |
| `STORAGE_BACKEND=s3` + `S3_*` | opcjonalnie cały scenariusz na magazynie S3; lokalnie wystarczy fake protokołu z `tests/helpers/fake-s3.mjs` (weryfikuje podpisy SigV4), produkcyjnie prawdziwy bucket |

Klucze dostawców (KSeF token, Salt Edge, AI) celowo **nie** są ustawiane —
test sprawdza uczciwe stany „niepołączony/nieskonfigurowany”. Testy
jednostkowe (`npm test`) nie wymagają bazy.

PREMIUM MASTERPIECE (migracja 0054): /api/search — świeża organizacja
pusto, zapytanie <2 znaków odrzucone, kontrahent z CRM znajdowany po
nazwie, izolacja tenanta (drugi użytkownik 403/404); dayBrief pusty dla
świeżej organizacji, po propozycji komendy pokazuje akceptację
(ruleRank 2) z href i źródłem; offline sync: kind=task utworzony,
kind=payment odrzucony 400 (finanse offline zabronione).

CORE BRAIN (migracja 0056): sekcja e2e działa przy
`SALDO_E2E_CORE_FIXTURE=1`; aplikacja musi działać z
`SALDO_CORE_URL=http://127.0.0.1:3221` i
`SALDO_CORE_API_KEY=e2e-core-key`, a fixture
(`node tests/integration/core-fixture.mjs 3221`) implementuje
kontrakt Brain API z kodu CORE. Sekcja weryfikuje: status
i żywotność, linkowanie, wysyłkę sprawy (cel zadania bez PESEL),
propozycję w kolejce akceptacji, feedback po decyzji człowieka,
kill switch (409) i izolację tenanta. Bez flagi sekcja jest
pomijana jawnie.
