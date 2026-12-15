# SALDO na Cloudflare — ocena i instrukcja wdrożenia

Stan na 2026-12-14. Ceny i limity zweryfikowane w oficjalnej dokumentacji
Cloudflare (developers.cloudflare.com) w dniu audytu; przed zakupem sprawdź
ponownie, bo Cloudflare zmienia je kilka razy w roku.

## Werdykt: hybryda na start, Workers po adaptacji

Sam Cloudflare **nie wystarczy** do uruchomienia SALDO w obecnym kształcie
bez zmian w kodzie. Powody (dowody w kodzie):

| Element SALDO | Workers | Hybryda (CF + origin UE) |
|---|---|---|
| Next.js 15 SSR, 61 stron, 268 handlerów API | Możliwe przez OpenNext (`@opennextjs/cloudflare`, runtime Node.js), ale Free = **10 ms CPU/wywołanie** — za mało na SSR. Workers Paid: min. **5 USD/mies.**, 10 mln żądań i 30 mln ms CPU w cenie, domyślnie 30 s CPU/wywołanie, maks. 5 min | Działa bez zmian (`next start` na origin) |
| Pamięć | **128 MB na isolate** — ryzyko przy OCR/PDF (unpdf), eksportach RODO ZIP, raportach | Bez tego limitu |
| PostgreSQL | Cloudflare nie ma zarządzanego Postgresa; Hyperdrive to pooling/cache do **zewnętrznej** bazy (Neon, Supabase, własna w UE). Kod czyta `DATABASE_URL` i trzyma `pg.Pool` — trzeba podpiąć binding Hyperdrive | Baza w UE (Neon/Supabase/VPS), `DATABASE_URL` bez zmian |
| E-mail SMTP (nodemailer, 5 miejsc w kodzie) | Brak surowego TCP do serwerów SMTP w praktyce — trzeba przepisać na API dostawcy (np. Resend/Mailgun) | Działa bez zmian |
| Worker/scheduler (`scripts/worker.mjs`, pętla co minutę) | Brak długiego procesu; zastępuje go Cron Trigger wołający `/api/cron/dispatch` (gotowy `deploy/cloudflare/cron-worker.ts`) | Worker na origin albo Cron Trigger Cloudflare |
| Backup `pg_dump` (`child_process`) | Niemożliwe — backup robi dostawca bazy (PITR) albo origin | Bez zmian |
| Dokumenty (S3 SigV4) | R2 jest S3-compatible, działa przez obecny klient | R2 tak samo |
| Długie zadania agentów | CPU Paid do 5 min/wywołanie wystarcza większości; kolejka OPERATORA jest w bazie | Bez zmian |

**Rekomendacja:** wariant hybrydowy na staging i pilot — Cloudflare jako
DNS, TLS, WAF/rate limiting, R2 na dokumenty i backupy, Cron Trigger
harmonogramu; aplikacja i PostgreSQL na origin w UE (VPS/kontener +
zarządzany Postgres z PITR). Wariant Workers jako osobny etap adaptacji
(OpenNext + Hyperdrive + e-mail przez API), po smoke teście bundle'a
i pomiarze CPU na realnych ekranach.

## Co Cloudflare daje od razu (hybryda)

- DNS + TLS dla domeny, proxy ukrywający origin.
- WAF i rate limiting na brzegu (dodatkowo do limitów w aplikacji).
- R2: dokumenty i backupy; 10 GB-mies. gratis, potem 0,015 USD/GB-mies.
  (od 2027-01-01 nowe subskrypcje 0,0185 USD), egress darmowy.
- Cron Trigger co minutę zamiast workera (`deploy/cloudflare/`).
- Turnstile na formularze publiczne (do dodania w kodzie, opcjonalnie).
- Workers Paid 5 USD/mies. tylko jeśli używasz Cron/Workers ponad Free;
  sam cron co minutę mieści się w Free (100 tys. żądań/dobę), ale CPU
  10 ms wystarcza tylko na samo wywołanie dispatch, nie na aplikację.

## Instrukcja krok po kroku (hybryda)

1. **Konto i domena.** Załóż konto Cloudflare, dodaj domenę, zmień
   nameservery u rejestratora. Włącz DNSSEC, tryb SSL **Full (strict)**.
