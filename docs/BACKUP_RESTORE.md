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
