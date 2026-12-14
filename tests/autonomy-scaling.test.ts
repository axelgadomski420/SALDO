import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  SAFE_DELEGATED_ACTIONS,
  TtlCache,
  anomalySignal,
  approvalSignal,
  autonomyEffectiveness,
  backpressureDecision,
  clampPageSize,
  compareQueueItems,
  contractExpirySignal,
  deadlineSignal,
  decodeCursor,
  delegatedGate,
  encodeCursor,
  isSafeDelegatedAction,
  liquidityGapSignal,
  percentile,
  priorityForOperatorKind,
  summarizeLatencies,
  termExpirySignal,
  type DelegatedGateInput,
} from "../src/domain/autonomy-scaling.ts";

const TODAY = "2026-12-14";

// --- Sygnały: granice dat -------------------------------------------------

test("deadlineSignal: granice 7/2/0 dni i po terminie", () => {
  const base = { id: "c1", title: "Odwołanie", kind: "statutory" as const, today: TODAY };
  assert.equal(deadlineSignal({ ...base, dueDate: "2026-12-22" }), null); // 8 dni
  const in7 = deadlineSignal({ ...base, dueDate: "2026-12-21" });
  assert.equal(in7?.priority, "normal");
  assert.equal(in7?.kind, "deadline");
  assert.equal(in7?.dedupeKey, "deadline:c1:2026-12-21");
  assert.equal(deadlineSignal({ ...base, dueDate: "2026-12-17" })?.priority, "normal"); // 3 dni
  assert.equal(deadlineSignal({ ...base, dueDate: "2026-12-16" })?.priority, "high"); // 2 dni
  assert.equal(deadlineSignal({ ...base, dueDate: "2026-12-14" })?.priority, "high"); // dziś
  const overdue = deadlineSignal({ ...base, dueDate: "2026-12-13", number: "I C 123/26" });
  assert.equal(overdue?.priority, "critical");
  assert.match(overdue?.body ?? "", /ustawowy/);
  assert.match(overdue?.title ?? "", /I C 123\/26/);
  assert.equal(deadlineSignal({ ...base, dueDate: "nie-data" }), null);
});

test("deadlineSignal: predicted nigdy nie jest ustawowy", () => {
  const s = deadlineSignal({
    id: "c2", title: "Odpowiedź ZUS", dueDate: "2026-12-15",
    kind: "predicted", today: TODAY,
  });
  assert.ok(s);
  assert.match(s.body, /przewidywany/);
  assert.doesNotMatch(s.body, /ustawowy/);
});

test("contractExpirySignal: wcześniejsza data, granica 30 dni", () => {
  const base = { id: "k1", title: "Najem biura", today: TODAY };
  assert.equal(
    contractExpirySignal({ ...base, endDate: "2027-06-30", noticeDeadline: "2027-03-31" }),
    null,
  );
  // Termin wypowiedzenia wcześniej niż koniec umowy wygrywa.
  const notice = contractExpirySignal({
    ...base, endDate: "2027-03-31", noticeDeadline: "2027-01-13",
  });
  assert.equal(notice?.priority, "normal"); // dokładnie 30 dni
  assert.equal(notice?.dedupeKey, "contract:k1:notice:2027-01-13");
  assert.match(notice?.body ?? "", /termin wypowiedzenia/);
  assert.equal(
    contractExpirySignal({ ...base, endDate: "2027-01-14", noticeDeadline: null }),
    null, // 31 dni
  );
  const soon = contractExpirySignal({ ...base, endDate: "2026-12-20", noticeDeadline: null });
  assert.equal(soon?.priority, "high");
  assert.equal(soon?.dedupeKey, "contract:k1:end:2026-12-20");
  const past = contractExpirySignal({ ...base, endDate: "2026-12-01", noticeDeadline: null });
  assert.equal(past?.priority, "critical");
  assert.equal(
    contractExpirySignal({ ...base, endDate: null, noticeDeadline: null }),
    null,
  );
});

test("termExpirySignal: granica 90 dni", () => {
  const base = { id: "m1", personName: "Anna Kowalska", bodyName: "Zarząd", today: TODAY };
  assert.equal(termExpirySignal({ ...base, termEnd: "2027-03-15" }), null); // 91 dni
  const in90 = termExpirySignal({ ...base, termEnd: "2027-03-14" });
  assert.equal(in90?.priority, "normal");
  assert.equal(in90?.dedupeKey, "term:m1:2027-03-14");
  assert.equal(termExpirySignal({ ...base, termEnd: "2027-01-13" })?.priority, "high"); // 30 dni
  assert.equal(termExpirySignal({ ...base, termEnd: "2026-12-01" })?.priority, "critical");
});

