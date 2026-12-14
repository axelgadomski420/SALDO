import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { stripeEventIsStale } from "../src/domain/billing.ts";
import { isPrivateIp } from "../src/domain/publicApi.ts";
import {
  PostgresRateLimitStore,
  rateLimitRulesFor,
} from "../src/server/security/rateLimit.ts";
import {
  SafeFetchError,
  resolvePublicAddresses,
} from "../src/server/security/safeFetch.ts";
import { stableRequestHash } from "../src/server/security/idempotency.ts";

/**
 * Regression tests for the P2 security/idempotency audit findings
 * (SEC-02, DB-01, SEC-04, SEC-05, IDEM-01/02, BILL-02), migration
 * 0039. Database-level behaviour (composite FK, claims, watermarks)
 * is covered by the e2e scenario; here the pure logic and the SQL
 * shapes are pinned.
 */

test("SEC-04 isPrivateIp covers reserved/documentation/mapped ranges", () => {
  for (const ip of [
    "10.0.0.1", "172.16.0.1", "192.168.1.1", "127.0.0.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "192.0.0.1",
    "192.0.2.1", "198.51.100.1", "203.0.113.1", "198.18.0.1",
    "224.0.0.1", "240.0.0.1", "255.255.255.255", "999.1.1.1",
    "::1", "::", "fe80::1", "febf::1", "fc00::1", "fd12::1",
    "ff02::1", "2001:db8::1", "::ffff:127.0.0.1", "::ffff:7f00:1",
    "::ffff:a9fe:a9fe", "not-an-ip",
  ]) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test("SEC-04 DNS resolution fails closed and refuses mixed answers", async () => {
  await assert.rejects(
    resolvePublicAddresses("shop.example", {
      lookupFn: async () => {
        throw new Error("ENOTFOUND");
      },
    }),
    SafeFetchError,
  );
  await assert.rejects(
    resolvePublicAddresses("shop.example", { lookupFn: async () => [] }),
    SafeFetchError,
  );
  // Rebinding shape: one public + one private answer.
  await assert.rejects(
    resolvePublicAddresses("shop.example", {
      lookupFn: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ],
    }),
    SafeFetchError,
  );
  await assert.rejects(
    resolvePublicAddresses("localhost", {
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    }),
    SafeFetchError,
  );
  const ok = await resolvePublicAddresses("shop.example", {
    lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  assert.equal(ok[0].address, "93.184.216.34");
});

test("SEC-05 every API write has a default rate-limit ceiling", () => {
  const rules = rateLimitRulesFor("/api/organizations", "POST");
  assert.ok(rules.some((r) => r.keyKind === "session"));
  assert.ok(rules.some((r) => r.keyKind === "ip"));
  // Stricter auth rules still win for login.
  const login = rateLimitRulesFor("/api/auth/login", "POST");
  assert.ok(login.some((r) => r.name === "auth-login-account"));
  assert.deepEqual(rateLimitRulesFor("/api/organizations", "GET"), []);
});

test("SEC-05 Postgres store hashes keys and reports verdicts", async () => {
  const calls: { text: string; params?: unknown[] }[] = [];
  let count = 0;
  const store = new PostgresRateLimitStore({
    query: async (text, params) => {
      calls.push({ text, params });
      if (text.startsWith("delete")) return { rows: [] };
      count += 1;
      return {
        rows: [
          {
            hit_count: count,
            window_start: new Date(
              Math.floor(Date.now() / 60_000) * 60_000,
            ).toISOString(),
          },
        ],
      };
    },
  });
  const first = await store.hit("auth-login-account:a@b.pl", 2, 60_000);
  assert.equal(first.allowed, true);
  // Stored key is a SHA-256 hash, never the raw e-mail/IP.
  assert.match(String(calls[0].params?.[0]), /^[0-9a-f]{64}$/);
  await store.hit("auth-login-account:a@b.pl", 2, 60_000);
  const third = await store.hit("auth-login-account:a@b.pl", 2, 60_000);
  assert.equal(third.allowed, false);
  assert.ok(third.retryAfterSeconds >= 1);
});

test("IDEM-01 request hash is key-order independent, payload sensitive", () => {
  assert.equal(
    stableRequestHash({ a: 1, b: { c: 2, d: 3 } }),
    stableRequestHash({ b: { d: 3, c: 2 }, a: 1 }),
  );
  assert.notEqual(
    stableRequestHash({ amount: 100 }),
    stableRequestHash({ amount: 101 }),
  );
});

test("BILL-02 stale Stripe events never regress terminal state", () => {
  const t1 = new Date("2026-12-14T10:00:00Z");
  const t2 = new Date("2026-12-14T11:00:00Z");
  assert.equal(
    stripeEventIsStale({ lastAppliedAt: t2, eventCreated: t1 }),
    true,
  );
  assert.equal(
    stripeEventIsStale({ lastAppliedAt: t1, eventCreated: t2 }),
    false,
  );
  assert.equal(
    stripeEventIsStale({ lastAppliedAt: null, eventCreated: t1 }),
    false,
  );
  // Same-second resurrection of a canceled subscription is stale.
  assert.equal(
    stripeEventIsStale({
      lastAppliedAt: t1,
      eventCreated: t1,
      currentStatus: "canceled",
      incomingStatus: "active",
    }),
    true,
  );
  assert.equal(
    stripeEventIsStale({
      lastAppliedAt: t1,
      eventCreated: t1,
      currentStatus: "active",
      incomingStatus: "past_due",
    }),
    false,
  );
});

test("migration 0039 pins composite FK, claims and watermarks", () => {
  const sql = readFileSync(
    new URL("../db/migrations/0039_security_p2.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /foreign key \(%I, organization_id\)/);
  assert.match(sql, /create table rate_limit_windows/);
  assert.match(sql, /create table mutation_idempotency/);
  assert.match(sql, /'sending'/);
  assert.match(sql, /sms_messages_org_idempotency_unique/);
  assert.match(sql, /last_stripe_event_at/);
  // RLS decision is documented, not silently skipped.
  assert.match(sql, /RLS/);
});
