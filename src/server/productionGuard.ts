/**
 * Production guard — one place that decides what "production" means
 * and which test-only modes may run.
 *
 * Rules (audit PRODUCTION_GAPS 2026-12-14):
 *  - Production is SALDO_ENV=production. NODE_ENV is NOT used:
 *    `next start` forces NODE_ENV=production even for a local e2e
 *    server, so it cannot distinguish a real deployment from a test
 *    run — SALDO_ENV is the operator's explicit declaration (it is a
 *    required start variable, see saldo-keys). Before this module
 *    the fixture gates disagreed: CRM fixtures keyed on NODE_ENV
 *    only (no opt-in flag at all), legal/sign-sms fixtures on
 *    SALDO_ALLOW_FIXTURES + SALDO_ENV. One definition now.
 *  - Fixtures (documented-shape payloads standing in for a provider)
 *    require the explicit SALDO_ALLOW_FIXTURES=1 opt-in AND a
 *    non-production environment. On production they are hard-blocked
 *    even if the flag is set by mistake.
 *  - Test sinks (email capture file, loopback allowances, the public
 *    GUS test environment with its published test key) are likewise
 *    hard-blocked on production.
 *  - validateProductionConfig is the start-up checklist: required
 *    secrets present and distinct, no test-mode variable set. It
 *    reports variable NAMES only — values never leave this module.
 */

export type EnvLike = Readonly<Record<string, string | undefined>>;

export function isProductionEnv(env: EnvLike = process.env): boolean {
  return env.SALDO_ENV === "production";
}

/** Fixture payloads may be served only off production and only on an explicit opt-in. */
export function fixturesAllowed(env: EnvLike = process.env): boolean {
  return env.SALDO_ALLOW_FIXTURES === "1" && !isProductionEnv(env);
}

/** Test-only sinks and loopback allowances: never on production. */
export function testModesAllowed(env: EnvLike = process.env): boolean {
  return !isProductionEnv(env);
}

/** Encryption keys that must exist on production and must all differ. */
export const REQUIRED_SECRET_KEYS = [
  "AUTH_SECRET_KEY",
  "HR_SECRET_KEY",
  "KSEF_CREDENTIAL_KEY",
  "BANKING_CREDENTIAL_KEY",
  "ECOMMERCE_SECRET_KEY",
  "SALDO_IDENTITY_KEY",
  "SALDO_SMS_PHONE_KEY",
  "BACKUP_ENCRYPTION_KEY",
] as const;

export const REQUIRED_PRODUCTION_VARS = [
  "DATABASE_URL",
  "APP_BASE_URL",
  "CRON_SECRET",
  "METRICS_TOKEN",
  "PLATFORM_ADMIN_EMAILS",
  ...REQUIRED_SECRET_KEYS,
] as const;

/** Variables that must never be set on production (test modes and fixtures). */
export const FORBIDDEN_PRODUCTION_VARS = [
  "SALDO_ALLOW_FIXTURES",
  "SALDO_EMAIL_TEST_CAPTURE_FILE",
  "SALDO_CRM_FIXTURE_FILE",
  "SALDO_LEGAL_FIXTURE_FILE",
  "SALDO_SIGN_SMS_FIXTURE_FILE",
  "SALDO_BASE_FIXTURE_FILE",
  "SALDO_BASE_API_URL",
  "SALDO_PUSH_ALLOW_LOOPBACK",
  "SALDO_WEBHOOK_ALLOW_LOOPBACK_TEST",
] as const;

/**
 * Cloudflare Workers (OpenNext): the database may arrive as a
 * Hyperdrive binding instead of the DATABASE_URL variable. The binding
 * rides on the Cloudflare context stored by the OpenNext worker
 * entrypoint under `Symbol.for("__cloudflare-context__")` — read
 * import-free, exactly like src/server/db.ts, so Node and the tests
 * (symbol absent) see no change at all.
 */
