# TEST-01 — pokrycie testowe warstwy serwisów (src/server)

Status znaleziska TEST-01 z `docs/MASTER_EXCELLENCE_AUDIT.md`:
**NAPRAWIONE CZĘŚCIOWO→DOMKNIĘTE dla serwisów krytycznych** (2026-12-14).
Serwisy krytyczne mają bezpośrednie testy integracyjne na prawdziwej
bazie; pozostałe serwisy nadal pokrywa e2e HTTP + testy domenowe —
lista poniżej jest jawna, żeby nic nie udawało pokrycia, którego nie ma.

## Dlaczego serwisów nie dało się testować bezpośrednio

1. Serwisy importują się nawzajem przez alias `@/...` (tsconfig paths),
   którego plain Node nie rozwiązuje — testy unit mogły importować tylko
   pliki z importami względnymi.
2. Część serwisów używa TypeScript parameter properties w klasach
   błędów, których domyślny strip-types Node nie obsługuje.

Naprawa: `tests/helpers/ts-path-alias.mjs` (hook resolve ESM: alias
`@/` + importy względne bez rozszerzenia) oraz uruchamianie zestawu
serwisowego z `--experimental-transform-types`.

## Nowy zestaw: tests/services-db.test.ts (30 testów)

Wywołuje funkcje serwisów bezpośrednio na prawdziwym PostgreSQL po
migracjach od zera. Bez `SALDO_SERVICE_TEST_DATABASE_URL` zestaw jest
**pomijany** (skip), więc domyślny `npm test` pozostaje zielony i
uczciwie raportuje 25 pominiętych testów zamiast udawać ich wykonanie.
Rozbudowa 0046 dodała 5 testów CRM/GUS: pobranie po NIP z podglądem
różnic i zapisem po akceptacji, historia pobrań, jawny brak podmiotu,
status nieskonfigurowany bez klucza BIR oraz weryfikacja łączona
z alertami GUARDIAN (rozbieżność rachunku, wykreślenie z VAT).
Poprawka BILL-02 (2026-12-14) dodała scenariusz kolejności zdarzeń
Stripe: opóźniony `invoice.payment_failed` → past_due, duplikat,
płatność przywracająca active, nieaktualne niepowodzenie po opłaceniu
faktury oraz starszy snapshot „active" po nowszym anulowaniu.

```bash
# dowolny PostgreSQL po migracjach (npm run db:migrate przy DATABASE_URL)
SALDO_SERVICE_TEST_DATABASE_URL=postgres://... npm run test:services
```

Pokryte serwisy i scenariusze (poprawne, błędne dane, brak
uprawnień/tenant, duplikaty, konflikty, ponowne wykonanie):

| Serwis | Scenariusze |
|---|---|
| household | plan vs wykonanie co do grosza; walidacje 400; dokument cudzego tenanta 404; duplikat rachunku 409; opłacenie = wydatek + rolowanie terminu; subskrypcja koszt roczny; cel oszczędnościowy |
| projects | walidacje 422 (nazwa/status/daty/czas 0); tenant 404; cykl submit→approve; billTime dokładnie raz (faktura 300,00 + VAT 69,00, ponowne = 422); rentowność co do grosza; timer: drugi start 409, stop ≥1 min |
| controlling | budżet bez linii 422; linie po akceptacji zamrożone; ponowna akceptacja 422; checkExpense: within_budget, przekroczenie bez uzasadnienia 422, z uzasadnieniem soft_block_justified; centrum cudzego tenanta 404 |
| governance | kworum z umowy spółki: uchwała przyjęta (60/100) i odrzucona (10/100); profil PRIVATE 422 |
| operator | rodzaj zabroniony (`execute-payment`) i nieznany 422; idempotencja po kluczu (created=false, ten sam task); listy per tenant; anulowanie |
| billing | status planu z cennika (PRIVATE 99 zł, COMPANY 499 zł brutto); nieznana organizacja 404; duplikat zdarzenia Stripe `duplicate=true`; zdarzenie bez id 400 |
| privacy | zgody terms/privacy; eksport organizacji end-to-end (request→process→download ZIP, manifest PK); błędny token 404; zły zakres 400 |
| payroll | PESEL nieprawidłowy 422; IBAN nieprawidłowy 422; duplikat PESEL 409; maska PESEL w wyniku |
| tax | validateTaxSettings ok/błąd enuma; organizationContext; getTaxSettings |
| sign-sms | umowa nieistniejąca/nie-UUID 404 przed konfiguracją dostawcy; zgoda SMS: brak→nadanie (telefon tylko w masce)→cofnięcie |
| scheduler | jobConfigured dla ai-catalog-refresh zależny od OPENROUTER_API_KEY; schedulerStatus z bazy |
| accounting | seedAccounts idempotentny (drugi przebieg dokłada 0); duplikat konta odrzucony; generateProposals bez danych |
| banking | isValidAccountIban (suma kontrolna); puste listy nowego tenanta; nieparsowalny wyciąg 400 |
| ksef/sync | brak połączenia = 409 z uczciwym komunikatem, bez udawania synchronizacji |
| cases | tytuł za krótki 400; numeracja sprawy; lista i szczegóły per tenant (cudza sprawa 404) |
| crm | kontrahent z NIP o poprawnej sumie kontrolnej jako fixture projektów |
| crm (GUS 0046) | pobranie po NIP → podgląd różnic → zapis po akceptacji; brak podmiotu; brak klucza; weryfikacja łączona + alerty GUARDIAN |

