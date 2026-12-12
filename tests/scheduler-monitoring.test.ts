import assert from "node:assert/strict";
import test from "node:test";
import {
  alertSuppressed,
  buildSentryEnvelope,
  parseSentryDsn,
  renderPrometheus,
  scrubForMonitoring,
  scrubMessage,
  shouldSample,
} from "../src/domain/monitoring.ts";
import {
  SYSTEM_JOBS,
  dueSlots,
  isPlatformAdmin,
  latestSlotAtOrBefore,
  nextSlotAfter,
  parsePlatformAdmins,
  planDispatch,
  systemJob,
  warsawParts,
  warsawWallToUtc,
} from "../src/domain/scheduler.ts";
import { rateLimitRulesFor } from "../src/server/security/rateLimit.ts";

test("scheduler registry covers the system jobs with policies", () => {
  const ids = SYSTEM_JOBS.map((job) => job.id);
  for (const expected of [
    "operator-due",
    "briefings",
    "monthly-reports",
    "backup",
    "privacy-purge",
    "forecast-evaluation",
    "ai-catalog-refresh",
  ]) {
    assert.ok(ids.includes(expected), `missing job ${expected}`);
  }
  assert.equal(systemJob("backup")?.missedPolicy, "run-once-late");
  assert.equal(systemJob("operator-due")?.missedPolicy, "skip");
  assert.equal(systemJob("ai-catalog-refresh")?.optional, true);
  assert.equal(systemJob("nope"), null);
});

test("interval slots align to boundaries", () => {
  const job = systemJob("operator-due")!;
  const now = new Date("2026-12-13T10:07:30Z");
  assert.equal(
    latestSlotAtOrBefore(job, now)?.toISOString(),
    "2026-12-13T10:05:00.000Z",
  );
  assert.equal(
    nextSlotAfter(job, now).toISOString(),
    "2026-12-13T10:10:00.000Z",
  );
});

test("daily slots follow Europe/Warsaw across DST", () => {
  const job = systemJob("backup")!; // 02:30 Warsaw
  // Winter (CET, UTC+1): 02:30 Warsaw = 01:30 UTC.
  const winter = latestSlotAtOrBefore(job, new Date("2026-01-15T12:00:00Z"));
  assert.equal(winter?.toISOString(), "2026-01-15T01:30:00.000Z");
  // Summer (CEST, UTC+2): 02:30 Warsaw = 00:30 UTC.
  const summer = latestSlotAtOrBefore(job, new Date("2026-07-15T12:00:00Z"));
  assert.equal(summer?.toISOString(), "2026-07-15T00:30:00.000Z");
  // Before today's slot, the latest slot is yesterday's.
  const early = latestSlotAtOrBefore(job, new Date("2026-01-15T00:00:00Z"));
  assert.equal(early?.toISOString(), "2026-01-14T01:30:00.000Z");
  assert.equal(
    nextSlotAfter(job, new Date("2026-01-15T00:00:00Z")).toISOString(),
    "2026-01-15T01:30:00.000Z",
  );
  // Wall-clock round trip on both sides of the spring transition.
  for (const [y, m, d] of [
    [2026, 3, 28],
    [2026, 3, 30],
    [2026, 10, 24],
    [2026, 10, 26],
  ] as const) {
    const utc = warsawWallToUtc(y, m, d, 6, 20);
    const parts = warsawParts(utc);
    assert.deepEqual(
      [parts.year, parts.month, parts.day, parts.hour, parts.minute],
      [y, m, d, 6, 20],
    );
  }
});

test("dueSlots: first dispatch only current slot, then missed accumulate", () => {
  const job = systemJob("briefings")!; // every 15 min
  const now = new Date("2026-12-13T10:07:00Z");
  const first = dueSlots(job, null, now);
  assert.deepEqual(
    first.slots.map((s) => s.toISOString()),
    ["2026-12-13T10:00:00.000Z"],
  );
  const missed = dueSlots(job, new Date("2026-12-13T09:00:00Z"), now);
  assert.deepEqual(
    missed.slots.map((s) => s.toISOString()),
    [
      "2026-12-13T09:15:00.000Z",
      "2026-12-13T09:30:00.000Z",
      "2026-12-13T09:45:00.000Z",
      "2026-12-13T10:00:00.000Z",
    ],
  );
  const none = dueSlots(job, new Date("2026-12-13T10:00:00Z"), now);
  assert.equal(none.slots.length, 0);
});

test("planDispatch: run-once-late collapses missed slots", () => {
  const job = systemJob("backup")!;
  const due = [
    new Date("2026-12-11T01:30:00Z"),
    new Date("2026-12-12T01:30:00Z"),
    new Date("2026-12-13T01:30:00Z"),
  ];
  const plan = planDispatch(job, due, new Date("2026-12-13T09:00:00Z"));
  assert.equal(plan.runSlot?.toISOString(), "2026-12-13T01:30:00.000Z");
  assert.equal(plan.skippedSlots.length, 2);
});

