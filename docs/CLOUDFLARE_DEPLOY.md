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
