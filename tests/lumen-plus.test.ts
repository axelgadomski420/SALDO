import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  notificationDecision,
  type ApprovalItem,
} from "../src/domain/command.ts";
import {
  BUILTIN_CHASE_TEMPLATES,
  CORE_VOICE_BRIDGE_AVAILABLE,
  DEFAULT_ESCALATION_POLICY,
  buildDigestSummary,
  buildMonthManifest,
  categoryBreaksQuiet,
  categoryForDeadlineKind,
  digestTitlePl,
  evaluateEscalation,
  focusQueueOrder,
  maskAmountsForPresentation,
  renderChaseTemplate,
  safePackagePath,
  voiceChannelStatus,
  warsawWeekStart,
  type DigestSourceItem,
} from "../src/domain/lumenPlus.ts";

/* --------------------- quiet hours & categories --------------------- */

const baseDecision = {
  prefs: { ...DEFAULT_NOTIFICATION_PREFERENCES, email: true, push: true, sms: true },
  lastSameDedupeMinutesAgo: null,
  emailConfigured: true,
  pushConfigured: true,
  smsConfigured: true,
};

test("lumen+: quiet hours suppress non-critical external channels", () => {
  const decision = notificationDecision({
    ...baseDecision,
    priority: "normal",
    hourWarsaw: 23,
  });
  assert.equal(decision.deliver, true);
  const external = decision.channels.filter((c) => c.channel !== "in_app");
  assert.ok(external.every((c) => c.status === "quiet_hours"));
  assert.equal(
    decision.channels.find((c) => c.channel === "in_app")?.status,
    "deliver",
  );
});

test("lumen+: a breaking category delivers through quiet hours", () => {
  const decision = notificationDecision({
    ...baseDecision,
    priority: "normal",
    hourWarsaw: 23,
    categoryBreaksQuiet: categoryBreaksQuiet(
      "statutory_deadline",
      DEFAULT_NOTIFICATION_PREFERENCES.breakQuietCategories,
    ),
  });
  const external = decision.channels.filter((c) => c.channel !== "in_app");
  assert.ok(external.every((c) => c.status === "deliver"));
});

test("lumen+: non-breaking category stays quiet; critical always delivers", () => {
  const finding = notificationDecision({
    ...baseDecision,
    priority: "high",
    hourWarsaw: 2,
    categoryBreaksQuiet: categoryBreaksQuiet(
      "finding",
      DEFAULT_NOTIFICATION_PREFERENCES.breakQuietCategories,
    ),
  });
  assert.ok(
    finding.channels
      .filter((c) => c.channel !== "in_app")
      .every((c) => c.status === "quiet_hours"),
  );
  const critical = notificationDecision({
    ...baseDecision,
    priority: "critical",
    hourWarsaw: 2,
  });
  assert.ok(
    critical.channels
      .filter((c) => c.channel !== "in_app")
      .every((c) => c.status === "deliver"),
  );
});

test("lumen+: deadline kind maps to category honestly", () => {
  assert.equal(categoryForDeadlineKind("statutory"), "statutory_deadline");
  assert.equal(categoryForDeadlineKind("official"), "general");
  assert.equal(categoryForDeadlineKind("ai_predicted"), "general");
});

/* ------------------------------ digest ------------------------------ */

function digestItem(
  id: string,
  category: DigestSourceItem["category"],
  priority: DigestSourceItem["priority"],
  createdAt: string,
): DigestSourceItem {
  return { id, category, priority, title: `t-${id}`, body: "", href: null, createdAt };
}

test("lumen+: digest is built only from given items, counted and ordered", () => {
  const items = [
    digestItem("a", "general", "normal", "2026-12-15T07:00:00Z"),
    digestItem("b", "security", "critical", "2026-12-15T06:00:00Z"),
    digestItem("c", "statutory_deadline", "high", "2026-12-15T08:00:00Z"),
    digestItem("d", "general", "normal", "2026-12-15T09:00:00Z"),
  ];
  const summary = buildDigestSummary(items);
  assert.equal(summary.itemCount, 4);
  assert.equal(summary.byCategory.security, 1);
  assert.equal(summary.byCategory.statutory_deadline, 1);
  assert.equal(summary.byPriority.critical, 1);
  // critical first, then high, then normal newest-first
  assert.deepEqual(
    summary.items.map((i) => i.id),
    ["b", "c", "d", "a"],
  );
  // deterministic: same input, same digest
  assert.deepEqual(buildDigestSummary(items), summary);
  assert.equal(buildDigestSummary([]).itemCount, 0);
});

