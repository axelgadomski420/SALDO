# SALDO — port warstwy danych PostgreSQL → Cloudflare D1

Stan: 2026-12-15. Decyzja właściciela (2026-12-15 10:24–10:38 CET):
„wszystko na Cloudflare”, pełny port bazy na D1, bez pilota/demo.
Backend PostgreSQL **zostaje w kodzie** jako droga Node/self-hosted;
D1 jest produkcyjnym backendem na Cloudflare Workers. Wybór backendu:
`SALDO_DB_BACKEND=d1` albo obecność bindingu `DB` w kontekście
Cloudflare (OpenNext) — patrz `src/server/db.ts` (`d1BackendSelected()`).

## 1. Architektura adaptera

| Warstwa | Plik | Rola |
|---|---|---|
| Wiązanie | `src/server/db/d1binding.ts` | Interfejs `D1DatabaseLike` (prepare/bind/all/run/batch/exec) zgodny z API D1; lokalnie i w testach implementacja na `node:sqlite` (`createLocalD1Database`), w produkcji prawdziwy binding D1 z kontekstu OpenNext. `toBindValue`: boolean→1/0, Date→ISO, bigint→Number, obiekty/tablice→JSON. |
| Translator dialektu | `src/server/db/dialect.ts` | Czysta funkcja `translatePgToSqlite(sql) → {sql, bindings}`. Rzuca `DialectError` dla konstrukcji spoza zakresu — nigdy nie zgaduje po cichu. |
| Shim puli | `src/server/db/d1pool.ts` | `D1Pool`/`D1Client` o kontrakcie `pg` (query/connect/begin/commit/rollback/release), serializacja mutexem, rzutowanie wyników wg `schema-meta.json`, mapowanie błędów SQLite na kody PG (23505/23503/23514/23502). |
| Metadane typów | `src/server/db/schema-meta.json` | Typy kolumn per tabela + globalna mapa kolumn z introspekcji PG; generowane przez `scripts/gen-d1-schema.mjs`. |
| Schemat D1 | `db/d1/0001_baseline.sql` | 292 tabele, 3770 kolumn, 816 indeksów; generowany z żywego schematu PG (migracje 0001–0061), nie przepisywany ręcznie. |
| Runner migracji | `scripts/migrate-d1.mjs` | `--local <plik.sqlite>` (node:sqlite) i `--remote` (wrangler d1 execute). Tabela `saldo_d1_migrations` z SHA-256; zmiana zastosowanej migracji jest odrzucana. Migracja = jeden atomowy batch. |
| Inwentaryzacja transakcji | `scripts/classify-d1-txn.mjs` | Skan miejsc `pool.connect()` i ich klasyfikacja (tabela w §4). |

## 2. Konwencje typów (PG → D1/SQLite)

| PostgreSQL | D1 | Uwagi |
|---|---|---|
| `uuid` | TEXT | Default generowany wyrażeniem printf/randomblob w formacie UUIDv4. |
| `bigint` (kwoty w groszach) | INTEGER | Zakres int64 zachowany; w JS adapter zwraca `int8` jako string, jak `pg`. |
| `integer`/`smallint` | INTEGER | Zwracane jako number. |
| `numeric` | TEXT | Dokładność dziesiętna zachowana tekstowo; zwracane jako string. |
| `double precision`/`real` | REAL | |
| `boolean` | INTEGER 0/1 | Zwracane jako boolean. |
| `timestamptz` | TEXT ISO-8601 UTC (`...Z`) | Porównania leksykograficzne = chronologiczne. Zwracane jako `Date`. |
| `date` | TEXT `YYYY-MM-DD` | |
| `jsonb`/`json` | TEXT JSON | Zwracane jako sparsowane obiekty. |
| `text[]` | TEXT JSON (tablica) | Zwracane jako tablice JS. |
| `citext` | TEXT COLLATE NOCASE | Unikalność e-maili działa bez rozróżniania wielkości liter. |
| enumy PG | TEXT + CHECK z introspekcji | Rzuty `::organization_kind` itp. translator usuwa. |

CHECK-i z wyrażeniami regularnymi PG są tłumaczone na `GLOB`
(konwerter w generatorze). Dwa CHECK-i tablicowe pominięte, bo SQLite
nie pozwala na podzapytania w CHECK — walidacja żyje w warstwie
aplikacji (jak dotąd): `api_keys.scopes` (operator `&&`) i
`mandates.actions` (operator `<@`). Pominięty jest też indeks GIN FTS
na `memory_records` — wyszukiwanie pamięci używa gałęzi `ilike`
(zmiana wspólna dla obu backendów, `src/server/memory/service.ts`).

## 3. Translator dialektu — zakres