test("liquidityGapSignal: dedupe per dzień, critical do 14 dni", () => {
  const base = { gapDate: "2026-12-28", depthMinor: 150_000, today: TODAY };
  const critical = liquidityGapSignal({ ...base, daysToGap: 14 });
  assert.equal(critical?.priority, "critical");
  assert.equal(critical?.dedupeKey, "liquidity-gap:2026-12-28");
  assert.match(critical?.title ?? "", /1 500,00 zł/);
  assert.equal(liquidityGapSignal({ ...base, daysToGap: 15 })?.priority, "high");
  assert.equal(liquidityGapSignal({ ...base, daysToGap: -1 })?.priority, "critical");
  assert.equal(liquidityGapSignal({ ...base, depthMinor: 0, daysToGap: 3 }), null);
  assert.equal(liquidityGapSignal({ ...base, depthMinor: -5, daysToGap: 3 }), null);
});

test("anomalySignal i approvalSignal: priorytety i dedupe", () => {
  assert.equal(anomalySignal({ id: "f1", title: "Duplikat", severity: "critical" }).priority, "critical");
  assert.equal(anomalySignal({ id: "f1", title: "Duplikat", severity: "warning" }).priority, "high");
  const info = anomalySignal({ id: "f2", title: "Info", severity: "info" });
  assert.equal(info.priority, "normal");
  assert.equal(info.dedupeKey, "anomaly:f2");
  const approval = approvalSignal({ id: "a1", title: "Dekretacja FV/1", amountMinor: 12_345 });
  assert.equal(approval.kind, "approval");
  assert.equal(approval.dedupeKey, "approval:a1");
  assert.match(approval.body, /123,45 zł/);
});

// --- Bramka delegowanego wykonania ----------------------------------------

const gateBase: DelegatedGateInput = {
  level: 4,
  killSwitchEnabled: true,
  paused: false,
  mandateStatus: "active",
  autoExecute: true,
  action: "post-proposal",
  amountMinor: 10_000,
  singleLimitMinor: 50_000,
  dailyUsedMinor: 0,
  dailyLimitMinor: 100_000,
  monthlyUsedMinor: 0,
  monthlyLimitMinor: 500_000,
  executionsToday: 0,
  dailyExecutionLimit: 20,
};

test("delegatedGate: poprawna konfiguracja pozwala, równy limit też", () => {
  assert.deepEqual(delegatedGate(gateBase), { allowed: true, reasons: [] });
  // Kwota równa limitowi jednorazowemu, dziennemu i miesięcznemu.
  const equal = delegatedGate({
    ...gateBase,
    amountMinor: 50_000,
    dailyUsedMinor: 50_000, // 50k + 50k = limit dzienny 100k
    monthlyUsedMinor: 450_000, // 450k + 50k = limit miesięczny 500k
    executionsToday: 19, // ostatnie dozwolone wykonanie
  });
  assert.equal(equal.allowed, true);
  // Brak limitów dziennych (null) nie blokuje.
  assert.equal(
    delegatedGate({ ...gateBase, dailyLimitMinor: null, dailyExecutionLimit: null }).allowed,
    true,
  );
  for (const action of SAFE_DELEGATED_ACTIONS) {
    assert.equal(isSafeDelegatedAction(action), true);
    assert.equal(delegatedGate({ ...gateBase, action }).allowed, true);
  }
});

test("delegatedGate: każdy bloker z osobna", () => {
  const blockers: [Partial<DelegatedGateInput>, RegExp][] = [
    [{ killSwitchEnabled: false }, /kill switch/],
    [{ paused: true }, /wstrzymana/],
    [{ level: 3 }, /Poziom autonomii 3/],
    [{ level: 0 }, /Poziom autonomii 0/],
    [{ mandateStatus: "paused" }, /nie jest aktywny/],
    [{ mandateStatus: "revoked" }, /nie jest aktywny/],
    [{ autoExecute: false }, /auto_execute/],
    [{ action: "send-invoice-ksef" }, /nie jest na liście akcji delegowanych/],
    [{ action: "execute-payment" }, /nie jest na liście akcji delegowanych/],
    [{ action: "send-receivable-reminder" }, /nie jest na liście akcji delegowanych/],
    [{ amountMinor: 50_001 }, /limit jednorazowy/],
    [{ dailyUsedMinor: 90_001 }, /limit dzienny/], // 90_001 + 10_000 > 100_000
    [{ monthlyUsedMinor: 490_001 }, /limit miesięczny/],
    [{ executionsToday: 20 }, /limit liczby wykonań/],
    [{ amountMinor: 0 }, /dodatnią/],
  ];
  for (const [patch, pattern] of blockers) {
    const result = delegatedGate({ ...gateBase, ...patch });
    assert.equal(result.allowed, false, JSON.stringify(patch));
    assert.ok(
      result.reasons.some((r) => pattern.test(r)),
      `${JSON.stringify(patch)} -> ${result.reasons.join(" | ")}`,
    );
  }
});

