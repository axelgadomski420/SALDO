# SALDO Operations: scheduler i monitoring (P0-12, P0-7)

## Scheduler zunifikowany

Jeden rejestr zadań systemowych (`src/domain/scheduler.ts`), jeden
dispatcher. Zewnętrzny harmonogram albo worker wywołuje co minutę:

```
POST /api/cron/dispatch
Authorization: Bearer $CRON_SECRET
```

Bez `CRON_SECRET` endpoint odpowiada 503 — SALDO nie udaje, że w
serverless harmonogram działa sam. Stare endpointy `/api/cron/briefings`,
`/api/cron/reports`, `/api/cron/operator`, `/api/cron/backup` zostają jako
kompatybilne ręczne wywołania tych samych, idempotentnych przebiegów.

| Zadanie | Harmonogram (Europe/Warsaw) | Pominięte sloty | Limit |
|---|---|---|---|
| `operator-due` | co 5 min | skip (kolejka OPERATORA nie ginie) | 240 s |
| `briefings` | co 15 min | run-once-late | 600 s |
| `monthly-reports` | codziennie 06:20 | run-once-late | 900 s |
| `backup` | codziennie 02:30 | run-once-late | 1800 s |
| `privacy-purge` | co 60 min | run-once-late | 900 s |
| `forecast-evaluation` | codziennie 03:20 | run-once-late | 600 s |
| `ai-catalog-refresh` | codziennie 04:10, tylko z `OPENROUTER_API_KEY` | skip | 300 s |

Semantyka slotów:

- Każdy slot wykonuje się **najwyżej raz**: unikalny klucz
  `(job_id, slot_at)` w `job_runs` + blokada advisory per zadanie.
  Dwóch dispatcherów (cron + worker) nie wykona tego samego slotu.
- **run-once-late**: po przestoju najnowszy pominięty slot wykonuje się
  raz, starsze zapisywane są jako `skipped` z powodem.
- **skip**: slot starszy niż 180 s jest pomijany (praca kolejki
  OPERATORA persystuje sama; katalog AI odświeży się następnego dnia).
- Przebieg porzucony przez przerwany dispatcher jest oznaczany `failed`
  przez kolejny dispatch po przekroczeniu limitu czasu zadania.
- Handler przekraczający limit jest zapisywany jako `failed` (timeout);
  handlery są idempotentne, więc ewentualne dokończenie w tle nie
  podwaja efektów.
- Pierwszy dispatch w historii wykonuje tylko bieżący slot — czas przed
  wdrożeniem schedulera nie jest „zaległą pracą".

Dispatcher zwraca HTTP 500, gdy którekolwiek zadanie się nie powiodło —
zewnętrzny monitor crona widzi porażkę bez parsowania body.

### Wariant A: cron zewnętrzny (zalecany na serverless)

Cron systemowy / systemd timer na dowolnym hoście:

```cron
* * * * * curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://app.example.com/api/cron/dispatch >/dev/null
```

systemd: `saldo-dispatch.service` (Type=oneshot, ExecStart=curl jak wyżej,
EnvironmentFile z sekretem) + `saldo-dispatch.timer`
(`OnCalendar=minutely`, `Persistent=true` — nadrabianie po restarcie
hosta; sloty i tak rozstrzyga dispatcher).

Vercel Cron (`vercel.json`): ścieżka `/api/cron/dispatch`, harmonogram
`* * * * *`; Vercel wysyła `Authorization: Bearer $CRON_SECRET`
automatycznie, gdy zmienna jest ustawiona. Uwaga: plany Vercel mogą
ograniczać częstość crona — przy rzadszym wywołaniu zadania `skip`
będą pomijane, a `run-once-late` nadrobią się przy kolejnym wywołaniu;
briefingi i tak sprawdzają godzinę organizacji, więc wywołanie co
15 min wystarcza funkcjonalnie, ale kolejka OPERATORA reaguje wolniej.

### Wariant B: worker

`npm run worker` (`scripts/worker.mjs`) — długodziałający proces dla
hostingów z workerem (Railway, Render, Fly, VPS). Wymaga `CRON_SECRET`
i `APP_BASE_URL`, interwał `WORKER_INTERVAL_SECONDS` (domyślnie 60).
Graceful shutdown na SIGTERM/SIGINT. Kilka workerów naraz jest
bezpieczne (blokady + idempotencja slotów).

### Panel i ręczne uruchomienie

`/settings/system` — wyłącznie administratorzy platformy z allowlisty
`PLATFORM_ADMIN_EMAILS` (e-maile po przecinku). Bez allowlisty nikt,
w tym owner organizacji, nie widzi stanu platformy. Panel pokazuje
zadania, następne sloty, historię przebiegów, alerty, stan monitoringu
i komponentów health; pozwala uruchomić zadanie ręcznie i wysłać alert
testowy.

## Monitoring

### Błędy: Sentry (kompatybilny envelope)

