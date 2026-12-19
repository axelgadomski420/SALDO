# SALDO — magazyn S3, kopie zapasowe i odtwarzanie (P0-3, P0-4)

Runbook operacyjny. Zasada nadrzędna: **backup, którego odtworzenia nie
przetestowano, nie istnieje.** Procedura testu odtworzenia jest na końcu
tego dokumentu i ma być wykonywana co kwartał oraz po każdej zmianie
infrastruktury.

## Magazyn dokumentów (P0-4)

Dokumenty (Evidence ID, deduplikacja po SHA-256) leżą za interfejsem
`DocumentStorage` (`src/server/documents/storage.ts`). Dwa adaptery:

| Backend | Kiedy | Konfiguracja |
|---|---|---|
| `local` (domyślny) | dev, staging jednowęzłowy | `DOCUMENT_STORAGE_DIR` |
| `s3` | produkcja | `STORAGE_BACKEND=s3` + `S3_*` |

Wybór `s3` przy niekompletnej konfiguracji to **jawny błąd startu**
z listą brakujących zmiennych — nigdy cichy fallback na dysk lokalny,
który zniknąłby przy redeployu.

Klient S3 (`src/server/storage/s3.ts`) jest własną, wąską implementacją
SigV4 (put/get/head/delete/list/presign) zamiast oficjalnego AWS SDK:
SALDO potrzebuje sześciu operacji przeciw dowolnemu endpointowi
S3-compatible (AWS, MinIO, Cloudflare R2, Hetzner), a SDK dokładałby
dziesiątki pakietów do celowo małego drzewa zależności. Podpis jest
zweryfikowany oficjalnym wektorem testowym AWS i niezależnym fake'iem
protokołu w testach (`tests/helpers/fake-s3.mjs`), który przelicza
podpisy po stronie serwera.

Właściwości:

- klucze tenant-scoped i content-addressed
  (`organizations/<org>/documents/<ab>/<sha256>.<ext>`), traversal
  odrzucany na obu adapterach;
- upload wysyła `x-amz-checksum-sha256` (serwer odrzuca uszkodzone
  bajty) i `x-amz-meta-sha256`; **każdy odczyt weryfikuje checksum**
  i odmawia użycia uszkodzonego obiektu;
- presigned URL tylko do pobrania jednego dokumentu, TTL przycinany
  do maks. 15 minut;
- `S3_FORCE_PATH_STYLE=true` dla MinIO i większości dostawców non-AWS
  (domyślnie włączone, gdy ustawiono `S3_ENDPOINT`);
- `S3_PREFIX` pozwala trzymać kilka środowisk w jednym buckecie.

### Wymagania dla bucketu produkcyjnego (decyzja właściciela)

Kod jest gotowy; prawdziwy bucket podłącza właściciel. Bucket ma mieć:

- region UE, szyfrowanie w spoczynku (SSE-S3/SSE-KMS),
- **wersjonowanie obiektów włączone** (ochrona przed nadpisaniem
  i przypadkowym usunięciem dokumentów),
- blokadę publicznego dostępu, osobne poświadczenia tylko dla SALDO
  (least privilege: jeden bucket, bez uprawnień administracyjnych),
- opcjonalnie replikację do drugiego regionu/dostawcy — to jest
  strategia backupu dokumentów: wersjonowanie + replikacja, a nie
  kopiowanie plików skryptem.

### Migracja istniejących plików lokalnych do S3

```bash
S3_BUCKET=… S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… \
DOCUMENT_STORAGE_DIR=.data/documents \
node scripts/migrate-documents-to-s3.mjs --dry-run   # najpierw raport
node scripts/migrate-documents-to-s3.mjs             # właściwa migracja
```

Skrypt jest idempotentny (obiekty z zgodnym checksumem pomija),
weryfikuje SHA-256 przed i po zapisie, nie usuwa plików lokalnych.
Po migracji: `STORAGE_BACKEND=s3`, restart, weryfikacja dokumentów
w aplikacji, dopiero potem usunięcie lokalnego katalogu.

## Backup bazy danych (P0-3)

`pg_dump` w formacie custom (skompresowanym) → opcjonalne szyfrowanie
klienta AES-256-GCM → magazyn backupów (osobny bucket albo prefiks)
wraz z manifestem JSON (checksumy archiwum i obiektu, wersja migracji
schematu, liczba tabel, czas, trigger) → pruning retencji
grandfather-father-son: dzienne 7, tygodniowe 4, miesięczne 6
(`BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY`). Najnowsza kopia jest
zachowywana zawsze, nawet przy zerowej polityce.

Trzy drogi uruchomienia, jeden mechanizm (`src/server/backup/service.ts`):

1. harmonogram OPERATORA: zadanie `backup-database` (daily, np. 02:00)
   z PCAFE-lite i doświadczeniem `operator_outcome`;