function hyperdriveConnectionString(): string | undefined {
  try {
    const ctx = (
      globalThis as unknown as Record<symbol, unknown>
    )[Symbol.for("__cloudflare-context__")] as
      | { env?: { HYPERDRIVE?: { connectionString?: string } } }
      | undefined;
    return ctx?.env?.HYPERDRIVE?.connectionString;
  } catch {
    return undefined;
  }
}

export interface ProductionConfigReport {
  readonly production: boolean;
  readonly ok: boolean;
  /** Required variables that are missing or empty (names only). */
  readonly missing: readonly string[];
  /** Problems with variables that are set (names + reason, never values). */
  readonly invalid: readonly string[];
  /** Test-mode variables set despite production (names only). */
  readonly forbiddenSet: readonly string[];
  /** Non-blocking observations worth an operator's eye. */
  readonly warnings: readonly string[];
}

export function validateProductionConfig(
  env: EnvLike = process.env,
): ProductionConfigReport {
  const production = isProductionEnv(env);
  const missing: string[] = [];
  const invalid: string[] = [];
  const forbiddenSet: string[] = [];
  const warnings: string[] = [];
  if (!production) {
    return { production, ok: true, missing, invalid, forbiddenSet, warnings };
  }
  for (const name of REQUIRED_PRODUCTION_VARS) {
    // DATABASE_URL may be replaced by the Hyperdrive binding (Workers).
    if (
      name === "DATABASE_URL" &&
      !env[name]?.trim() &&
      hyperdriveConnectionString()
    ) {
      continue;
    }
    // …albo backendem D1 (docs/D1_PORT.md): baza jest bindingiem
    // Cloudflare, nie zmienną — SALDO_DB_BACKEND=d1 to deklaracja trybu.
    if (
      name === "DATABASE_URL" &&
      !env[name]?.trim() &&
      env.SALDO_DB_BACKEND?.trim() === "d1"
    ) {
      continue;
    }
    if (!env[name]?.trim()) missing.push(name);
  }
  const appBase = env.APP_BASE_URL?.trim();
  if (appBase && !appBase.startsWith("https://")) {
    invalid.push("APP_BASE_URL (wymagany adres https)");
  }
  // Encryption keys: each must decode to 32 bytes and no two may repeat —
  // one leaked or reused key must not unlock every data class.
  const seen = new Map<string, string>();
  for (const name of REQUIRED_SECRET_KEYS) {
    const value = env[name]?.trim();
    if (!value) continue;
    if (Buffer.from(value, "base64").length !== 32) {
      invalid.push(`${name} (nie jest kluczem 32-bajtowym base64)`);
    }
    const other = seen.get(value);
    if (other) {
      invalid.push(`${name} (ten sam klucz co ${other} — każdy klucz musi być osobny)`);
    } else {
      seen.set(value, name);
    }
  }
  if (env.SESSION_COOKIE_SECURE === "false") {
    invalid.push("SESSION_COOKIE_SECURE (na produkcji sesja wymaga Secure)");
  }
  for (const name of FORBIDDEN_PRODUCTION_VARS) {
    if (env[name]?.trim()) forbiddenSet.push(name);
  }
  if (env.GUS_BIR_ENV?.trim().toLowerCase() === "test") {
    forbiddenSet.push("GUS_BIR_ENV=test (środowisko testowe GUS z publicznym kluczem)");
  }
  if (env.KSEF_ENV?.trim() && env.KSEF_ENV.trim() !== "prod") {
    warnings.push(`KSEF_ENV=${env.KSEF_ENV.trim()} (środowisko nieprodukcyjne KSeF)`);
  }
  if (!env.SMTP_HOST?.trim()) {
    warnings.push("SMTP nieskonfigurowane — reset hasła, zaproszenia i briefing email nie wyjdą");
  }
  if (!env.S3_BUCKET?.trim() && env.STORAGE_BACKEND === "s3") {
    warnings.push("STORAGE_BACKEND=s3 bez S3_BUCKET");
  }
  const ok = missing.length === 0 && invalid.length === 0 && forbiddenSet.length === 0;
  return { production, ok, missing, invalid, forbiddenSet, warnings };
}
