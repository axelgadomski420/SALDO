# PROGRESS — naprawa health SALDO (2026-12-22, od ~07:50 CET)

Zadanie: diagnoza i naprawa produkcyjnego /api/health (przejście degraded → down odnotowane przez monitoring 07:46).

## Krok 0 — kontrola kolizji (07:50)
- Proces `deploy_via_connector.py` (PID 7618, od 06:25) działa z katalogu `~/workspace/legal` — to deploy LEGAL, nie SALDO. Nie dotyczy workera SALDO.
- Finishery stagingu SALDO (`finish_chunks.py`) NIE działają już.
- **Kluczowe odkrycie:** `~/workspace/saldo-deploy/put_worker_resume.log` (06:21) = `{"ok": true, "chunks": 82, "workerBytes": 27375302, "subdomain": true}` — inny wątek DOKOŃCZYŁ deploy Wyglądu 3 (bundle commitu 39bfd12) i wykonał PUT workera SALDO dziś ~06:21. Produkcja NIE jest już na starym kodzie — jest na kodzie 39bfd12.
- `/tmp/saldo_verify.js` (06:22) — skrypt weryfikacyjny tamtego wątku (health + look3 na saldo.axui.pl).
- Wniosek: awaria "down" dotyczy NOWEGO kodu (39bfd12). Żaden deploy SALDO nie jest w tej chwili w toku — można diagnozować; ewentualny ponowny PUT tylko po ustaleniu przyczyny.

## Krok 1 — implementacja /api/health w kodzie 39bfd12 (07:55)
- `src/app/api/health/route.ts`: anonimowy wywołujący dostaje tylko `{service, status}` (W-9) — brak szczegółów w odpowiedzi 503 to ZAMIERZONE, nie objaw.
- `src/server/health.ts` `checkReadiness`: status ogólny `down` ⟺ komponent `database` = down ALBO `storage` = down. Pozostałe (scheduler/backup/queue/detection/migrations) dają co najwyżej `degraded`.
- Storage: `STORAGE_BACKEND=s3` + brak `S3_BUCKET` → storage down. Baza: `getPool()` przy `SALDO_DB_BACKEND=d1` wymaga bindingu D1 `DB`; brak bindingu → pool null → database down.
- Diff health.ts między starym kodem prod (6d63686) a 39bfd12: tylko komponent detection (degraded) — logika `down` bez zmian. Przyczyna musiała przyjść z deployem (konfiguracja), nie z kodem health.

## Krok 2 — weryfikacja na żywo (07:58–08:05) — PRZYCZYNA ZNALEZIONA
- Bindingi workera `saldo` (GET settings przez konektor Cloudflare): D1 `DB` obecny, `SALDO_DB_BACKEND=d1` obecny, **wszystkie 18 sekretów obecnych** (sekrety przetrwały PUT).
- **BRAK bindingów: `S3_BUCKET`, `S3_ENDPOINT`, `BACKUP_TARGET`, `BACKUP_S3_BUCKET`** — to były zmienne plain_text; PUT z 06:21 (`put_worker.py`) wysłał listę bindingów bez nich, a lista plain_text po PUT = dokładnie lista z `put_worker.py` (10 pozycji). Zmienne jawne są przy PUT zastępowane w całości → 4 zmienne wyparowały.
- Skutek: `STORAGE_BACKEND=s3` (jest) + brak `S3_BUCKET` → storage=down → health=down (503). Przed deployem health był degraded, bo S3_BUCKET istniał.
- Wartości docelowe z `docs/CLOUDFLARE_DEPLOY.md` (sekwencja 2026-12-15): `S3_BUCKET=saldo-documents`, `S3_ENDPOINT=https://905d45c83393e29b74162929307dcee7.r2.cloudflarestorage.com`, `BACKUP_TARGET=s3`, `BACKUP_S3_BUCKET=saldo-backups`.
- D1 przez API: `saldo_d1_migrations` max=3 (≥ oczekiwane 2 w buildzie → ok), `job_runs` ostatni 2026-12-21T13:42Z (scheduler degraded — znany problem crona), `backup_runs` done = 0 (backup degraded — znany problem). Baza zdrowa; jedyny komponent `down` to storage.

## Krok 3 — naprawa (08:0x) — WYKONANA
- Pierwsza próba PATCH settings jako JSON: HTTP 415 (settings API wymaga multipart/form-data) — bez skutków ubocznych.
- Druga próba: PATCH settings z formularzem multipart (część `settings` = JSON z pełną listą bindingów: 32 dotychczasowe 1:1 + 4 nowe plain_text). Wynik: ok, dodano `S3_BUCKET`, `S3_ENDPOINT`, `BACKUP_TARGET`, `BACKUP_S3_BUCKET`; buckety `saldo-documents` i `saldo-backups` istnieją w R2; po PATCH bindingów 36, **sekrety nadal 18/18**. Skryptu workera nie ruszano; żaden sekret nie został zmieniony.

## Krok 4 — weryfikacja po naprawie (07:59–08:00)
- `GET https://saldo.axelgadomski.workers.dev/api/health` → **HTTP 200** `{"service":"saldo","status":"degraded"}`
- `GET https://saldo.axui.pl/api/health` → **HTTP 200** `{"service":"saldo","status":"degraded"}`
- `GET /api/health/live` → 200 `{"service":"saldo","status":"ok"}`; strona główna `/` → 200.
- Monitoring `node ~/workspace/nexora-health/check_health.mjs` (bieg 07:59:50): SALDO przejście **down → degraded** (kind: improved_partial, bez alertu), HTTP 200; reszta ekosystemu ok; overall degraded.
- Status `degraded` jest PRAWDZIWY i zgodny ze stanem sprzed deployu: scheduler bez przebiegu od 2026-12-21T13:42Z (worker `saldo-cron` nadal nie dispatchuje sam — przyczyna po stronie Cloudflare nieustalona, osobny temat) oraz brak ani jednej udanej kopii zapasowej w `backup_runs`. Baza D1 zdrowa (migracje v3), storage skonfigurowany.

## Zostało (poza zakresem tej naprawy)
1. `saldo-cron` nie dispatchuje — diagnoza workera cron (settings/logi + test bez ręcznych pobudzeń); dopiero to podniesie scheduler do ok.
2. Backup: po naprawie crona job backupu (kod D1-aware jest już na produkcji w bundlu 39bfd12) wykona pierwszą kopię do `saldo-backups`; BACKUP_TARGET/BACKUP_S3_BUCKET już przywrócone.
3. Deploy przyrostów po 39bfd12 (8b64669, 5eabee0, ff88235) — decyzja koordynatora/właściciela (historia git rozjechana — osobna decyzja).
4. Lekcja do procesu deployu: PUT workera musi zawierać PEŁNĄ listę bindingów plain_text (w tym S3_*/BACKUP_*) albo po PUT robić PATCH settings — inaczej zmienne jawne znikają (sekrety przetrwają, zmienne nie).