2. **Origin w UE.** Serwer/kontener z Node ≥22, `npm ci && npm run build
   && npm start` za reverse proxy (Caddy/Nginx) z certyfikatem origin
   Cloudflare. Origin przyjmuje ruch **tylko** z Cloudflare
   (Authenticated Origin Pulls albo firewall na zakresy CF) — inaczej
   `TRUST_PROXY=true` pozwala podrobić `X-Forwarded-For`.
3. **PostgreSQL w UE** z PITR (Neon/Supabase/hosting UE). Migracje:
   `DATABASE_URL=… npm run db:migrate`. Backup: PITR dostawcy plus
   `npm run backup` do R2 (osobny bucket).
4. **R2.** Dwa buckety: `saldo-documents`, `saldo-backups`; blokada
   publicznego dostępu, wersjonowanie. Token S3 API z R2 → zmienne
   `S3_*` (`S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com`,
   `S3_REGION=auto`, `S3_FORCE_PATH_STYLE=true`).
5. **Sekrety.** Wypełnij folder kluczy operatora (poza repo,
   `~/workspace/saldo-keys/`, README w środku), potem wgraj wartości do
   menedżera sekretów origin / zmiennych środowiskowych usługi.
   Minimum na start: `DATABASE_URL`, `AUTH_SECRET_KEY`, `CRON_SECRET`,
   `APP_BASE_URL`, `PLATFORM_ADMIN_EMAILS`, `SALDO_ENV=production`,
   `SESSION_COOKIE_SECURE=true`, `TRUST_PROXY=true`, `S3_*`, SMTP.
6. **DNS.** Rekord A/AAAA `app.twojadomena.pl` → origin, proxy włączony.
   `APP_BASE_URL=https://app.twojadomena.pl`.
7. **Cron.** `npx wrangler deploy -c deploy/cloudflare/wrangler.cron.jsonc`
   po ustawieniu `APP_BASE_URL` w tym pliku i
   `wrangler secret put CRON_SECRET -c deploy/cloudflare/wrangler.cron.jsonc`.
   Alternatywnie worker na origin: `npm run worker`.
8. **WAF/rate limit.** Reguły na `/api/auth/*` i webhooki; nie blokuj
   webhooków Stripe/AutoSignly/JustSend bot-managementem.
9. **Smoke test.** Rejestracja → organizacja → dokument (R2) → briefing
   → powiadomienie → `/api/health` → panel `/settings/system` jako
   platform admin. Sprawdź logi i alerty.
10. **Rollback.** Poprzedni build origin + migracje są tylko w przód:
    rollback kodu bez cofania schematu; przy awarii bazy PITR do punktu
    przed wdrożeniem. DNS TTL niski na czas przełączeń.

## Wariant Workers (etap adaptacji, nie na dziś)

1. `npm i @opennextjs/cloudflare wrangler`, przenieś
   `deploy/cloudflare/open-next.config.ts` do katalogu głównego,
   `deploy/cloudflare/wrangler.jsonc` jako `wrangler.jsonc`,
   dodaj `initOpenNextCloudflareForDev()` w `next.config.ts`.
2. Workers **Paid** (5 USD/mies.) — Free 10 ms CPU nie obsłuży SSR.
3. Hyperdrive do bazy UE; adaptacja `src/server/db.ts` na binding
   `HYPERDRIVE.connectionString` (dziś `DATABASE_URL` + `pg.Pool`).
4. E-mail: zamiana nodemailer/SMTP na API dostawcy.
5. Backup wyłącznie PITR dostawcy bazy; `pg_dump` znika z aplikacji.
6. Sekrety: `wrangler secret put NAZWA` dla każdej zmiennej sekretnej
   z folderu kluczy; zmienne jawne w `vars` wrangler.jsonc.
7. Pomiar: rozmiar bundle'a OpenNext, CPU p95 ekranów, pamięć 128 MB
   przy OCR/eksporcie — dopiero po pomiarach decyzja o produkcji.

## Łatwo zapomnieć (audyt kompletności 2026-12-14)

- `APP_BASE_URL` — linki resetu hasła, zaproszeń, powrót z banku,
  webhooki; produkcja bez niego fail-closed (SEC-03).
- Klucze szyfrowania (`AUTH_SECRET_KEY` i pochodne `HR_`, `KSEF_`,
  `BANKING_`, `ECOMMERCE_`, `SALDO_IDENTITY_KEY`, `SALDO_SMS_PHONE_KEY`,
  `BACKUP_ENCRYPTION_KEY`) — **backup kluczy poza Cloudflare i poza
  bucketem backupów**; utrata = utrata zaszyfrowanych danych.
