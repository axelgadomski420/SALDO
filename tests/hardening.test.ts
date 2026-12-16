import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  authSecretKey,
  decodeTotpSecret,
  encryptTotpSecret,
  loadTotpSecret,
  storeTotpSecret,
} from "../src/server/auth/totpSecret.ts";
import { generateTotpSecret } from "../src/server/auth/totp.ts";
import { checkDatabaseHealth } from "../src/server/health.ts";
import { readJsonBody } from "../src/server/jsonBody.ts";
import { formatLogLine, resolveRequestId } from "../src/server/logger.ts";
import { SecretBoxError } from "../src/server/secretBox.ts";
import {
  clientIp,
  csrfOriginAllowed,
  requestIsHttps,
  securityHeaders,
} from "../src/server/security/headers.ts";
import {
  InMemoryRateLimitStore,
  rateLimitRulesFor,
} from "../src/server/security/rateLimit.ts";
// @ts-expect-error plain .mjs module without type declarations
import {
  checksumOf,
  loadMigrations,
  planMigrations,
  runMigrations,
} from "../scripts/migrate.mjs";

/* ---------------- migrations ---------------- */

async function tempMigrations(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "saldo-migrations-"));
  for (const [name, sql] of Object.entries(files)) {
    await writeFile(path.join(dir, name), sql);
  }
  return dir;
}

class FakeMigrationClient {
  applied: { version: number; name: string; checksum: string }[] = [];
  hasTable = false;
  saldoTables = false;
  executed: string[] = [];
  locks = 0;

  async query(sql: string, params: unknown[] = []) {
    const normalized = sql.trim().toLowerCase();
    if (normalized.startsWith("select pg_advisory_lock")) {
      this.locks += 1;
      return { rows: [{}] };
    }
    if (normalized.startsWith("select pg_advisory_unlock")) {
      this.locks -= 1;
      return { rows: [{}] };
    }
    if (normalized.includes("to_regclass('public.schema_migrations')")) {
      return { rows: [{ reg: this.hasTable ? "schema_migrations" : null }] };
    }
    if (normalized.includes("to_regclass('public.organizations')")) {
      return { rows: [{ reg: this.saldoTables ? "organizations" : null }] };
    }
    if (normalized.startsWith("select version, name, checksum")) {
      return { rows: [...this.applied] };
    }
    if (normalized.startsWith("create table if not exists schema_migrations")) {
      this.hasTable = true;
      return { rows: [] };
    }
    if (normalized.startsWith("insert into schema_migrations")) {
      this.applied.push({
        version: params[0] as number,
        name: params[1] as string,
        checksum: params[2] as string,
      });
      this.applied.sort((a, b) => a.version - b.version);
      return { rows: [] };
    }
    this.executed.push(sql);
    return { rows: [] };
  }
}

test("migration files load sorted with checksums; bad names and duplicates rejected", async () => {
  const dir = await tempMigrations({
    "0002_second.sql": "select 2;",
    "0001_first.sql": "select 1;",
    "README.txt": "ignored",
  });
  const migrations = await loadMigrations(dir);
  assert.deepEqual(
    migrations.map((m: { file: string }) => m.file),
    ["0001_first.sql", "0002_second.sql"],
  );
  assert.equal(migrations[0].checksum, checksumOf("select 1;"));

  const bad = await tempMigrations({ "1_nope.sql": "select 1;" });
  await assert.rejects(loadMigrations(bad), /Nieprawidłowa nazwa/);

  const dup = await tempMigrations({
    "0001_a.sql": "select 1;",
    "0001_b.sql": "select 2;",
  });
  await assert.rejects(loadMigrations(dup), /Zduplikowana wersja/);
});

test("planMigrations detects checksum mismatch and missing applied files", async () => {
  const dir = await tempMigrations({ "0001_first.sql": "select 1;" });
  const migrations = await loadMigrations(dir);
  assert.throws(
    () =>
      planMigrations(
        [{ version: 1, name: "first", checksum: "0".repeat(64) }],
        migrations,
      ),
    /Checksum migracji/,
  );
  assert.throws(
    () =>
      planMigrations(
        [{ version: 9, name: "gone", checksum: "0".repeat(64) }],
        migrations,
      ),
    /zniknął/,
  );
});