Obsługiwane: placeholdery `$n`→`?` (kolejność i powtórzenia), rzutowania
świadome typu (`::date`→`date()`, `::int`→`CAST … AS INTEGER`,
`::text`→`CAST … AS TEXT`, `::jsonb`/`::uuid`/enumy→usuwane,
`(…)::interval` po `+`/`-`→`datetime(lewy, '±' || expr)`),
`now()`/`current_timestamp`→ISO UTC, przedziały literałowe i budowane
(`interval '…'`; `milliseconds` przeliczane na ułamki sekund — SQLite
nie zna tej jednostki w modyfikatorach), `date_trunc`, `extract`
(epoch→`unixepoch(…, 'subsec')`, pola→`strftime`), `to_char` (formaty
używane w kodzie), `filter (where …)`→`case when` dla
count/sum/avg/min/max, `= any($n)`→`in` z tokenem tablicowym rozwijanym
przy wiązaniu, `any(kolumna)`→`exists(json_each)`, `ilike`→`like`,
usuwanie `for update [of …] [skip locked]`, `true/false`→`1/0` (poza
`IS TRUE/FALSE`), `greatest/least`→`max/min`, agregaty JSON
(`jsonb_agg/json_agg/array_agg`→`json_group_array`,
`jsonb_build_object`→`json_object`, `jsonb_array_elements`→`json_each`,
`string_agg`→`group_concat`), `<> all($n::typ[])`→`not in`.
Poza zakresem (rzuca `DialectError`, miejsca przepisane ręcznie):
`distinct on`, `lateral`, `update … from`, alias tabeli w `update`,
`pg_*`, `set_config`, `pg_stat_activity` (te trzy ostatnie obsługuje
adapter na poziomie polecenia), fraza `at time zone` (usuwana jako
przybliżenie — znane miejsca z logiką warszawską przepisane na
liczenie granic w JS, patrz §5).

## 4. Transakcje — model D1 i mapa przepływów

D1 nie ma transakcji interaktywnych. Adapter realizuje kontrakt `pg`
tak (plik `src/server/db/d1pool.ts`):

1. **Serializacja mutexem.** Jeden mutex na bazę serializuje wszystkie
   transakcje i zapytania puli. To zastępuje semantycznie
   `SELECT … FOR UPDATE` (klauzula jest usuwana przez translator) oraz
   advisory locki transakcyjne. Koszt: brak równoległych zapisów —
   D1 i tak ma jednego piszącego.
2. **Atomowy batch dla INSERT-ów.** W transakcji INSERT-y bez
   `RETURNING` są buforowane i przy `commit` wykonywane **jednym
   atomowym `batch()` D1** — wszystko albo nic. Odczyty w transakcji
   najpierw opróżniają bufor (read-your-writes).
3. **Zapisy natychmiastowe (eager).** `UPDATE`/`DELETE` oraz
   `INSERT … RETURNING` wykonują się od razu (transakcja oznaczona
   jako „tainted”); `rollback` ich nie cofa i adapter to jawnie
   loguje. Integralność tych przepływów trzymają — jak na PG —
   ograniczenia UNIQUE, warunki w SQL i pętle retry po 23505
   (wzorzec numeracji faktur w `src/server/invoices.ts` działa bez
   zmian: mutex + advisory lock emulowany + retry).
4. **Advisory locki.** `pg_advisory_xact_lock` — no-op pod mutexem
   (transakcja i tak jest wyłączna). `pg_try_advisory_lock` zwraca
   `true`, gdy mutex jest wolny, i trzyma go do `pg_advisory_unlock`
   (wzorzec schedulera: jeden przebieg naraz). `set_config(
   'app.organization_id', …)` zapisuje kontekst na kliencie.
5. **Błędy.** Naruszenia UNIQUE/FK/CHECK/NOT NULL mapowane na kody
   PG 23505/23503/23514/23502 — istniejące `isUniqueViolation` i
   gałęzie retry działają bez zmian.

Mapa przepływów (generowana: `node scripts/classify-d1-txn.mjs`;
239 miejsc `pool.connect()` w 75 plikach):

- **mutex + atomowy batch przy commicie** — czyste transakcje
  insertowe: `api/integrations/ksef/connect`, `agents/experiences`,
  `financing`, `reports`.
- **mutex + zapisy natychmiastowe (eager)** — pozostałe transakcje
  z UPDATE/DELETE lub INSERT…RETURNING, w tym wszystkie przepływy
  pieniężne: `invoices` (numeracja: mutex + retry po UNIQUE),
  `accounting` (księgowania), `billing` (webhooki Stripe — idempotencja
  po kluczach zdarzeń i UNIQUE), `autonomy` (decyzje PCAFE —
  idempotentne po kluczach operacji), `banking`, `payroll`, `tax`,
  `auth/*`, `crm`, `inventory`, `vehicles`, `cases`, `onboarding`.
  Podwójne księgowanie/wypłata jest niemożliwe konstrukcyjnie tam,
  gdzie było niemożliwe na PG: te same ograniczenia UNIQUE istnieją
  w schemacie D1 (816 indeksów, w tym wszystkie unikalne), a zapisy
  są serializowane mutexem zamiast blokad wierszy.
- **odczyt / brak jawnej transakcji** — `backup`, `operator/reaper`,
  `personal-tax`, `personal-zus`, `scheduler` (status), `warehouse`.