- `SALDO_ENV=production` — blokuje fixture testowe.
- `SESSION_COOKIE_SECURE=true`, `TRUST_PROXY=true` tylko przy origin
  osiągalnym wyłącznie przez Cloudflare; prawdziwe IP klienta to
  `CF-Connecting-IP` / pierwszy `X-Forwarded-For` za proxy CF.
- Webhook secrets: Stripe, AutoSignly, JustSend (własny sekret
  operatora w URL postbacka), Salt Edge callback public key.
- `CRON_SECRET` identyczny w aplikacji i workerze cron; `METRICS_TOKEN`;
  `PLATFORM_ADMIN_EMAILS` (bez niej nikt nie widzi stanu platformy).
- VAPID do Web Push (`node scripts/generate-vapid.mjs`) — zmiana kluczy
  unieważnia istniejące subskrypcje push.
- SPF/DKIM/DMARC dla domeny wysyłkowej SMTP.
- `.env.example` jest pilnowany testem `tests/env-template.test.ts`:
  każda zmienna czytana w kodzie musi być w szablonie. Audyt wykrył
  i naprawił m.in. `BACKUP_S3_PREFIX` → kod czyta `BACKUP_PREFIX`.
- Folder kluczy operatora żyje poza repo i jest w `.gitignore`
  (`saldo-keys/`); do GitHuba nie trafia nigdy.

## Wykonanie wariantu Workers — stan na 2026-12-15

Polecenie właściciela (2026-12-15): „Całkowicie Cloudflare PWA”.
Adaptacja wykonana w repo; wdrożenie na żywo zablokowane dwiema
akcjami właścicielskimi (niżej). Werdykt z audytu 2026-12-14 wymaga
korekty w jednym punkcie: **limit rozmiaru Workera to dziś 64 MiB
nieskompresowane na OBU planach** (oficjalna strona limitów
Cloudflare, zweryfikowana 2026-12-15; dawne 3/10 MB po gzip nie
obowiązują). Bramką planu Free pozostaje **CPU: 10 ms/żądanie** —
SSR Next.js tego nie spełnia (samo Cloudflare podaje 10–20 ms dla
cięższego SSR), więc Workers Paid (min. 5 USD/mies., CPU domyślnie
30 s) jest nadal wymagany. Cron Triggers: Free = 5 na konto
(obecnie 5/5 zajęte przez inne projekty i CORE), Paid = 1000 —
`saldo-cron` też czeka na Paid.

### Co zrobiono

- `@opennextjs/cloudflare` 1.21.0 i `wrangler` 4.173.1 jako
  devDependencies; `open-next.config.ts` i `wrangler.jsonc`
  w katalogu głównym (szablony z `deploy/cloudflare/` zaktualizowane;
  cache przyrostowy OpenNext w R2).
- `src/server/db.ts`: `getPool()` czyta `DATABASE_URL`, a na
  Workers — `HYPERDRIVE.connectionString` z kontekstu OpenNext
  (`Symbol.for("__cloudflare-context__")`, bez importu pakietu CF;
  na Node i w testach zachowanie bez zmian).
- `src/server/productionGuard.ts`: walidacja startowa akceptuje
  binding Hyperdrive zamiast zmiennej `DATABASE_URL` (ta sama
  technika; testy strażnika bez zmian przechodzą).
- Buckety R2 utworzone na koncie (lokalizacja EEUR): `saldo-cache`
  (cache OpenNext), `saldo-documents`, `saldo-backups`.