test("runMigrations applies once, is idempotent, holds the advisory lock", async () => {
  const dir = await tempMigrations({
    "0001_first.sql": "create table a (id int);",
    "0002_second.sql": "create table b (id int);",
  });
  const client = new FakeMigrationClient();
  const first = await runMigrations(client, { migrationsDir: dir });
  assert.deepEqual(first.appliedNow, ["0001_first.sql", "0002_second.sql"]);
  assert.equal(client.locks, 0, "lock released");
  assert.ok(client.executed.some((sql) => sql.includes("create table a")));
  assert.ok(client.executed.includes("begin"));
  assert.ok(client.executed.includes("commit"));

  const second = await runMigrations(client, { migrationsDir: dir });
  assert.deepEqual(second.appliedNow, []);
});

test("runMigrations refuses edited applied migration (checksum)", async () => {
  const dir = await tempMigrations({ "0001_first.sql": "select 1;" });
  const client = new FakeMigrationClient();
  await runMigrations(client, { migrationsDir: dir });
  await writeFile(path.join(dir, "0001_first.sql"), "select 999;");
  await assert.rejects(
    runMigrations(client, { migrationsDir: dir }),
    /Checksum migracji/,
  );
  assert.equal(client.locks, 0, "lock released after refusal");
});

test("existing schema.sql database needs explicit --baseline, then applies the rest", async () => {
  const dir = await tempMigrations({
    "0001_baseline.sql": "create table organizations (id int);",
    "0002_next.sql": "alter table organizations add column x int;",
  });
  const client = new FakeMigrationClient();
  client.saldoTables = true;
  await assert.rejects(
    runMigrations(client, { migrationsDir: dir }),
    /--baseline/,
  );
  const result = await runMigrations(client, {
    migrationsDir: dir,
    baseline: true,
  });
  assert.equal(result.stampedBaseline, true);
  assert.deepEqual(result.appliedNow, ["0002_next.sql"]);
  assert.ok(
    !client.executed.some((sql) => sql.includes("create table organizations")),
    "baseline SQL must not execute on an existing database",
  );
});

test("dry-run writes nothing", async () => {
  const dir = await tempMigrations({ "0001_first.sql": "select 1;" });
  const client = new FakeMigrationClient();
  const result = await runMigrations(client, {
    migrationsDir: dir,
    dryRun: true,
  });
  assert.equal(result.pending.length, 1);
  assert.equal(client.hasTable, false);
  assert.deepEqual(client.applied, []);
  assert.deepEqual(client.executed, []);
});

/* ---------------- headers / proxy trust ---------------- */

