import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  PROFILE_DASHBOARDS,
  autonomyGate,
  inQuietHours,
  notificationDecision,
  operationStateFor,
  profileOfKind,
  recognizeIntent,
  summarizeApprovals,
} from "../src/domain/command.ts";
import { can } from "../src/domain/organizations.ts";

test("command: rozpoznanie intencji ZUS z dowodami i datą", () => {
  const result = recognizeIntent(
    "Dostałem pismo z ZUS o zasiłku chorobowym, termin 2027-01-15, nie wiem co robić",
  );
  assert.equal(result.intent, "zus");
  assert.equal(result.category, "zus");
  assert.ok(result.institution?.includes("ZUS") || result.institution?.includes("Ubezpieczeń"));
  assert.ok(result.confidence >= 60 && result.confidence <= 95);
  assert.ok(result.evidence.length >= 2);
  assert.deepEqual(result.detectedDates, ["2027-01-15"]);
  assert.equal(result.aiVerified, false);
});

test("command: reklamacja i najem rozpoznane, nieznane uczciwie niskie", () => {
  assert.equal(recognizeIntent("Chcę złożyć reklamację uszkodzonego towaru").intent, "complaint");
  assert.equal(recognizeIntent("Wynajmujący nie zwraca kaucji za najem").intent, "housing");
  const unknown = recognizeIntent("cześć, co słychać");
  assert.equal(unknown.intent, "other");
  assert.ok(unknown.confidence <= 40);
});

test("command: stany operacji rozróżniają sugestię, zgodę i potwierdzenie", () => {
  assert.equal(operationStateFor("command", "awaiting_approval"), "awaiting_consent");
  assert.equal(operationStateFor("pcafe", "planned"), "prepared");
  assert.equal(operationStateFor("pcafe", "evaluated"), "confirmed");
  assert.equal(operationStateFor("pcafe", "needs_reconciliation"), "needs_user");
  assert.equal(operationStateFor("posting", "proposed"), "awaiting_consent");
  assert.equal(operationStateFor("match", "confirmed"), "confirmed");
  assert.equal(operationStateFor("learning", "propose"), "suggestion");
  assert.equal(operationStateFor("operator", "failed"), "error");
  assert.equal(operationStateFor("mailbox", "draft"), "prepared");
});

test("command: poziomy autonomii i kill switch bramkują wykonanie", () => {
  assert.equal(autonomyGate({ level: 0, enabled: true, action: "observe" }).allowed, true);
  assert.equal(autonomyGate({ level: 0, enabled: true, action: "prepare" }).allowed, false);
  assert.equal(autonomyGate({ level: 2, enabled: true, action: "prepare" }).allowed, true);
  assert.equal(autonomyGate({ level: 2, enabled: true, action: "approve-execute" }).allowed, false);
  assert.equal(autonomyGate({ level: 3, enabled: true, action: "approve-execute" }).allowed, true);
  // Kill switch overrides every level except observe.
  assert.equal(autonomyGate({ level: 5, enabled: false, action: "prepare" }).allowed, false);
  assert.equal(autonomyGate({ level: 5, enabled: false, action: "observe" }).allowed, true);
  // Delegated execution needs a mandate, level alone is not enough.
  assert.equal(
    autonomyGate({ level: 4, enabled: true, action: "delegated-execute" }).allowed,
    false,
  );
  assert.equal(
    autonomyGate({ level: 4, enabled: true, action: "delegated-execute", hasActiveMandate: true }).allowed,
    true,
  );
});