Pełna tabela per plik: wyjście `scripts/classify-d1-txn.mjs`.

## 5. Ręczne przepisania miejsc wywołań (przenośne PG + D1)

- `distinct on` → `row_number()`: `scout-legal` (kursy FX),
  `scheduler` (ostatnie przebiegi), `team` (przebiegi agentów).
- `lateral` → tabela pochodna z `group by`: `crm` (wpłaty do faktur),
  `controlling` ×2 (należności/zobowiązania; `coalesce(paid, 0)`
  jawnie, bo join daje NULL zamiast 0 z laterala).
- `crm.mergeCounterparties`: tagi łączone w JS (unia zbiorów);
  UPDATE scalający przepisany z `UPDATE … FROM` na podzapytania
  skalarne bez aliasu celu.
- `accounting.listJournalEntries`, `sales.listPriceLists`:
  `json_agg + filter` → podzapytania skorelowane z
  `json_group_array`/`json_object` działa na obu backendach przez
  translator; usunięte zbędne `group by`.
- Strefa Europe/Warsaw liczona w JS zamiast `at time zone`:
  `team` (początek tygodnia), `officePackage` (granice miesiąca),
  `scaling` (`warsawDayBoundsIso`) — funkcje z `domain/scheduler.ts`.
- `security/idempotency`: próg przejęcia roszczenia liczony w JS
  (parametr ISO) zamiast `now() - ($n * interval …)`.
- `monitoring`: na D1 `db_connections = null` zamiast podzapytania
  z `pg_stat_activity` (konsument i tak podstawia 0).
- `privacy/exportPackage`: agregat podpisujących zależny od backendu
  (`jsonb_agg … - 'phone'` na PG; `json_group_array(json_remove(…))`
  na D1).

## 6. Jawne różnice i ograniczenia D1 (konsekwencje produkcyjne)

- **Limity D1:** maks. 100 parametrów na zapytanie, 1000 zapytań na
  wywołanie Workera, baza do 10 GB (plan Paid), jeden piszący.
  Długie zadania wsadowe (importy, przeliczenia roczne) muszą
  dzielić pracę na wywołania — kolejka OPERATORA w bazie już tak
  działa (zadania po sztuce, statusy w tabelach).
- **Precyzja czasu:** modyfikatory `datetime()` zwracają sekundową
  precyzję w tekście; progi TTL/„stale” liczone co do sekundy
  (wcześniej milisekundy) — bez znaczenia dla reguł biznesowych,
  odnotowane dla porządku.
- **`extract(second …)`** bez części ułamkowej; `greatest/least`
  odwzorowane na `max/min` różnią się obsługą NULL (SQLite zwraca
  NULL przy dowolnym NULL, PG pomija NULL) — miejsca w kodzie
  opakowują argumenty w `coalesce`, zweryfikowane przeglądem korpusu.
- **Transakcje eager:** awaria w połowie transakcji z UPDATE/DELETE
  może zostawić część zapisów (jak autocommit) — PG cofa całość.
  Ochrona: serializacja mutexem, UNIQUE, idempotencja operacji
  i pętle retry; przepływy czysto insertowe mają pełną atomowość
  batcha. To jest główna, świadoma różnica semantyczna portu.
- **Brak FTS** dla pamięci (gałąź `ilike` zamiast `tsvector`) —
  wolniejsze wyszukiwanie pełnotekstowe przy dużych wolumenach.
- **Dwa pominięte CHECK-i tablicowe** (§2) — walidacja w aplikacji.
- Seed produkcyjny: **brak** — bazę tworzy sam schemat; konta i
  organizacje powstają wyłącznie przez rejestrację (zero kont
  szkoleniowych/demo, decyzja właściciela).

## 7. Weryfikacja (2026-12-15)

- Schemat: baseline wykonuje się w całości na SQLite; runner
  migracji idempotentny (drugi przebieg = „aktualne”).
- `tests/d1-adapter.test.ts`: 16/16 — translator, wierność typów,
  atomowość batcha, advisory try-lock, pętla retry numeracji.
- `tests/services-d1.test.ts` (bramka `SALDO_D1_SERVICE_TEST=1`):
  5/5 — odpowiednik scenariuszy services-db na D1: budżet co do
  grosza, plan kont (seed idempotentny, duplikat odrzucony),
  numeracja faktur sekwencyjnie i współbieżnie bez duplikatów,
  scalanie kontrahentów z unią tagów, scheduler + zespół po
  przepisaniach.
- Pełna suita jednostkowa (backend PG, regresja): 1031 testów,
  0 błędów (przed portem: 1005 testów, 0 błędów; +26 testów portu).
- Przegląd korpusu: translator przepuszczony przez 2702 ciągi SQL
  z `src/` — po przepisaniach z §5 nie zostaje żadna konstrukcja
  spoza zakresu poza fragmentami składanymi w JS (szum ekstrakcji)
  i klasami obsługiwanymi przez adapter (advisory, set_config).