test("security headers lock down framing and plugins; HSTS only over HTTPS", () => {
  const http = securityHeaders({ isHttps: false, isDev: false });
  assert.match(http["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.match(http["Content-Security-Policy"], /object-src 'none'/);
  assert.equal(http["X-Content-Type-Options"], "nosniff");
  assert.equal(http["Strict-Transport-Security"], undefined);

  const https = securityHeaders({ isHttps: true, isDev: false });
  assert.match(https["Strict-Transport-Security"], /max-age=31536000/);
  assert.doesNotMatch(https["Content-Security-Policy"], /unsafe-eval/);
  const dev = securityHeaders({ isHttps: false, isDev: true });
  assert.match(dev["Content-Security-Policy"], /unsafe-eval/);
});

test("forwarded proto/IP honoured only behind a trusted proxy", () => {
  assert.equal(requestIsHttps(new URL("http://x.pl/"), "https", false), false);
  assert.equal(requestIsHttps(new URL("http://x.pl/"), "https", true), true);
  assert.equal(requestIsHttps(new URL("https://x.pl/"), null, false), true);
  assert.equal(clientIp("1.2.3.4, 5.6.7.8", null, false), "direct");
  assert.equal(clientIp("1.2.3.4, 5.6.7.8", null, true), "1.2.3.4");
});

/* ---------------- rate limiting ---------------- */

test("in-memory limiter allows up to the limit, then refuses with Retry-After", async () => {
  const store = new InMemoryRateLimitStore();
  const now = 1_000_000;
  for (let i = 0; i < 3; i += 1) {
    const verdict = await store.hit("k", 3, 60_000, now + i);
    assert.equal(verdict.allowed, true);
  }
  const refused = await store.hit("k", 3, 60_000, now + 10);
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0);
  assert.ok(refused.retryAfterSeconds >= 59);
  const afterWindow = await store.hit("k", 3, 60_000, now + 60_001);
  assert.equal(afterWindow.allowed, true);
});

test("rate limit rules cover auth, cron and expensive endpoints only", () => {
  const login = rateLimitRulesFor("/api/auth/login", "POST");
  assert.deepEqual(
    login.map((r) => r.keyKind),
    ["ip", "account"],
  );
  assert.ok(rateLimitRulesFor("/api/ai/complete", "POST").some((r) => r.keyKind === "organization"));
  assert.ok(rateLimitRulesFor("/api/cron/briefings", "POST").length > 0);
  assert.ok(
    rateLimitRulesFor("/api/documents/abc/extract", "POST").some(
      (r) => r.keyKind === "session",
    ),
  );
  assert.deepEqual(rateLimitRulesFor("/api/auth/login", "GET"), []);
  assert.ok(rateLimitRulesFor("/api/organizations", "POST").length > 0); // SEC-05 default ceiling
});

/* ---------------- body reading ---------------- */

test("readJsonBody enforces content type and size cap", async () => {
  const ok = new Request("http://x.pl/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ a: 1 }),
  });
  assert.deepEqual(await readJsonBody(ok), { a: 1 });

  const wrongType = new Request("http://x.pl/api", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ a: 1 }),
  });
  assert.equal(await readJsonBody(wrongType), null);

  const oversized = new Request("http://x.pl/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ a: "x".repeat(5000) }),
  });
  assert.equal(await readJsonBody(oversized, 1024), null);

  const malformed = new Request("http://x.pl/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{nope",
  });
  assert.equal(await readJsonBody(malformed), null);
});

/* ---------------- TOTP secret encryption ---------------- */

const TEST_KEY = Buffer.alloc(32, 7);

test("TOTP secret is stored as ciphertext and decrypts back", () => {
  const plain = generateTotpSecret();
  const stored = encryptTotpSecret(plain, TEST_KEY);
  assert.match(stored, /^v1\./);
  assert.ok(!stored.includes(plain));
  const decoded = decodeTotpSecret(stored, TEST_KEY);
  assert.equal(decoded.secretBase32, plain);
  assert.equal(decoded.needsReencrypt, false);
});

test("legacy plaintext TOTP is flagged for lazy re-encrypt; missing key refuses", () => {
  const plain = generateTotpSecret();
  const decoded = decodeTotpSecret(plain, TEST_KEY);
  assert.equal(decoded.needsReencrypt, true);
  assert.throws(
    () => authSecretKey(undefined),
    (error: unknown) =>
      error instanceof SecretBoxError && error.status === 503,
  );
  assert.throws(() => authSecretKey("za-krotki"), SecretBoxError);
});

test("loadTotpSecret re-encrypts a legacy row in place; store writes ciphertext only", async () => {
  const plain = generateTotpSecret();
  const queries: { sql: string; params: unknown[] }[] = [];
  const fakePool = {
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      if (sql.startsWith("select")) {
        return { rows: [{ totp_secret_encrypted: plain }] };
      }
      return { rows: [] };
    },
  };
  const loaded = await loadTotpSecret(
    fakePool as never,
    "user-1",
    TEST_KEY,
  );
  assert.equal(loaded, plain);
  const update = queries.find((q) => q.sql.startsWith("update"));
  assert.ok(update, "legacy row must be rewritten");
  assert.match(String(update.params[1]), /^v1\./);
  assert.ok(!String(update.params[1]).includes(plain));

  queries.length = 0;
  await storeTotpSecret(fakePool as never, "user-1", plain, TEST_KEY);
  const insert = queries.find((q) => q.sql.includes("insert into mfa_secrets"));
  assert.ok(insert);
  assert.match(String(insert.params[1]), /^v1\./);
});