test("delegatedGate: zbiera wszystkie blokady naraz", () => {
  const result = delegatedGate({
    ...gateBase,
    killSwitchEnabled: false,
    level: 2,
    mandateStatus: "revoked",
    autoExecute: false,
    action: "execute-payment",
    amountMinor: 999_999,
  });
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.length >= 6, result.reasons.join(" | "));
});

// --- Skuteczność -----------------------------------------------------------

test("autonomyEffectiveness: null bez wykonań, procent z wykonań", () => {
  const empty = autonomyEffectiveness({
    executed: 0, succeeded: 0, failed: 0, blocked: 3, rejected: 1,
  });
  assert.equal(empty.scorePercent, null);
  assert.equal(empty.total, 0);
  const some = autonomyEffectiveness({
    executed: 8, succeeded: 6, failed: 2, blocked: 5, rejected: 1,
  });
  assert.equal(some.scorePercent, 75);
  assert.equal(some.total, 8);
  assert.match(some.note, /zablokowane 5/);
});

// --- Paginacja kursorowa ---------------------------------------------------

test("cursor: roundtrip i śmieci dają null", () => {
  const cursor = { createdAt: "2026-12-14T10:00:00.000Z", id: "abc-123" };
  assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
  assert.equal(decodeCursor(null), null);
  assert.equal(decodeCursor(""), null);
  assert.equal(decodeCursor("!!!nie-base64!!!"), null);
  assert.equal(decodeCursor(Buffer.from("nie json").toString("base64url")), null);
  assert.equal(
    decodeCursor(Buffer.from(JSON.stringify({ createdAt: "x", id: "y" })).toString("base64url")),
    null,
  );
  assert.equal(
    decodeCursor(Buffer.from(JSON.stringify({ createdAt: cursor.createdAt })).toString("base64url")),
    null,
  );
});

test("clampPageSize: domyślny 25, max 100, min 1", () => {
  assert.equal(clampPageSize(undefined), 25);
  assert.equal(clampPageSize("abc"), 25);
  assert.equal(clampPageSize(10), 10);
  assert.equal(clampPageSize("50"), 50);
  assert.equal(clampPageSize(500), 100);
  assert.equal(clampPageSize(0), 1);
  assert.equal(clampPageSize(-3), 1);
  assert.equal(clampPageSize(undefined, 10, 50), 10);
  assert.equal(clampPageSize(80, 10, 50), 50);
});

// --- Cache TTL -------------------------------------------------------------

test("TtlCache: TTL, inwalidacja prefiksem, statystyki", () => {
  let now = 1_000;
  const cache = new TtlCache<string>(500, () => now);
  assert.equal(cache.get("org:1"), undefined); // miss
  cache.set("org:1", "a");
  cache.set("org:2", "b");
  cache.set("user:1", "c");
  assert.equal(cache.get("org:1"), "a"); // hit
  now += 499;
  assert.equal(cache.get("org:1"), "a"); // jeszcze żyje
  now += 1; // dokładnie na granicy TTL -> wygasł
  assert.equal(cache.get("org:1"), undefined);
  cache.set("org:1", "a2");
  cache.invalidate("org:");
  assert.equal(cache.get("org:1"), undefined);
  assert.equal(cache.get("user:1"), undefined); // też wygasł po TTL
  cache.set("x", "1");
  cache.invalidate();
  assert.equal(cache.get("x"), undefined);
  const stats = cache.stats;
  assert.equal(stats.size, 0);
  assert.equal(stats.hits, 2);
  assert.ok(stats.misses >= 4);
});

// --- Latencje --------------------------------------------------------------

test("percentile i summarizeLatencies", () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
  assert.equal(percentile(values, 50), 50.5);
  assert.ok(Math.abs((percentile(values, 95) ?? 0) - 95.05) < 1e-9);
  assert.equal(percentile(values, 0), 1);
  assert.equal(percentile(values, 100), 100);
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([42], 95), 42);

  const summary = summarizeLatencies(values);
  assert.equal(summary.count, 100);
  assert.equal(summary.minMs, 1);
  assert.equal(summary.maxMs, 100);
  assert.equal(summary.p50Ms, 50.5);
  assert.equal(summary.p95Ms, 95.05);
  assert.equal(summary.meanMs, 50.5);

  assert.deepEqual(summarizeLatencies([]), {
    count: 0, minMs: null, p50Ms: null, p95Ms: null,
    p99Ms: null, maxMs: null, meanMs: null,
  });
});

