import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  fixturesAllowed,
  isProductionEnv,
  testModesAllowed,
  validateProductionConfig,
} from "../src/server/productionGuard.ts";
import { subscriptionSavings } from "../src/domain/household.ts";
import { CHANGELOG } from "../src/domain/changelog.ts";

/**
 * Production hygiene (production-gaps audit 2026-12-14): test modes
 * and fixture payloads are hard-blocked on production, the start-up
 * checklist catches missing/reused secrets and leftover test
 * variables, and a source scanner keeps demo/test hooks from
 * creeping back into production code outside the guard.
 */

const KEY = Buffer.alloc(32, 7).toString("base64");
const KEY2 = Buffer.alloc(32, 9).toString("base64");

function productionEnv(overrides: Record<string, string> = {}) {
  return {
    SALDO_ENV: "production",
    DATABASE_URL: "postgres://db.internal/saldo",
    APP_BASE_URL: "https://app.example.pl",
    CRON_SECRET: "cron-secret",
    METRICS_TOKEN: "metrics-token",
    PLATFORM_ADMIN_EMAILS: "owner@example.pl",
    AUTH_SECRET_KEY: KEY,
    HR_SECRET_KEY: Buffer.alloc(32, 1).toString("base64"),
    KSEF_CREDENTIAL_KEY: Buffer.alloc(32, 2).toString("base64"),
    BANKING_CREDENTIAL_KEY: Buffer.alloc(32, 3).toString("base64"),
    ECOMMERCE_SECRET_KEY: Buffer.alloc(32, 4).toString("base64"),
    SALDO_IDENTITY_KEY: Buffer.alloc(32, 5).toString("base64"),
    SALDO_SMS_PHONE_KEY: Buffer.alloc(32, 6).toString("base64"),
    BACKUP_ENCRYPTION_KEY: KEY2,
    SMTP_HOST: "smtp.example.pl",
    ...overrides,
  };
}

test("guard: production is declared by SALDO_ENV only", () => {
  assert.equal(isProductionEnv({ SALDO_ENV: "production" }), true);
  assert.equal(isProductionEnv({ NODE_ENV: "production" }), false);
  assert.equal(isProductionEnv({}), false);
});

test("guard: fixtures need the opt-in flag and never run on production", () => {
  assert.equal(fixturesAllowed({ SALDO_ALLOW_FIXTURES: "1" }), true);
  assert.equal(fixturesAllowed({}), false);
  assert.equal(
    fixturesAllowed({ SALDO_ALLOW_FIXTURES: "1", SALDO_ENV: "production" }),
    false,
  );
  assert.equal(testModesAllowed({ SALDO_ENV: "production" }), false);
  assert.equal(testModesAllowed({}), true);
});

test("guard: a complete production config passes", () => {
  const report = validateProductionConfig(productionEnv());
  assert.equal(report.production, true);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.forbiddenSet, []);
});

test("guard: missing secrets, http base URL and reused keys are caught by name", () => {
  const report = validateProductionConfig(
    productionEnv({
      APP_BASE_URL: "http://app.example.pl",
      CRON_SECRET: "",
      HR_SECRET_KEY: KEY, // same value as AUTH_SECRET_KEY
      SALDO_SMS_PHONE_KEY: "too-short",
    }),
  );
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("CRON_SECRET"));
  assert.ok(report.invalid.some((entry) => entry.startsWith("APP_BASE_URL")));
  assert.ok(report.invalid.some((entry) => entry.startsWith("HR_SECRET_KEY")));
  assert.ok(
    report.invalid.some((entry) => entry.startsWith("SALDO_SMS_PHONE_KEY")),
  );
  // The report names variables — it must never carry a secret value.
  assert.ok(!JSON.stringify(report).includes(KEY));
});