/* ---------------- health + logging ---------------- */

test("health reports not_configured, ok with migration version, timeout", async () => {
  const noDb = await checkDatabaseHealth(null);
  assert.equal(noDb.status, "degraded");
  assert.equal(noDb.database, "not_configured");

  const okPool = {
    async query(sql: string) {
      if (sql.includes("schema_migrations")) return { rows: [{ version: 2 }] };
      return { rows: [{ "?column?": 1 }] };
    },
  };
  const ok = await checkDatabaseHealth(okPool as never);
  assert.equal(ok.status, "ok");
  assert.equal(ok.migrationVersion, 2);

  const slowPool = {
    query: () => new Promise(() => {}),
  };
  const timeout = await checkDatabaseHealth(slowPool as never, 20);
  assert.equal(timeout.database, "timeout");

  const downPool = {
    async query() {
      throw new Error("connection refused");
    },
  };
  const down = await checkDatabaseHealth(downPool as never);
  assert.equal(down.database, "unreachable");

  // D1 (SQLite): the PG ledger query throws (no to_regclass), the D1
  // ledger answers — a reachable database must report ok with scale d1,
  // never "unreachable" (production regression, 2026-12-15 deploy).
  const d1Pool = {
    async query(sql: string) {
      if (sql.includes("to_regclass")) throw new Error("no such function: to_regclass");
      if (sql.includes("saldo_d1_migrations")) return { rows: [{ version: 2 }] };
      return { rows: [{ "?column?": 1 }] };
    },
  };
  const d1 = await checkDatabaseHealth(d1Pool as never);
  assert.equal(d1.database, "ok");
  assert.equal(d1.migrationVersion, 2);
  assert.equal(d1.migrationScale, "d1");
});

test("log lines are JSON and scrub credential-looking fields", () => {
  const line = formatLogLine("info", "http_request", {
    requestId: "req-12345678",
    method: "POST",
    path: "/api/auth/login",
    status: 401,
    durationMs: 12,
    password: "nie-loguj-mnie",
    authorization: "Bearer xyz",
    totpCode: "123456",
  } as never);
  const parsed = JSON.parse(line);
  assert.equal(parsed.event, "http_request");
  assert.equal(parsed.status, 401);
  assert.equal(parsed.password, undefined);
  assert.equal(parsed.authorization, undefined);
  assert.ok(!line.includes("nie-loguj-mnie"));
  assert.equal(resolveRequestId("dobry-id_123"), "dobry-id_123");
  assert.notEqual(resolveRequestId("zły id!"), "zły id!");
});

test("audit CSRF: cross-origin cookie writes rejected, same-origin allowed", () => {
  const base = { secFetchSite: null, requestHost: "saldo.example", forwardedHost: null, trustProxy: false };
  assert.equal(csrfOriginAllowed({ ...base, origin: "https://saldo.example" }), true);
  assert.equal(csrfOriginAllowed({ ...base, origin: "https://evil.example" }), false);
  assert.equal(csrfOriginAllowed({ ...base, origin: "https://sub.saldo.example" }), false);
  assert.equal(csrfOriginAllowed({ ...base, origin: null }), true);
  assert.equal(csrfOriginAllowed({ ...base, origin: "not a url" }), false);
  assert.equal(csrfOriginAllowed({ ...base, origin: null, secFetchSite: "cross-site" }), false);
  assert.equal(csrfOriginAllowed({ ...base, origin: "https://saldo.example", secFetchSite: "same-origin" }), true);
  // Forwarded host honoured only behind a trusted proxy.
  assert.equal(csrfOriginAllowed({ ...base, origin: "https://app.example", forwardedHost: "app.example" }), false);
  assert.equal(csrfOriginAllowed({ ...base, origin: "https://app.example", forwardedHost: "app.example", trustProxy: true }), true);
});