- Sekrety Workera wygenerowane i zapisane w folderze operatorskim
  (`~/workspace/saldo-keys/cloudflare-workers.env`, poza repo):
  9 odrębnych kluczy szyfrowania 32 B (AUTH/HR/KSEF/BANKING/
  ECOMMERCE/WAREHOUSE/IDENTITY/SMS_PHONE/BACKUP), CRON_SECRET,
  METRICS_TOKEN, para VAPID, PLATFORM_ADMIN_EMAILS.
  `SALDO_CORE_API_KEY` celowo pusty — właściciel wkleja uniwersalny
  klucz CORE (prefiks `rdr_d28ddd12`) jednym oknem; SALDO_CORE_URL
  ustawiony na żywe CORE (https://core.axelgadomski.workers.dev).
- PWA bez zmian w kodzie: manifest `/manifest.webmanifest`
  i `public/sw.js` (cache tylko powłoki, /api nigdy niecache'owane)
  przechodzą przez OpenNext jako assety statyczne.

### Pomiary (2026-12-15, ten build)

- `opennextjs-cloudflare build`: OK (Next 15.5.29, kompilacja
  i typecheck czyste).
- Bundle Workera po bundlowaniu wranglera: 35 675,73 KiB
  (gzip 6 298,19 KiB); po `--minify`: **26 269,63 KiB
  nieskompresowane** (gzip 5 523,34 KiB) — mieści się w limicie
  64 MiB z zapasem ~2,4×. Assety statyczne: 774 pliki.
- Harness Node bez regresji: typecheck czysty; testy jednostkowe
  1005 (945 zaliczonych, 0 błędów, 60 pominiętych bramkowanych
  bazą — suita services-db); rejestr licencji zaktualizowany
  (472 pakiety w drzewie po dodaniu zależności CF).

### Blokady (akcje właścicielskie — bez nich deploy nie istnieje)

1. **Workers Paid** na koncie Cloudflare (min. 5 USD/mies.) —
   powód: CPU 10 ms na Free oraz limit Cron Triggers 5/5.
   Panel: dash.cloudflare.com → Workers & Pages → Plans.
2. **PostgreSQL w UE** — Cloudflare nie ma zarządzanego Postgresa,
   a na koncie nie ma żadnej bazy ani konfiguracji Hyperdrive.
   Załóż darmowy projekt Neon (region Frankfurt, eu-central-1):
   neon.tech → Sign up (Twoje konto) → New Project → region
   Frankfurt → utwórz. Potrzebny jest connection string
   (pooled, z `?sslmode=require`) — właściciel wkleja go jednym
   oknem do agenta; agent zakłada Hyperdrive `saldo-db`,
   puszcza migracje 0001–0060 i seed kont szkoleniowych.
   (Supabase UE jest równoważną alternatywą.)

### Sekwencja dokończenia (po odblokowaniu, wykonuje agent)

1. `wrangler hyperdrive create saldo-db --connection-string=<od właściciela>`
   → odkomentować binding HYPERDRIVE w `wrangler.jsonc` z zwróconym id.
2. `DATABASE_URL=<ten sam string> npm run db:migrate` + seed demo
   (konta szkoleniowe jak w kopii saldo-ads).
3. Token S3 R2 (panel: R2 → Manage R2 API Tokens, Object Read &
   Write na `saldo-documents` i `saldo-backups`) → sekrety
   `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` + `S3_BUCKET=saldo-documents`,
   `S3_ENDPOINT=https://905d45c83393e29b74162929307dcee7.r2.cloudflarestorage.com`,
   `BACKUP_TARGET=s3`, `BACKUP_S3_BUCKET=saldo-backups`.
4. Sekrety z folderu operatorskiego → `wrangler secret put` (albo API);
   `SALDO_CORE_API_KEY` z okna właściciela.
5. `npx opennextjs-cloudflare build && npx wrangler deploy --minify`
   oraz osobno worker crona (`deploy/cloudflare/wrangler.cron.jsonc`
   z APP_BASE_URL=https://saldo.axelgadomski.workers.dev).
6. Weryfikacja na żywo: `/`, logowanie na konto szkoleniowe,
   `/home` (Spokój), `/api/health`, `/status`, manifest i sw.js.

### Kompromisy wariantu Workers (uczciwie)

- SMTP (nodemailer) na Workers nie działa (brak surowego TCP):
  kanał e-mail pozostaje jawnie nieskonfigurowany do czasu
  przepisania na API dostawcy — reset hasła/zaproszenia e-mail
  nie wyjdą; logowanie i reszta aplikacji działają.
- Backup `pg_dump` w aplikacji nie istnieje na Workers — kopie
  przejmuje PITR dostawcy bazy (Neon) + eksporty do R2.
- Pamięć isolate 128 MB: OCR/PDF i duże eksporty ZIP pozostają
  ryzykiem do pomiaru na żywym wdrożeniu (jak w audycie).
- Instancja startowa to DEMO na danych szkoleniowych — nie
  produkcja z klientami; blokery prawne/organizacyjne z audytu
  30x pozostają otwarte niezależnie od hostingu.