test("guard: leftover test modes on production are forbidden", () => {
  const report = validateProductionConfig(
    productionEnv({
      SALDO_ALLOW_FIXTURES: "1",
      SALDO_EMAIL_TEST_CAPTURE_FILE: "/tmp/capture.jsonl",
      GUS_BIR_ENV: "test",
    }),
  );
  assert.equal(report.ok, false);
  assert.ok(report.forbiddenSet.includes("SALDO_ALLOW_FIXTURES"));
  assert.ok(report.forbiddenSet.includes("SALDO_EMAIL_TEST_CAPTURE_FILE"));
  assert.ok(report.forbiddenSet.some((entry) => entry.startsWith("GUS_BIR_ENV")));
});

test("guard: non-production env skips validation", () => {
  const report = validateProductionConfig({ SALDO_ENV: "staging" });
  assert.equal(report.production, false);
  assert.equal(report.ok, true);
});

/* ------------------------- demo/test scanner ------------------------ */

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

const TEST_HOOK_VARS = [
  "SALDO_ALLOW_FIXTURES",
  "SALDO_CRM_FIXTURE_FILE",
  "SALDO_LEGAL_FIXTURE_FILE",
  "SALDO_SIGN_SMS_FIXTURE_FILE",
  "SALDO_EMAIL_TEST_CAPTURE_FILE",
];

test("scanner: fixture/test env vars are referenced only behind the guard", () => {
  const allowed = new Set([
    "src/server/productionGuard.ts",
    "src/server/crm/service.ts",
    "src/server/legal-identity/service.ts",
    "src/server/sign-sms/service.ts",
    "src/server/auth/email.ts",
    "src/server/cases/service.ts",
  ]);
  const offenders: string[] = [];
  for (const file of sourceFiles("src")) {
    const text = readFileSync(file, "utf8");
    for (const name of TEST_HOOK_VARS) {
      if (text.includes(name) && !allowed.has(file)) offenders.push(`${file}:${name}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("scanner: no hard-coded demo accounts or seed passwords in production code", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles("src")) {
    const text = readFileSync(file, "utf8");
    if (/demo@|przykladowa@|password123|haslo123/i.test(text)) {
      offenders.push(file);
    }
  }
  assert.deepEqual(offenders, []);
});

/* --------------------------- savings finder -------------------------- */

const sub = (
  id: string,
  name: string,
  amountMinor: number,
  period: "monthly" | "yearly" = "monthly",
  status: "active" | "cancelled" = "active",
) => ({
  id,
  name,
  amountMinor,
  period,
  previousAmountMinor: null,
  nextRenewalDate: "2027-01-15",
  status,
});

test("savings: duplicate subscription names report the redundant yearly cost", () => {
  const savings = subscriptionSavings([
    sub("a", "Muzyka Premium", 19_99),
    sub("b", "muzyka premium", 19_99),
    sub("c", "Chmura", 9_99),
  ]);
  assert.equal(savings.length, 1);
  assert.equal(savings[0].kind, "duplicate-name");
  assert.equal(savings[0].potentialYearlySavingMinor, 19_99 * 12);
});

test("savings: same amount under different names is a possible double charge", () => {
  const savings = subscriptionSavings([
    sub("a", "Filmy A", 29_99),
    sub("b", "Filmy A Plus", 29_99),
    sub("c", "Inne", 10_00),
  ]);
  assert.equal(savings.length, 1);
  assert.equal(savings[0].kind, "duplicate-amount");
  assert.equal(savings[0].potentialYearlySavingMinor, 29_99 * 12);
});

test("savings: cancelled subscriptions and distinct services are ignored", () => {
  const savings = subscriptionSavings([
    sub("a", "Muzyka", 19_99),
    sub("b", "Muzyka", 19_99, "monthly", "cancelled"),
    sub("c", "Chmura", 9_99, "yearly"),
  ]);
  assert.deepEqual(savings, []);
});

/* ------------------------------ changelog ---------------------------- */

test("changelog: entries are bilingual, dated and newest first", () => {
  assert.ok(CHANGELOG.length >= 3);
  for (const entry of CHANGELOG) {
    assert.ok(entry.titlePl && entry.titleEn);
    assert.ok(entry.pointsPl.length > 0);
    assert.equal(entry.pointsPl.length, entry.pointsEn.length);
    assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/);
  }
  const dates = CHANGELOG.map((entry) => entry.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
  assert.equal(CHANGELOG[0].version, "1.10");
});
