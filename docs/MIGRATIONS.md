# Migracje bazy danych SALDO

Źródłem prawdy schematu są wersjonowane migracje w `db/migrations/`,
stosowane własnym runnerem `scripts/migrate.mjs`. Plik `db/schema.sql`
to wyłącznie snapshot poglądowy schematu po wszystkich migracjach —
nie stosuj go bezpośrednio na bazie z danymi. Po dodaniu migracji
zaktualizuj snapshot w tym samym commicie.

## Komendy

```bash
DATABASE_URL=postgres://… npm run db:migrate            # zastosuj oczekujące
DATABASE_URL=postgres://… npm run db:migrate -- --dry-run
DATABASE_URL=postgres://… npm run db:migrate:status     # applied / pending
DATABASE_URL=postgres://… npm run db:migrate:verify     # checksumy i historia
```

Baza utworzona przed systemem migracji (ze starego `db/schema.sql`,
tabele istnieją, brak historii) wymaga jednorazowego:

```bash
DATABASE_URL=postgres://… npm run db:migrate -- --baseline
```

`--baseline` oznacza migrację `0001` jako zastosowaną bez wykonywania
jej SQL i stosuje pozostałe migracje normalnie. Bez tej flagi runner
odmawia pracy na takiej bazie, zamiast zgadywać.

## Gwarancje runnera

- **Advisory lock** (`pg_advisory_lock`) — dwa równoległe wdrożenia nie
  zastosują migracji jednocześnie; drugi runner poczeka.
- **Transakcja per migracja** — błąd wycofuje całą migrację i nie
  zapisuje jej w historii. Wyjątek: plik zaczynający się od
  `-- saldo:no-transaction` (np. `CREATE INDEX CONCURRENTLY`) wykonuje
  się poza transakcją; taka migracja musi być idempotentna, bo jej
  częściowy efekt może zostać po błędzie.
- **Checksum sha256** każdego zastosowanego pliku w tabeli
  `schema_migrations (version, name, checksum, applied_at,
  execution_ms)`. Edycja zastosowanej migracji albo usunięcie jej pliku
  to twarda odmowa przy każdym kolejnym uruchomieniu — historię
  poprawia się wyłącznie nową migracją korygującą.
- **Dry-run** niczego nie zapisuje (nawet tabeli historii).

## Zasady pisania migracji

1. Nazwa `NNNN_krotka_nazwa.sql`, numer kolejny, nigdy nieużywany
   ponownie. Plik po zastosowaniu na jakimkolwiek środowisku z danymi
   jest zamrożony.
2. **Expand → migrate → contract** dla zmian łamiących kompatybilność
   ze starą wersją aplikacji (wdrożenie kroczące / rollback kodu):
   najpierw dodaj nową kolumnę/tabelę (expand), potem przenieś dane i
   przełącz kod (migrate), na końcu usuń starą strukturę w osobnej
   migracji (contract), gdy stara wersja kodu już nie działa.
3. Migracja nie może zakładać pustej bazy, chyba że to baseline.
   `alter table … add column` z `default`/backfillem dla dużych tabel
   planuj świadomie (blokady, czas).
4. Bez sekretów i danych klientów w plikach migracji. Dane startowe
   (seed) tylko jawnie oznaczone i idempotentne.
5. Każda migracja przechodzi e2e od zera (`docs/INTEGRATION_TEST.md`)
   oraz — przed produkcją — próbę na kopii bazy produkcyjnej.

## Wdrożenie i rollback

Kolejność: backup → `db:migrate:verify` → `db:migrate -- --dry-run` →
`db:migrate` → wdrożenie aplikacji → smoke (`/api/health` zwraca
wersję migracji). Rollback kodu jest bezpieczny tylko dla migracji
expand; contract zamyka drogę powrotu i wymaga osobnej decyzji.
Rollback schematu nie istnieje jako automat — cofnięcie zmiany to
nowa migracja korygująca albo odtworzenie z backupu.