test("lumen+: digest title is honest Polish pluralisation", () => {
  assert.equal(digestTitlePl(0), "Podsumowanie dnia: brak nowych powiadomień");
  assert.equal(digestTitlePl(1), "Podsumowanie dnia: 1 powiadomienie");
  assert.equal(digestTitlePl(3), "Podsumowanie dnia: 3 powiadomienia");
  assert.equal(digestTitlePl(7), "Podsumowanie dnia: 7 powiadomień");
});

/* ---------------------------- focus mode ---------------------------- */

function approval(id: string, state: ApprovalItem["state"], createdAt: string): ApprovalItem {
  return {
    id,
    state,
    kind: "posting",
    titlePl: `Pozycja ${id}`,
    bodyPl: "",
    createdAt,
    amountMinor: null,
    href: null,
  } as unknown as ApprovalItem;
}

test("lumen+: focus mode keeps every queue item (nothing hidden)", () => {
  const items = [
    approval("1", "suggestion", "2026-12-15T08:00:00Z"),
    approval("2", "awaiting_consent", "2026-12-15T09:00:00Z"),
    approval("3", "needs_user", "2026-12-15T07:00:00Z"),
    approval("4", "prepared", "2026-12-15T06:00:00Z"),
    approval("5", "in_progress", "2026-12-15T05:00:00Z"),
    approval("6", "error", "2026-12-15T04:00:00Z"),
    approval("7", "awaiting_consent", "2026-12-15T03:00:00Z"),
  ];
  const ordered = focusQueueOrder(items);
  assert.equal(ordered.length, items.length);
  assert.deepEqual(
    [...ordered].map((i) => i.id).sort(),
    items.map((i) => i.id).sort(),
  );
  // decisions first, longest waiting first inside the state
  assert.equal(ordered[0].id, "7");
  assert.equal(ordered[1].id, "2");
  assert.equal(ordered[2].id, "3");
});

/* -------------------------- chase templates ------------------------- */

test("lumen+: chase template substitutes case fields, unknown tokens stay visible", () => {
  const rendered = renderChaseTemplate(
    "Dla {klient} za {okres} brakuje: {pozycja}. — {biuro} ({nieznany})",
    {
      clientName: "Klient Sp. z o.o.",
      period: "2026-11",
      itemLabel: "wyciąg bankowy",
      officeName: "Biuro SALDO",
    },
  );
  assert.equal(
    rendered,
    "Dla Klient Sp. z o.o. za 2026-11 brakuje: wyciąg bankowy. — Biuro SALDO ({nieznany})",
  );
});

test("lumen+: builtin chase templates exist in PL and EN with all tokens", () => {
  const pl = BUILTIN_CHASE_TEMPLATES.filter((t) => t.language === "pl");
  const en = BUILTIN_CHASE_TEMPLATES.filter((t) => t.language === "en");
  assert.ok(pl.length >= 3 && en.length >= 2);
  for (const template of BUILTIN_CHASE_TEMPLATES) {
    for (const token of ["{klient}", "{okres}", "{pozycja}", "{biuro}"]) {
      assert.ok(
        template.body.includes(token) || template.subject.includes(token),
        `${template.id} misses ${token}`,
      );
    }
  }
});

/* --------------------------- month package -------------------------- */

test("lumen+: month manifest carries checksums and totals, sorted by path", () => {
  const manifest = buildMonthManifest({
    organizationId: "org-1",
    organizationName: "Klient Sp. z o.o.",
    period: "2026-11",
    generatedAt: "2026-12-15T10:00:00Z",
    entries: [
      { path: "b.csv", sizeBytes: 10, sha256: "b".repeat(64) },
      { path: "a.csv", sizeBytes: 5, sha256: "a".repeat(64) },
    ],
  });
  assert.equal(manifest.format, "saldo-month-package/1");
  assert.equal(manifest.fileCount, 2);
  assert.equal(manifest.totalBytes, 15);
  assert.deepEqual(
    manifest.files.map((f) => f.path),
    ["a.csv", "b.csv"],
  );
  assert.equal(manifest.files[0].sha256, "a".repeat(64));
});

test("lumen+: package paths cannot traverse out of the ZIP", () => {
  assert.equal(safePackagePath("../etc/passwd"), "etc/passwd");
  assert.equal(safePackagePath("a\\b\\..\\c.csv"), "a/b/c.csv");
  assert.equal(safePackagePath("/abs/path.csv"), "abs/path.csv");
  assert.equal(safePackagePath(""), "plik");
});

/* ------------------------------- team ------------------------------- */

test("lumen+: presentation masking hides amounts but keeps the text", () => {
  const masked = maskAmountsForPresentation(
    "Faktura na 1 234,56 zł oraz zaliczka 500,00 PLN do zwrotu",
  );
  assert.ok(!masked.includes("1 234,56"));
  assert.ok(!masked.includes("500,00"));
  assert.ok(masked.includes("Faktura na"));
  assert.ok(masked.includes("do zwrotu"));
});