test("planDispatch: skip policy drops stale slots, runs fresh ones", () => {
  const job = systemJob("operator-due")!;
  const stale = planDispatch(
    job,
    [new Date("2026-12-13T09:55:00Z")],
    new Date("2026-12-13T10:07:00Z"),
  );
  assert.equal(stale.runSlot, null);
  assert.equal(stale.skippedSlots.length, 1);
  const fresh = planDispatch(
    job,
    [new Date("2026-12-13T10:05:00Z")],
    new Date("2026-12-13T10:06:00Z"),
  );
  assert.equal(fresh.runSlot?.toISOString(), "2026-12-13T10:05:00.000Z");
  const empty = planDispatch(job, [], new Date());
  assert.equal(empty.runSlot, null);
});

test("platform admin allowlist parsing", () => {
  const admins = parsePlatformAdmins(" Owner@Example.com , ops@example.com, junk ");
  assert.ok(admins.has("owner@example.com"));
  assert.ok(admins.has("ops@example.com"));
  assert.equal(admins.size, 2);
  assert.ok(isPlatformAdmin("OWNER@example.com", "owner@example.com"));
  assert.ok(!isPlatformAdmin("user@example.com", "owner@example.com"));
  assert.ok(!isPlatformAdmin("owner@example.com", undefined));
  assert.ok(!isPlatformAdmin(null, "owner@example.com"));
});

test("scrubbing removes secrets at any depth and in messages", () => {
  const scrubbed = scrubForMonitoring({
    requestId: "abc",
    password: "hunter2",
    nested: { apiKey: "sk-123", nip: "1234567890", ok: 1 },
    list: [{ token: "t", keep: "yes" }],
  }) as Record<string, unknown>;
  assert.equal(scrubbed.requestId, "abc");
  assert.ok(!("password" in scrubbed));
  assert.deepEqual(scrubbed.nested, { ok: 1 });
  assert.deepEqual(scrubbed.list, [{ keep: "yes" }]);

  const message = scrubMessage(
    "connect postgresql://user:pass@host/db failed; Authorization: Bearer abc.def-123 token=xyz",
  );
  assert.ok(!message.includes("pass@host"));
  assert.ok(!message.includes("abc.def-123"));
  assert.ok(!message.includes("xyz"));
});

test("prometheus rendering: help/type once, labels escaped", () => {
  const text = renderPrometheus([
    {
      name: "saldo_operator_tasks",
      help: "OPERATOR tasks by status",
      type: "gauge",
      labels: { status: "queued" },
      value: 3,
    },
    {
      name: "saldo_operator_tasks",
      help: "OPERATOR tasks by status",
      type: "gauge",
      labels: { status: 'we"ird' },
      value: 1,
    },
    { name: "saldo_database_up", help: "Database up", type: "gauge", value: 1 },
  ]);
  assert.equal(text.match(/# HELP saldo_operator_tasks/g)?.length, 1);
  assert.ok(text.includes('saldo_operator_tasks{status="queued"} 3'));
  assert.ok(text.includes('status="we\\"ird"'));
  assert.ok(text.endsWith("saldo_database_up 1\n"));
});

test("sentry DSN parsing and envelope scrubbing", () => {
  const dsn = parseSentryDsn("https://publickey@o123.ingest.sentry.io/456");
  assert.ok(dsn);
  assert.equal(dsn.projectId, "456");
  assert.equal(
    dsn.envelopeUrl,
    "https://o123.ingest.sentry.io/api/456/envelope/",
  );
  assert.equal(parseSentryDsn(undefined), null);
  assert.equal(parseSentryDsn("not a url"), null);
  assert.equal(parseSentryDsn("https://host/nope"), null);

  const envelope = buildSentryEnvelope(
    dsn,
    {
      errorName: "Error",
      message: "boom token=supersecret",
      stack: "Error: boom\n    at handler (src/app.ts:1:1)",
      requestId: "req-1",
      method: "POST",
      path: "/api/cron/dispatch",
      environment: "production",
    },
    "a".repeat(32),
    new Date("2026-12-13T00:00:00Z"),
  );
  const lines = envelope.trim().split("\n");
  assert.equal(lines.length, 3);
  const event = JSON.parse(lines[2]);
  assert.equal(event.exception.values[0].type, "Error");
  assert.ok(!envelope.includes("supersecret"));
  assert.equal(event.tags.requestId, "req-1");

  assert.ok(shouldSample("anything", 1));
  assert.ok(!shouldSample("anything", 0));
});

test("alert cooldown suppression window", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  assert.ok(!alertSuppressed({ lastSentAt: null, now }));
  assert.ok(
    alertSuppressed({ lastSentAt: new Date("2026-12-13T11:30:00Z"), now }),
  );
  assert.ok(
    !alertSuppressed({ lastSentAt: new Date("2026-12-13T10:59:00Z"), now }),
  );
});

test("rate limits cover metrics and system admin endpoints", () => {
  assert.ok(rateLimitRulesFor("/api/metrics", "GET").length > 0);
  assert.ok(rateLimitRulesFor("/api/settings/system", "POST").length > 0);
  assert.ok(rateLimitRulesFor("/api/cron/dispatch", "POST").length > 0);
});