`SENTRY_DSN` włącza raportowanie nieobsłużonych błędów żądań i zadań
schedulera. Własny lekki klient protokołu envelope zamiast oficjalnego
SDK: SALDO potrzebuje jednej operacji (capture exception), a SDK wnosi
duże drzewo zależności i własną instrumentację. Raporty są scrubowane
(klucze sekretopodobne wycinane, sekrety w treści komunikatów
redagowane, bez body żądań i danych finansowych). `SENTRY_SAMPLE_RATE`
(0–1, domyślnie 1), `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` opcjonalnie.
Bez DSN kanał jest jawnie `not_configured` w panelu — logi JSON i alerty
działają dalej. Konto Sentry (lub kompatybilnego, np. GlitchTip)
zakłada właściciel; region UE zalecany.

### Metryki: Prometheus

`GET /api/metrics` z `Authorization: Bearer $METRICS_TOKEN`. Bez tokenu
503, z błędnym 401 — dane operacyjne nigdy nie są publiczne. Serie:
`saldo_http_requests_total`, `saldo_http_errors_total`,
`saldo_http_request_duration_seconds_*`, `saldo_database_up`,
`saldo_database_connections`, `saldo_backup_age_seconds`,
`saldo_operator_tasks{status}`, `saldo_scheduler_job_runs_total`,
`saldo_scheduler_job_duration_ms_avg`,
`saldo_scheduler_last_run_age_seconds`, uptime i RSS procesu. Liczniki
HTTP są per-instancja (scrape każdej instancji); gauge z bazy są
autorytatywne między instancjami.

### Alerty

Kanały: webhook generyczny (`ALERT_WEBHOOK_URL`, JSON) i e-mail
(`ALERT_EMAIL_TO` + SMTP). Wyzwalacze: zadanie schedulera failed, backup
stale/failed, zadania OPERATORA w dead-letter (ostatnia godzina).
Deduplikacja po kluczu + cooldown 60 min; każde zdarzenie (także
wyciszone) zapisywane w `alert_events` ze statusem kanałów
(`sent`/`failed`/`not_configured`/`suppressed`). Alert testowy z panelu
omija cooldown. Brak kanałów = jawny status w panelu, nigdy udawana
dostawa.

### Health

`GET /api/health` — komponenty: baza, migracje (wersja vs build),
storage, scheduler (wiek ostatniego przebiegu, limit 20 min), backup
(wiek kopii, limit 26 h). HTTP 503 tylko gdy instancja nie może
obsługiwać (baza/storage down); `degraded` zwraca 200 ze statusem w
body, żeby load balancer nie wyrzucał działającej instancji za stary
backup. Monitor uptime powinien alertować na `status != "ok"` w body
oraz na brak odpowiedzi. `GET /api/health/live` — sama żywotność
procesu.

## SLO docelowe (pilot)

- Dostępność API: 99,5% miesięcznie (health `down`).
- Dispatcher wywoływany co minutę; wiek ostatniego przebiegu < 20 min.
- Backup: kopia młodsza niż 26 h; test odtworzenia kwartalnie
  (docs/BACKUP_RESTORE.md).
- Alert o failed zadaniu/backupie w < 5 min od zdarzenia (cooldown
  60 min na powtórki tego samego klucza).
- Błędy 5xx: alert przy >1% żądań w 15 min (reguła w Prometheus/Sentry
  po stronie właściciela).

## Procedury incydentów

1. **Health degraded: scheduler** — sprawdź, czy cron/worker działa
   (logi hostingu, `worker_dispatch_failed`), wywołaj dispatch ręcznie
   z panelu/curla; sloty nadrobią się wg polityki.
2. **Zadanie failed** — panel `/settings/system` pokazuje błąd;
   popraw przyczynę (konfiguracja integracji, baza), uruchom ręcznie.
   Backup failed: docs/BACKUP_RESTORE.md.
3. **Backup stale** — jak wyżej; nie kasuj starych kopii ręcznie,
   retencja robi to po udanym backupie.
4. **Dead-letter OPERATORA** — `/operator` pokazuje powód per zadanie;
   zadania `blocked` zwykle oznaczają brak konfiguracji integracji.
5. **Baza down** — health 503; procedura hostingu zarządzanego
   (PITR/failover), potem weryfikacja migracji (`db:migrate:status`)
   i dispatch ręczny.
6. **Brak alertów mimo awarii** — panel pokazuje status kanałów;
   wyślij alert testowy; sprawdź `alert_events` (suppressed = cooldown).

## Do skonfigurowania przez właściciela

Konto Sentry/GlitchTip (DSN), endpoint webhooka alertów lub skrzynka
`ALERT_EMAIL_TO`, `METRICS_TOKEN` + Prometheus/Grafana (albo usługa
metryk hostingu), zewnętrzny monitor uptime na `/api/health`,
`PLATFORM_ADMIN_EMAILS`, harmonogram crona albo worker na hostingu.
