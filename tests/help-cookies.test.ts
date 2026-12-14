import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  ALL_OPTIONAL_CONSENT,
  COOKIE_POLICY_VERSION,
  COOKIE_REGISTRY,
  NO_OPTIONAL_CONSENT,
  categoriesInUse,
  categoryIsUnused,
  consentNeedsDecision,
  functionalCleanupTargets,
  normalizeCookieChoice,
  optionalScriptsAllowed,
  parseCookieConsent,
  privacyOperatorConfig,
  serializeCookieConsent,
} from "../src/domain/cookies.ts";
import {
  ALL_HELP_TASKS,
  HELP_LINKS_BY_SCREEN,
  HELP_SECTIONS,
  helpTaskById,
  searchHelp,
} from "../src/domain/help.ts";
import { LEGAL_DOCUMENT_VERSION } from "../src/domain/privacy.ts";

/* ------------------------------ Cookies ------------------------------ */

test("cookie registry matches the cookies the code actually sets", () => {
  const root = new URL("../src/", import.meta.url).pathname;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name)) files.push(path);
    }
  };
  walk(root);
  const source = files.map((f) => readFileSync(f, "utf8")).join("\n");
  const used = new Set(
    [...source.matchAll(/saldo_[a-z_]+/g)].map((m) => m[0]),
  );
  // saldo_* identifiers that are not cookies/storage keys.
  for (const notCookie of ["saldo_session_cookie", "saldo_"]) used.delete(notCookie);
  const registered = new Set(COOKIE_REGISTRY.map((e) => e.name));
  for (const name of used) {
    if (name.startsWith("saldo_") && !registered.has(name)) {
      // Only cookie-shaped names matter; env-style SALDO_* are uppercase.
      assert.ok(
        ![...registered].some((r) => name.startsWith(r)),
        `cookie-like name used in code but missing from registry: ${name}`,
      );
    }
  }
  for (const required of ["saldo_session", "saldo_locale", "saldo_theme"]) {
    assert.ok(registered.has(required), `registry must list ${required}`);
    assert.ok(used.has(required), `code must actually use ${required}`);
  }
  // Necessary is exactly the session cookie and the consent record itself.
  assert.deepEqual(
    COOKIE_REGISTRY.filter((e) => e.category === "necessary").map((e) => e.name),
    ["saldo_session", "saldo-cookie-consent"],
  );
});

test("analytics and marketing categories are honestly unused today", () => {
  assert.equal(categoryIsUnused("analytics"), true);
  assert.equal(categoryIsUnused("marketing"), true);
  assert.equal(categoryIsUnused("necessary"), false);
  assert.equal(categoryIsUnused("functional"), false);
  assert.deepEqual(categoriesInUse(), ["necessary", "functional"]);
});

test("consent record: serialize/parse round-trip and version gate", () => {
  const record = serializeCookieConsent(ALL_OPTIONAL_CONSENT, new Date("2026-12-14T10:00:00Z"));
  assert.equal(record.version, COOKIE_POLICY_VERSION);
  assert.equal(COOKIE_POLICY_VERSION, LEGAL_DOCUMENT_VERSION);
  const parsed = parseCookieConsent(JSON.stringify(record));
  assert.deepEqual(parsed, record);
  assert.equal(consentNeedsDecision(parsed), false);
  assert.equal(consentNeedsDecision(null), true);
  assert.equal(
    consentNeedsDecision({ ...record, version: "1900-01-01-old" }),
    true,
    "an old policy version re-asks",
  );
  assert.equal(parseCookieConsent("not json"), null);
  assert.equal(parseCookieConsent("{}"), null);
  assert.equal(parseCookieConsent(null), null);
});