test("command: powiadomienia dedupe cooldown, cisza nocna, SMS nieskonfigurowany", () => {
  const prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES, email: true, push: true, sms: true };
  assert.equal(inQuietHours(23, prefs), true);
  assert.equal(inQuietHours(3, prefs), true);
  assert.equal(inQuietHours(12, prefs), false);

  const night = notificationDecision({
    priority: "normal", prefs, hourWarsaw: 23,
    lastSameDedupeMinutesAgo: null, emailConfigured: true, pushConfigured: true,
  });
  assert.equal(night.deliver, true);
  assert.equal(night.channels.find((c) => c.channel === "email")?.status, "quiet_hours");
  assert.equal(night.channels.find((c) => c.channel === "in_app")?.status, "deliver");
  assert.equal(night.channels.find((c) => c.channel === "sms")?.status, "not_configured");

  const cooldown = notificationDecision({
    priority: "high", prefs, hourWarsaw: 12,
    lastSameDedupeMinutesAgo: 10, emailConfigured: true, pushConfigured: false,
  });
  assert.equal(cooldown.deliver, false);
  assert.match(cooldown.suppressedReasonPl ?? "", /Cooldown/);

  const critical = notificationDecision({
    priority: "critical", prefs, hourWarsaw: 23,
    lastSameDedupeMinutesAgo: 1, emailConfigured: false, pushConfigured: false,
  });
  assert.equal(critical.deliver, true);
  assert.equal(critical.channels.find((c) => c.channel === "email")?.status, "not_configured");

  const low = notificationDecision({
    priority: "low", prefs, hourWarsaw: 12,
    lastSameDedupeMinutesAgo: null, emailConfigured: true, pushConfigured: true,
  });
  assert.equal(low.deliver, false);

  // Etap D: skonfigurowany JustSend -> SMS deliver poza ciszą nocną,
  // quiet_hours w ciszy (jak e-mail/push), krytyczne przebija ciszę.
  const smsDay = notificationDecision({
    priority: "high", prefs, hourWarsaw: 12,
    lastSameDedupeMinutesAgo: null, emailConfigured: true,
    pushConfigured: true, smsConfigured: true,
  });
  assert.equal(smsDay.channels.find((c) => c.channel === "sms")?.status, "deliver");
  const smsNight = notificationDecision({
    priority: "high", prefs, hourWarsaw: 23,
    lastSameDedupeMinutesAgo: null, emailConfigured: true,
    pushConfigured: true, smsConfigured: true,
  });
  assert.equal(smsNight.channels.find((c) => c.channel === "sms")?.status, "quiet_hours");
  const smsCritical = notificationDecision({
    priority: "critical", prefs, hourWarsaw: 23,
    lastSameDedupeMinutesAgo: null, emailConfigured: true,
    pushConfigured: true, smsConfigured: true,
  });
  assert.equal(smsCritical.channels.find((c) => c.channel === "sms")?.status, "deliver");
});

test("command: dashboardy czterech profili i mapowanie rodzajów", () => {
  assert.equal(profileOfKind("personal"), "PRIVATE");
  assert.equal(profileOfKind("jdg"), "JDG");
  assert.equal(profileOfKind("company"), "COMPANY");
  assert.equal(profileOfKind("ngo"), "FOUNDATION");
  for (const profile of ["PRIVATE", "JDG", "COMPANY", "FOUNDATION"] as const) {
    assert.ok(PROFILE_DASHBOARDS[profile].length >= 5);
    for (const section of PROFILE_DASHBOARDS[profile]) {
      assert.ok(section.href.startsWith("/"));
      assert.ok(section.emptyNextStepPl.length > 10);
    }
  }
  assert.ok(PROFILE_DASHBOARDS.FOUNDATION.some((s) => s.id === "firewall"));
  assert.ok(PROFILE_DASHBOARDS.PRIVATE.some((s) => s.id === "pit"));
});

test("command: agregacja kolejki zatwierdzeń i uprawnienia", () => {
  const summary = summarizeApprovals([
    { source: "pcafe", id: "1", title: "a", state: "awaiting_consent", createdAt: "2026-12-14", href: "/autonomy" },
    { source: "posting", id: "2", title: "b", state: "awaiting_consent", createdAt: "2026-12-14", href: "/accounting" },
    { source: "learning", id: "3", title: "c", state: "suggestion", createdAt: "2026-12-14", href: "/memory" },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.byState.awaiting_consent, 2);
  assert.equal(summary.bySource.pcafe, 1);
  assert.equal(can("owner", "command:manage"), true);
  assert.equal(can("viewer", "command:read"), true);
  assert.equal(can("viewer", "command:manage"), false);
  assert.equal(can("agent", "command:manage"), false);
});