Wynik na PostgreSQL (migracje 0001–0046 od zera):
**25/25 PASS**.

## Mapa pokrycia src/server (115 plików) — metoda i liczby

Metoda: plik ma „test bezpośredni”, gdy dowolny test z `tests/*.test.ts`
importuje go wprost (import względny albo `@/server/...`). Pomiar
skryptowy na drzewie repo, 2026-12-14:

- **Przed TEST-01:** 36/115 plików z importem bezpośrednim w testach
  unit (głównie auth, security, storage, adaptery dostawców, backup,
  push, publicApi openapi/routes, redteam, health, logger, secretBox).
  Żaden serwis DB z `src/server/*/service.ts` nie był wywoływany
  bezpośrednio — pokrywał je wyłącznie monolityczny e2e HTTP
  (tests/integration/e2e.mjs, 162 ścieżki API).
- **Po TEST-01:** 52/115 (36 + 16 serwisów DB powyżej).
- **Pozostałe 63 pliki** — bez testu bezpośredniego; klasyfikacja:
  - serwisy za trasami API ćwiczonymi w e2e, z logiką domenową
    testowaną w `src/domain` (agents, ai, assets, autonomy, briefing,
    collections, command, contracts, ecommerce, inventory, invoices,
    learning, legal-identity, memory, ngo, onboarding, personal-tax,
    personal-zus, publicApi/service, reports, sales, scaling,
    scout-legal, statements, strategy, tax/annual, tax/jpk,
    tax/purchaseCorrections, twin, documents/*, ksef/connections,
    ksef/guard, cases/templates, fx, fxDifferences),
  - infrastruktura i guardy tras (db, http, i18n, currentUser, audit,
    apiGuard, billing/http, banking/http, banking/provider(s),
    privacy/http, publicApi/http, monitoring/*, auth/account,
    auth/audit, auth/http, auth/members, auth/policy,
    privacy/exportPackage — ten ostatni ćwiczony pośrednio przez test
    eksportu powyżej).

## Pomiar pokrycia linii (narzędzie wbudowane Node, bez nowych zależności)

`node --test --experimental-test-coverage "tests/**/*.test.ts"`
(2026-12-14): **669 zaliczonych, 0 błędów, 19 pominiętych**
(services-db bez bazy). Pokrycie plików faktycznie załadowanych przez
zestaw unit: **93,64% linii, 77,39% gałęzi, 89,17% funkcji**.
Uwaga metodologiczna: licznik Node obejmuje tylko załadowane pliki —
niezaładowane serwisy nie wchodzą do mianownika, dlatego mapa powyżej
(import bezpośredni per plik) jest właściwą miarą TEST-01, a procent
linii miarą pomocniczą.

## Znalezione błędy

Prawdziwych błędów produkcyjnych testy serwisowe **nie wykryły**.
Trzy pierwotne niepowodzenia były błędnymi założeniami samych testów
(kod zwracał udokumentowane zachowanie): kształt wyniku `payBill`
(`{bill, entry}`), kategoria kontrolingu `operating_cost` oraz próg
miękkiej blokady liczony od pozostałego planu YTD, a nie od kwoty
pojedynczego wydatku. Poprawiono testy, nie osłabiono asercji na kod.

## Co dalej (jawnie otwarte)

- Testy bezpośrednie pozostałych serwisów DB z listy powyżej —
  kolejność według ryzyka: invoices, documents/ingest, statements,
  personal-tax, ngo, ecommerce.
- Włączenie `test:services` do CI wymaga bazy serwisowej w workflow —
  opisane w docs/CI.md; lokalny ci.yml nadal czeka na uprawnienie
  Workflows właściciela.