test("lumen+: Warsaw week start is the Monday of the week", () => {
  // 2026-12-15 is a Tuesday; its Monday is 2026-12-14.
  assert.equal(warsawWeekStart(new Date("2026-12-15T10:00:00Z")), "2026-12-14");
  // Sunday 2026-12-20 belongs to the same week.
  assert.equal(warsawWeekStart(new Date("2026-12-20T10:00:00Z")), "2026-12-14");
  // Monday itself.
  assert.equal(warsawWeekStart(new Date("2026-12-14T00:30:00Z")), "2026-12-14");
});

/* ---------------------------- escalation ---------------------------- */

test("lumen+: voice bridge is honestly unavailable today", () => {
  assert.equal(CORE_VOICE_BRIDGE_AVAILABLE, false);
  const status = voiceChannelStatus({ coreConfigured: false });
  assert.equal(status.code, "not_configured");
  assert.ok(status.labelPl.includes("połączenia nie są wykonywane"));
  const withCore = voiceChannelStatus({ coreConfigured: true });
  assert.equal(withCore.code, "bridge_unavailable");
});

test("lumen+: escalation without CORE config reports the status and falls back", () => {
  const decision = evaluateEscalation({
    candidate: {
      kind: "statutory_deadline",
      subjectRef: "case_deadline:x",
      hoursUntil: 5,
      attemptsToday: 0,
    },
    policy: DEFAULT_ESCALATION_POLICY,
    hourWarsaw: 12,
    voice: voiceChannelStatus({ coreConfigured: false }),
  });
  assert.equal(decision.escalate, true);
  assert.equal(decision.sendFallback, true);
  assert.equal(decision.status, "voice_not_configured");
  assert.ok(decision.reasonPl.includes("fallback"));
});

test("lumen+: escalation respects thresholds, quiet hours and attempt caps", () => {
  const voice = voiceChannelStatus({ coreConfigured: true });
  // statutory deadline too far away → no escalation
  const far = evaluateEscalation({
    candidate: { kind: "statutory_deadline", subjectRef: "d1", hoursUntil: 72, attemptsToday: 0 },
    policy: DEFAULT_ESCALATION_POLICY,
    hourWarsaw: 12,
    voice,
  });
  assert.equal(far.escalate, false);
  assert.equal(far.status, "skipped");
  // night: non-security trigger is held
  const night = evaluateEscalation({
    candidate: { kind: "pcafe_wait", subjectRef: "p1", waitingHours: 20, attemptsToday: 0 },
    policy: DEFAULT_ESCALATION_POLICY,
    hourWarsaw: 23,
    voice,
  });
  assert.equal(night.status, "suppressed_quiet");
  // security breaks the night quiet
  const security = evaluateEscalation({
    candidate: { kind: "security", subjectRef: "s1", attemptsToday: 0 },
    policy: DEFAULT_ESCALATION_POLICY,
    hourWarsaw: 23,
    voice,
  });
  assert.equal(security.escalate, true);
  assert.equal(security.status, "voice_not_configured");
  // attempts exhausted
  const exhausted = evaluateEscalation({
    candidate: { kind: "security", subjectRef: "s1", attemptsToday: 3 },
    policy: DEFAULT_ESCALATION_POLICY,
    hourWarsaw: 12,
    voice,
  });
  assert.equal(exhausted.status, "attempts_exhausted");
  // policy disabled
  const disabled = evaluateEscalation({
    candidate: { kind: "security", subjectRef: "s1", attemptsToday: 0 },
    policy: { ...DEFAULT_ESCALATION_POLICY, enabled: false },
    hourWarsaw: 12,
    voice,
  });
  assert.equal(disabled.status, "skipped");
});

/* ------------------------- LUMEN+ style contract -------------------- */

test("lumen+: flow beam is transform/opacity only and frozen for reduced motion", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  assert.ok(css.includes(".lumen-flow-beam"));
  assert.ok(css.includes("@keyframes lumen-flow-sweep"));
  const keyframes = css.slice(
    css.indexOf("@keyframes lumen-flow-sweep"),
    css.indexOf("@keyframes lumen-flow-sweep") + 400,
  );
  assert.ok(keyframes.includes("transform"));
  assert.ok(!/width|height|top|left/.test(keyframes));
  // reduced motion freezes the beam and breathing skeletons
  assert.ok(css.includes("prefers-reduced-motion: reduce"));
  // breathing skeleton replaces the pulse
  assert.ok(css.includes("@keyframes skeleton-breathe"));
  // view transitions defined with a graceful name
  assert.ok(css.includes("::view-transition-old(root)"));
});