2. cron zewnętrzny: `POST /api/cron/backup` z `CRON_SECRET`;
3. ręcznie: `npm run backup` (`scripts/backup.mjs`).

Każdy przebieg zapisuje się w tabeli `backup_runs`; Daily Briefing
alertuje, gdy ostatni backup się nie powiódł, nie istnieje albo ma
ponad 26 godzin. Zadanie `verify-storage` OPERATORA próbkuje dokumenty
organizacji i porównuje checksumy magazynu z bazą.

Konfiguracja:

| Zmienna | Znaczenie |
|---|---|
| `BACKUP_TARGET` | `s3` albo `local`; domyślnie S3, gdy skonfigurowano bucket, inaczej katalog lokalny (tylko dev/staging — wynik zawsze nazywa cel) |
| `BACKUP_S3_BUCKET` / `BACKUP_S3_PREFIX` | bucket/prefiks backupów; poświadczenia dziedziczą z `S3_*`, gdy nie podano `BACKUP_S3_*` |
| `BACKUP_LOCAL_DIR` | katalog dla celu lokalnego (domyślnie `.data/backups`) |
| `BACKUP_ENCRYPTION_KEY` | 32 bajty base64; szyfrowanie klienta AES-256-GCM |
| `PG_DUMP_PATH` / `PG_RESTORE_PATH` | ścieżki binarek, gdy nie ma ich w PATH |

Wymaganie środowiskowe: `postgresql-client` (`pg_dump`/`pg_restore`)
w wersji **nie starszej niż serwer** w obrazie aplikacji. Brak binarki
to jawny błąd `blocked`, nie cicha porażka.

## Backup bazy D1 (produkcja Workers)

Produkcja SALDO działa na Cloudflare D1 (`SALDO_DB_BACKEND=d1`) i nie
ma ani `DATABASE_URL`, ani binarki `pg_dump` — ścieżka PostgreSQL jest
tam niedostępna. Dla backendu D1 `runDatabaseBackup` wykonuje zamiast
tego **eksport logiczny przez adapter D1Pool** (ten sam kontrakt
wyniku, manifestu, retencji i zapisu do `backup_runs`; scheduler
i `POST /api/cron/backup` działają bez zmian i bez `DATABASE_URL`):

- wykrywanie backendu: `SALDO_DB_BACKEND=d1` albo sam pool będący
  adapterem D1 (jak `getPool()` w `src/server/db.ts`); brak
  `DATABASE_URL` bez adaptera D1 nadal jest twardym błędem `blocked`;
- format archiwum `saldo-d1-sql-v1` (manifest: `dumpFormat:
  "sqlite-sql"`, `databaseName: "saldo-d1"` albo
  `BACKUP_D1_DATABASE_NAME`): jeden plik SQL — nagłówek z metadanymi
  (czas, wersja migracji z `saldo_d1_migrations`, liczba tabel
  i wierszy), `PRAGMA foreign_keys=OFF`, definicje tabel
  z `sqlite_master` + wiersze jako `INSERT` (stronicowanie po `rowid`,
  paczki po 500), na końcu definicje indeksów/widoków/wyzwalaczy
  i `PRAGMA foreign_keys=ON`;
- pomijane są tabele wewnętrzne `sqlite_%` i stagingowe `deploy_*`;
- wartości pochodzą z surowego odczytu D1 (`D1Pool.rawAll` — bez
  translatora dialektu i rzutowania typów pg), a literały są
  escapowane wg składni SQLite (tekst `''`, blob `X'…'`, NULL, liczby);
- dalej wspólna ścieżka: opcjonalne szyfrowanie AES-256-GCM
  (`BACKUP_ENCRYPTION_KEY`), zapis dump+manifest do celu
  (`BACKUP_S3_*`/R2, m.in. bucket `saldo-backups`), weryfikacja `head`,
  retencja GFS, `backup_runs` status `done`.

Limity i ryzyka (nazwane wprost):

- **limit wierszy na tabelę: 500 000** (`BACKUP_D1_MAX_ROWS_PER_TABLE`)
  — przekroczenie przerywa backup uczciwym błędem `blocked`; eksport
  trzyma cały dump w pamięci, więc przy dużych tabelach docelowo
  potrzebny jest eksport strumieniowy albo natywny eksport D1;
- eksport nie jest objęty jedną transakcją: jest spójny per tabela,
  a nie globalnie (D1 serializuje zapisy jednym pisarzem, więc okno
  niespójności jest wąskie, ale istnieje);
- odtworzenie nie jest atomowe — błąd w połowie zostawia bazę
  częściowo odtworzoną; dlatego odtwarza się zawsze na świeżą bazę
  i dopiero zweryfikowaną przełącza.

### Odtwarzanie backupu D1

Lokalnie / na bazę testową:

```bash
node scripts/restore-d1.mjs \
  --dump database/2026/12/19/saldo-….dump \
  --local /tmp/saldo-restore.sqlite
```

Skrypt odszyfrowuje obiekt kluczem `BACKUP_ENCRYPTION_KEY`, gdy plik
ma magię `SALDOBK1`, odmawia zapisu na niepustą bazę bez `--force`,
aplikuje instrukcje przez adapter D1Pool (`restoreD1Backup`)
i wypisuje liczby wierszy per tabela do porównania z raportem backupu.

Na produkcyjne D1: utwórz NOWĄ bazę D1, wgraj ten sam plik SQL przez
`wrangler d1 execute <baza> --remote --file <plik.sql>`, porównaj
liczby tabel i wierszy (m.in. `users`, `organizations`, `documents`)
z manifestem i raportem, dopiero potem przepnij binding `DB`
w `wrangler.jsonc` na nową bazę. Starej bazy nie kasuj do końca
retencji.

Test odtworzenia D1 jest częścią suite (`tests/backup-d1.test.ts`):
buduje bazę z migracji `db/d1`, wykonuje backup do celu lokalnego,
odtwarza do świeżej bazy i porównuje liczbę tabel, liczby wierszy per
tabela oraz checksumy zawartości wybranych tabel.

### Klucz szyfrowania backupów

`BACKUP_ENCRYPTION_KEY` żyje wyłącznie w menedżerze sekretów operatora,
**poza** bucketem backupów i poza bazą. Utrata klucza = utrata
zaszyfrowanych kopii; rotacja klucza oznacza, że stare kopie wymagają
starego klucza do końca retencji — trzymaj poprzednie klucze w
menedżerze sekretów z datą wycofania. Szyfrowanie klienta jest
opcjonalne, gdy bucket ma SSE-KMS i ścisłą kontrolę dostępu, ale
zalecane: kopia bazy zawiera dane finansowe wszystkich klientów.

## Odtwarzanie

```bash
node scripts/restore.mjs \
  --manifest database/2026/12/12/saldo-….manifest.json \
  --target-url postgres://…/saldo_restore \
  --confirm-database saldo_restore
```

Bramki bezpieczeństwa (wszystkie twarde):

- `--confirm-database` musi nazwać bazę docelową dokładnie;
- odtworzenie na bazę z `DATABASE_URL` (produkcyjną) wymaga dodatkowo
  `--allow-production`;
- niepusta baza docelowa wymaga `--force-overwrite`;
- checksum obiektu i archiwum weryfikowane względem manifestu przed
  `pg_restore`; niezgodność wstrzymuje odtworzenie;
- po odtworzeniu skrypt raportuje wersję migracji i liczby
  organizacji/dokumentów/użytkowników; potem `npm run db:migrate`
  dociąga nowsze migracje.

### Procedura incydentu (utrata/uszkodzenie bazy produkcyjnej)

1. Zatrzymaj ruch zapisu (tryb konserwacji / wyłącz instancje).
2. Ustal punkt odtworzenia: najnowszy manifest w buckecie backupów
   (albo PITR hostingu zarządzanego — patrz niżej).
3. Odtwórz **najpierw na osobną bazę** i zweryfikuj (migracje, liczby,
   smoke aplikacji). Dopiero zweryfikowana kopia idzie na produkcję.
4. Odtworzenie produkcyjne: `--allow-production --force-overwrite`
   z potwierdzeniem nazwy bazy; zapisz decyzję i czas w audycie
   operacyjnym poza SALDO.
5. Po starcie: `db:migrate`, zadanie `verify-storage`, sprawdzenie
   briefingu i alertu backupu, komunikat do klientów o oknie utraty
   danych (RPO).

### RPO / RTO i PITR

- Backup dzienny daje RPO do 24 h. To za mało dla danych finansowych
  klientów na produkcji: **zarządzany PostgreSQL z PITR (point-in-time
  recovery) jest wymogiem wyboru hostingu** (docs/PRODUCTION_PLAN.md),
  a backup SALDO jest niezależną, przenośną kopią poza dostawcą bazy
  (ochrona przed błędem dostawcy, usunięciem konta, ransomware).
- RTO docelowe: odtworzenie na osobną bazę i przełączenie w ≤ 2 h
  dla bazy do kilku GB; mierzone przy teście kwartalnym.

### Test odtworzenia (kwartalny)

1. `npm run backup` na produkcji (albo pobierz najnowszy manifest).
2. Odtwórz na świeżą bazę testową komendą powyżej.
3. Zweryfikuj: wersja migracji, liczby organizacji/dokumentów,
   logowanie testowego użytkownika, otwarcie dokumentu (checksum),
   briefing.
4. Zapisz datę, czas odtworzenia i wynik w rejestrze operacyjnym.
   Niepowodzenie testu = incydent P1 do naprawy przed kolejnym
   wdrożeniem.
