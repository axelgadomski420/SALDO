import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTEGRATION_REGISTER,
  PRIVACY_REQUEST_STATUSES,
  computeMrr,
  isPrivacyRequestOverdue,
  validateAdminAction,
} from "../src/domain/admin.ts";

test("computeMrr: tylko active i past_due, suma brutto w groszach", () => {
  const mrr = computeMrr([
    { status: "active", priceGrossMinor: 9900 },
    { status: "past_due", priceGrossMinor: 14900 },
    { status: "trialing", priceGrossMinor: 9900 },
    { status: "canceled", priceGrossMinor: 49900 },
    { status: "incomplete", priceGrossMinor: 49900 },
    { status: "unpaid", priceGrossMinor: 49900 },
  ]);
  assert.equal(mrr, 24800);
});

test("computeMrr: brak ceny brutto liczy się jako 0, pusta lista daje 0", () => {
  assert.equal(computeMrr([{ status: "active", priceGrossMinor: null }]), 0);
  assert.equal(computeMrr([]), 0);
});

test("isPrivacyRequestOverdue: otwarte po terminie, zamknięte nigdy", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const past = "2026-12-01T12:00:00Z";
  const future = "2027-01-01T12:00:00Z";
  assert.equal(isPrivacyRequestOverdue({ status: "submitted", dueAt: past }, now), true);
  assert.equal(isPrivacyRequestOverdue({ status: "in_progress", dueAt: past }, now), true);
  assert.equal(isPrivacyRequestOverdue({ status: "submitted", dueAt: future }, now), false);
  assert.equal(isPrivacyRequestOverdue({ status: "completed", dueAt: past }, now), false);
  assert.equal(isPrivacyRequestOverdue({ status: "rejected", dueAt: past }, now), false);
  assert.deepEqual([...PRIVACY_REQUEST_STATUSES], [
    "submitted",
    "in_progress",
    "completed",
    "rejected",
  ]);
});

const REASON = "Uzasadnienie akcji administratora";

test("validateAdminAction: akcja niebezpieczna bez confirm jest odrzucana", () => {
  const result = validateAdminAction({
    action: "global-kill-switch",
    disabled: true,
    reason: REASON,
  });
  assert.equal(result.ok, false);
});

test("validateAdminAction: akcja niebezpieczna z krótkim powodem jest odrzucana", () => {
  const result = validateAdminAction({
    action: "task-retry",
    taskId: "00000000-0000-0000-0000-000000000000",
    confirm: true,
    reason: "krótki",
  });
  assert.equal(result.ok, false);
});

test("validateAdminAction: poprawna akcja niebezpieczna przechodzi", () => {
  const result = validateAdminAction({
    action: "global-kill-switch",
    disabled: true,
    confirm: true,
    reason: REASON,
  });
  assert.equal(result.ok, true);
  const retry = validateAdminAction({
    action: "task-retry",
    taskId: "00000000-0000-0000-0000-000000000000",
    confirm: true,
    reason: REASON,
  });
  assert.equal(retry.ok, true);
  const toggle = validateAdminAction({
    action: "announcement-set-active",
    announcementId: "00000000-0000-0000-0000-000000000000",
    active: false,
    confirm: true,
    reason: REASON,
  });
  assert.equal(toggle.ok, true);
});

test("validateAdminAction: global-kill-switch wymaga jawnego disabled", () => {
  const result = validateAdminAction({
    action: "global-kill-switch",
    confirm: true,
    reason: REASON,
  });
  assert.equal(result.ok, false);
});

test("validateAdminAction: announcement-create wymaga tytułu, treści i poziomu", () => {
  assert.equal(
    validateAdminAction({ action: "announcement-create", title: "ab", body: "Treść komunikatu", level: "info" }).ok,
    false,
  );
  assert.equal(
    validateAdminAction({ action: "announcement-create", title: "Tytuł", body: "x", level: "info" }).ok,
    false,
  );
  assert.equal(
    validateAdminAction({ action: "announcement-create", title: "Tytuł", body: "Treść", level: "urgent" }).ok,
    false,
  );
  assert.equal(
    validateAdminAction({ action: "announcement-create", title: "Tytuł", body: "Treść komunikatu", level: "warning" }).ok,
    true,
  );
});

test("validateAdminAction: privacy-request-status — słownik statusów i notatka przy zamknięciu", () => {
  const id = "00000000-0000-0000-0000-000000000000";
  assert.equal(
    validateAdminAction({ action: "privacy-request-status", requestId: id, status: "in_progress" }).ok,
    true,
  );
  assert.equal(
    validateAdminAction({ action: "privacy-request-status", requestId: id, status: "unknown" }).ok,
    false,
  );
  assert.equal(
    validateAdminAction({ action: "privacy-request-status", requestId: id, status: "completed" }).ok,
    false,
  );
  assert.equal(
    validateAdminAction({
      action: "privacy-request-status",
      requestId: id,
      status: "rejected",
      resolutionNote: "Żądanie bezzasadne — brak podstawy.",
    }).ok,
    true,
  );
});

test("validateAdminAction: nieznana akcja i brak akcji są odrzucane", () => {
  assert.equal(validateAdminAction({ action: "drop-database" }).ok, false);
  assert.equal(validateAdminAction({}).ok, false);
  assert.equal(validateAdminAction(null).ok, false);
  assert.equal(validateAdminAction("announcement-create").ok, false);
});

test("INTEGRATION_REGISTER: 26 wpisów o unikalnych id i statusach ze słownika", () => {
  assert.equal(INTEGRATION_REGISTER.length, 26);
  const ids = new Set(INTEGRATION_REGISTER.map((entry) => entry.id));
  assert.equal(ids.size, INTEGRATION_REGISTER.length);
  const statuses = new Set([
    "IMPLEMENTED_AND_VERIFIED",
    "IMPLEMENTED_BUT_UNVERIFIED",
    "DOCUMENTED_NOT_IMPLEMENTED",
    "ACCESS_REQUIRES_AGREEMENT",
    "NO_PUBLIC_API",
    "BLOCKED",
  ]);
  for (const entry of INTEGRATION_REGISTER) {
    assert.ok(statuses.has(entry.status), `status spoza słownika: ${entry.id}`);
    assert.ok(entry.label.length > 0);
    assert.ok(Array.isArray(entry.envKeys));
  }
  const verified = INTEGRATION_REGISTER.filter(
    (entry) => entry.status === "IMPLEMENTED_AND_VERIFIED",
  ).map((entry) => entry.id);
  assert.deepEqual(verified.sort(), ["nbp", "vat-whitelist"]);
});