test("no optional script may load before consent (default deny)", () => {
  assert.equal(optionalScriptsAllowed(null, "analytics"), false);
  const none = serializeCookieConsent(NO_OPTIONAL_CONSENT);
  assert.equal(optionalScriptsAllowed(none, "functional"), false);
  const all = serializeCookieConsent(ALL_OPTIONAL_CONSENT);
  assert.equal(optionalScriptsAllowed(all, "marketing"), true);
  assert.equal(
    optionalScriptsAllowed({ ...all, version: "old" }, "marketing"),
    false,
  );
});

test("choice normalization never invents consent", () => {
  assert.deepEqual(normalizeCookieChoice(undefined), NO_OPTIONAL_CONSENT);
  assert.deepEqual(normalizeCookieChoice("yes"), NO_OPTIONAL_CONSENT);
  assert.deepEqual(
    normalizeCookieChoice({ functional: true, analytics: "true", marketing: 1 }),
    { functional: true, analytics: false, marketing: false },
  );
});

test("functional withdrawal cleanup targets only functional storage", () => {
  const targets = functionalCleanupTargets();
  assert.deepEqual(targets.cookies.sort(), ["saldo_locale", "saldo_theme"]);
  assert.deepEqual(targets.localStorageKeys, ["saldo-install-dismissed"]);
  assert.ok(!targets.cookies.includes("saldo_session"));
});

test("operator privacy config: placeholders, never invented contacts", () => {
  const empty = privacyOperatorConfig({});
  assert.equal(empty.adminEmail, null);
  assert.equal(empty.dpo.appointed, false);
  const filled = privacyOperatorConfig({
    PRIVACY_ADMIN_EMAIL: "rodo@example.invalid",
    PRIVACY_DPO_NAME: "Jan Testowy",
    PRIVACY_DPO_EMAIL: "iod@example.invalid",
  });
  assert.equal(filled.adminEmail, "rodo@example.invalid");
  assert.equal(filled.dpo.appointed, true);
});

/* -------------------------------- Help -------------------------------- */

test("help centre: sections, tasks, bilingual steps and screenshots exist", () => {
  assert.ok(HELP_SECTIONS.length >= 5);
  assert.ok(ALL_HELP_TASKS.length >= 12);
  const ids = new Set<string>();
  for (const task of ALL_HELP_TASKS) {
    assert.ok(!ids.has(task.id), `duplicate task id ${task.id}`);
    ids.add(task.id);
    assert.ok(task.stepsPl.length >= 3 && task.stepsEn.length >= 3, task.id);
    assert.equal(task.stepsPl.length, task.stepsEn.length, task.id);
    assert.ok(task.titlePl && task.titleEn && task.summaryPl && task.summaryEn);
    if (task.screenshot) {
      assert.ok(task.screenshot.startsWith("/guide/"), task.id);
      const file = new URL(`../public${task.screenshot}`, import.meta.url);
      assert.ok(readFileSync(file).length > 1000, `screenshot missing: ${task.id}`);
    }
  }
  for (const pwa of ["pwa-android", "pwa-ios", "pwa-desktop-push"]) {
    assert.ok(helpTaskById(pwa), `PWA task ${pwa} present`);
  }
});

test("help search: diacritics-insensitive, both languages, empty = all", () => {
  assert.ok(searchHelp("faktura").some((t) => t.id === "create-invoice"));
  assert.ok(searchHelp("ksiegowosc").some((t) => t.id === "approve-posting"));
  assert.ok(searchHelp("instalacja iphone").some((t) => t.id === "pwa-ios"));
  assert.ok(searchHelp("MFA").some((t) => t.id === "security-mfa"));
  assert.ok(searchHelp("cookies").some((t) => t.id === "privacy-rights"));
  assert.equal(searchHelp("").length, ALL_HELP_TASKS.length);
  assert.equal(searchHelp("zzz-nonexistent-word").length, 0);
});

test("contextual help links point at real tasks and screens", () => {
  for (const [screen, taskId] of Object.entries(HELP_LINKS_BY_SCREEN)) {
    const task = helpTaskById(taskId);
    assert.ok(task, `help link ${screen} → missing task ${taskId}`);
    assert.equal(task?.screenPath, screen);
  }
});