// --- Backpressure i kolejka ------------------------------------------------

test("backpressureDecision: run / wait / shed", () => {
  assert.deepEqual(
    backpressureDecision({ queueDepth: 0, running: 1, concurrency: 4, maxQueue: 100 }).action,
    "run",
  );
  const wait = backpressureDecision({
    queueDepth: 10, running: 4, concurrency: 4, maxQueue: 100,
  });
  assert.equal(wait.action, "wait");
  assert.equal(wait.accept, true);
  const shed = backpressureDecision({
    queueDepth: 100, running: 4, concurrency: 4, maxQueue: 100, priority: "low",
  });
  assert.equal(shed.action, "shed");
  assert.equal(shed.accept, false);
  // Domyślny priorytet normal też jest odrzucany przy pełnej kolejce.
  assert.equal(
    backpressureDecision({ queueDepth: 100, running: 4, concurrency: 4, maxQueue: 100 }).action,
    "shed",
  );
  // Krytyczne zadanie nie jest odrzucane nawet przy pełnej kolejce.
  const critical = backpressureDecision({
    queueDepth: 100, running: 4, concurrency: 4, maxQueue: 100, priority: "critical",
  });
  assert.equal(critical.action, "wait");
  assert.equal(critical.accept, true);
});

test("priorityForOperatorKind i compareQueueItems", () => {
  assert.equal(priorityForOperatorKind("pcafe-execute"), 90);
  assert.equal(priorityForOperatorKind("case-alerts"), 80);
  assert.equal(priorityForOperatorKind("collections-run"), 70);
  assert.equal(priorityForOperatorKind("refresh-findings"), 60);
  assert.equal(priorityForOperatorKind("internal-reminders"), 60);
  assert.equal(priorityForOperatorKind("banking-sync"), 50);
  assert.equal(priorityForOperatorKind("ksef-sync"), 50);
  assert.equal(priorityForOperatorKind("generate-briefing"), 40);
  const rest = priorityForOperatorKind("monthly-report");
  assert.ok(rest >= 10 && rest <= 30);
  assert.equal(priorityForOperatorKind("nieznany-rodzaj"), 10);

  const items = [
    { priority: 50, scheduledFor: "2026-12-14T09:00:00Z", createdAt: "2026-12-14T08:00:00Z", tag: "sync" },
    { priority: 90, scheduledFor: "2026-12-14T10:00:00Z", createdAt: "2026-12-14T08:30:00Z", tag: "pcafe" },
    { priority: 50, scheduledFor: "2026-12-14T08:00:00Z", createdAt: "2026-12-14T07:00:00Z", tag: "sync-wczesny" },
    { priority: 50, scheduledFor: "2026-12-14T09:00:00Z", createdAt: "2026-12-14T07:30:00Z", tag: "sync-starszy" },
  ];
  const sorted = [...items].sort(compareQueueItems).map((i) => i.tag);
  assert.deepEqual(sorted, ["pcafe", "sync-wczesny", "sync-starszy", "sync"]);
});

// --- Kształt migracji 0041 -------------------------------------------------

test("migracja 0041: detection_events, limity mandatu, priorytet, indeksy", () => {
  const sql = readFileSync(
    new URL("../db/migrations/0041_autonomy_scaling.sql", import.meta.url),
    "utf8",
  );
  for (const fragment of [
    "create table detection_events",
    "unique (organization_id, dedupe_key)",
    "unique (id, organization_id)",
    "daily_limit_minor",
    "daily_execution_limit",
    "auto_execute boolean not null default false",
    "mandates_daily_limit_gte_single_check",
    "add column priority integer not null default 0",
    "when 'pcafe-execute' then 90",
    "when 'case-alerts' then 80",
    "when 'generate-briefing' then 40",
    "detection_events_org_idx",
    "operator_tasks_priority_idx",
    "agent_findings_org_sev_idx",
    "contracts_expiry_idx",
    "governance_members_term_idx",
    "pcafe_operations_mandate_status_idx",
    "'liquidity-gap'",
    "'contract-expiry'",
  ]) {
    assert.ok(sql.includes(fragment), `brak w migracji: ${fragment}`);
  }
  // Indeks dedupe powiadomień istnieje z 0030 — nie duplikujemy go.
  assert.ok(!sql.includes("create index notifications_dedupe_idx"));
  assert.ok(!sql.includes("create index if not exists notifications_dedupe_idx"));
});
