# CI — GitHub Actions (audyt CI-01)

## Stan

Workflow **nie jest jeszcze aktywny w repozytorium**: aplikacja Muse
GitHub nie ma uprawnienia **Workflows**, więc push pliku
`.github/workflows/ci.yml` jest odrzucany przez GitHub (403) i blokuje
cały push. Plik istnieje lokalnie w checkoutcie deweloperskim i jest
celowo wykluczany z każdego snapshot pushu.

## Jak włączyć (właściciel, jednorazowo)

1. Nadaj aplikacji Muse uprawnienie **Workflows** w ustawieniach
   instalacji GitHub App dla repozytorium `axelgadomski420/SALDO`
   **albo** dodaj plik ręcznie w UI GitHub: *Add file → Create new
   file → `.github/workflows/ci.yml`* i wklej treść poniżej.
2. Opcjonalnie ustaw sekrety repozytorium `CI_KSEF_CREDENTIAL_KEY`
   i `CI_AUTH_SECRET_KEY` (32 bajty base64). Bez nich workflow generuje
   efemeryczne klucze na czas przebiegu — szyfrują wyłącznie dane
   testowe w bazie CI, więc to bezpieczne.
3. Pierwszy przebieg zweryfikuje: `npm ci` przed testami, testy
   jednostkowe, typecheck, audyt a11y, build, migracje od zera na
   PostgreSQL 16 (service) oraz pełne e2e HTTP przeciwko uruchomionej
   aplikacji.

## Treść `.github/workflows/ci.yml` (do wklejenia)

```yaml
name: CI

on:
  push:
  pull_request:

permissions:
  contents: read

jobs:
  core:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_USER: saldo
          POSTGRES_PASSWORD: saldo-ci
          POSTGRES_DB: saldo
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U saldo -d saldo"
          --health-interval 5s
          --health-timeout 5s
          --health-retries 10
    env:
      DATABASE_URL: postgres://saldo:saldo-ci@127.0.0.1:5432/saldo
      SALDO_E2E_DATABASE_URL: postgres://saldo:saldo-ci@127.0.0.1:5432/saldo
      SALDO_BASE_URL: http://127.0.0.1:3000
      APP_BASE_URL: http://127.0.0.1:3000
      CRON_SECRET: ci-cron-secret
      DOCUMENT_STORAGE_DIR: /tmp/saldo-documents
      SALDO_EMAIL_TEST_CAPTURE_FILE: /tmp/saldo-email-capture.jsonl
      SALDO_E2E_EMAIL_CAPTURE_FILE: /tmp/saldo-email-capture.jsonl
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - name: Install dependencies
        run: npm ci --no-audit --no-fund
      - name: Unit tests
        run: npm test
      - name: Typecheck
        run: npm run typecheck
      - name: Accessibility audit
        run: npm run a11y:audit
      - name: Build
        run: npm run build
      - name: Apply migrations (from zero)
        run: npm run db:migrate
      - name: Verify migrations
        run: npm run db:migrate:verify
      - name: Start app and run e2e
        env:
          KSEF_CREDENTIAL_KEY: ${{ secrets.CI_KSEF_CREDENTIAL_KEY }}
          AUTH_SECRET_KEY: ${{ secrets.CI_AUTH_SECRET_KEY }}
        run: |
          mkdir -p "$DOCUMENT_STORAGE_DIR"
          # Ephemeral per-run keys when CI secrets are not configured:
          # they only encrypt throwaway test data in the CI database.
          export KSEF_CREDENTIAL_KEY="${KSEF_CREDENTIAL_KEY:-$(openssl rand -base64 32)}"
          export AUTH_SECRET_KEY="${AUTH_SECRET_KEY:-$(openssl rand -base64 32)}"
          # NODE_ENV=test: the e2e email capture sink is refused in
          # production by design; CI data is throwaway.
          NODE_ENV=test npm run start -- -p 3000 > /tmp/saldo-app.log 2>&1 &
          APP_PID=$!
          trap 'kill $APP_PID || true; tail -n 100 /tmp/saldo-app.log' EXIT
          for i in $(seq 1 60); do
            if curl -fsS http://127.0.0.1:3000/api/health/live > /dev/null; then
              break
            fi
            sleep 2
          done
          curl -fsS http://127.0.0.1:3000/api/health/live
          npm run test:integration
```

## Uwagi

- Poprzednia wersja workflow uruchamiała `npm test` **przed**
  instalacją zależności i nie miała e2e/a11y (CI-01) — poprawione.
- e2e nie wymaga kluczy dostawców: sprawdza uczciwe stany
  nieskonfigurowane. Scenariusze fixture (Stripe/CRM/SIGN-SMS) są
  opcjonalne i opisane w `docs/INTEGRATION_TEST.md`.
- Po włączeniu CI zaktualizuj status CI-01 w
  `docs/MASTER_EXCELLENCE_AUDIT.md` i `docs/knowledge/KNOWN_ISSUES.md`.
