import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENTS } from "../src/domain/agents.ts";
import {
  applyExperiencePriorities,
  learningOutcomeExperience,
  operatorOutcomeExperience,
  relevantExperiences,
  type ExperienceRecord,
} from "../src/domain/experiences.ts";
import {
  backtestTuning,
  clampTuningValue,
  computeScorecards,
  proposeTuning,
  tuningParameterKey,
  weeklyLearningLines,
  type LearningFindingInput,
} from "../src/domain/learning.ts";
import {
  nextScheduleRun,
  operatorBackoffSeconds,
  validateOperatorTaskKind,
} from "../src/domain/operator.ts";
import { can } from "../src/domain/organizations.ts";
import { coordinateFindings, findingTopic } from "../src/domain/strategy.ts";

const NOW = new Date("2026-12-12T12:00:00.000Z");

function finding(
  partial: Partial<LearningFindingInput> = {},
): LearningFindingInput {
  return {
    agentId: "cfo",
    type: "cost-growth",
    severity: "warning",
    status: "acknowledged",
    createdAt: "2026-12-01T00:00:00.000Z",
    decidedAt: "2026-12-02T00:00:00.000Z",
    ...partial,
  };
}

function experience(
  partial: Partial<ExperienceRecord> = {},
): ExperienceRecord {
  return {
    id: `exp-${Math.random()}`,
    agentId: "cfo",
    kind: "finding_outcome",
    subjectKey: "finding:x",
    problem: "p",
    assumptions: {},
    action: "a",
    predicted: {},
    actual: {},
    outcome: "confirmed",
    effectiveness: 1,
    costMicroUsd: 0,
    sourceRefs: [],
    reliability: 0.9,
    verificationStatus: "verified",
    version: 1,
    createdAt: "2026-12-10T00:00:00.000Z",
    verifiedAt: "2026-12-10T00:00:00.000Z",
    ...partial,
  };
}

test("operator: allow-list accepts safe kinds, rejects mandate-only work", () => {
  assert.equal(validateOperatorTaskKind("generate-briefing").ok, true);
  assert.equal(validateOperatorTaskKind("ksef-sync").ok, true);
  for (const forbidden of [
    "payment",
    "send-invoice",
    "post-journal",
    "email-counterparty",
  ]) {
    const verdict = validateOperatorTaskKind(forbidden);
    assert.equal(verdict.ok, false, forbidden);
    if (!verdict.ok) assert.match(verdict.error, /mandatu Etapu IV/);
  }
  assert.equal(validateOperatorTaskKind("whatever").ok, false);
  assert.equal(validateOperatorTaskKind(null).ok, false);
});

test("operator: exponential backoff capped at one hour", () => {
  assert.equal(operatorBackoffSeconds(1), 60);
  assert.equal(operatorBackoffSeconds(2), 120);
  assert.equal(operatorBackoffSeconds(3), 240);
  assert.equal(operatorBackoffSeconds(20), 3600);
});

test("operator: schedules advance daily/weekly/monthly on Warsaw time", () => {
  // 2026-12-12 12:00 UTC = 13:00 Warsaw; daily 7:00 already passed.
  const daily = nextScheduleRun("daily", 7, NOW);
  assert.equal(daily.toISOString(), "2026-12-13T06:00:00.000Z");
  const laterToday = nextScheduleRun("daily", 15, NOW);
  assert.equal(laterToday.toISOString(), "2026-12-12T14:00:00.000Z");
  const weekly = nextScheduleRun("weekly", 7, NOW);
  assert.equal(weekly.toISOString(), "2026-12-19T06:00:00.000Z");
  const monthly = nextScheduleRun("monthly", 7, NOW);
  assert.equal(monthly.toISOString(), "2027-01-12T06:00:00.000Z");
  // Month-end clamping: Jan 31 -> Feb 28 (2027 not a leap year).
  const jan31 = new Date("2027-01-31T12:00:00.000Z");
  assert.equal(
    nextScheduleRun("monthly", 7, jan31).toISOString(),
    "2027-02-28T06:00:00.000Z",
  );
});

test("learning: scorecards aggregate, trend and drift detection", () => {
  const findings: LearningFindingInput[] = [
    // Prior window (30-90d): mostly acknowledged.
    ...Array.from({ length: 4 }, (_, i) =>
      finding({
        decidedAt: `2026-10-${10 + i}T00:00:00.000Z`,
        status: "acknowledged",
      }),
    ),
    // Last 30d: mostly dismissed -> drift.
    ...Array.from({ length: 4 }, (_, i) =>
      finding({
        decidedAt: `2026-12-0${5 + i}T00:00:00.000Z`,
        status: i === 0 ? "acknowledged" : "dismissed",
      }),
    ),
  ];
  const cards = computeScorecards({
    agentIds: ["cfo", "future"],
    findings,
    experiences: [
      experience({ agentId: "future", kind: "forecast_outcome", actual: { errorMinor: -2000 } }),
      experience({ agentId: "future", kind: "forecast_outcome", actual: { errorMinor: 4000 } }),
    ],
    now: NOW,
  });
  const cfo = cards.find((c) => c.agentId === "cfo");
  assert.ok(cfo);
  assert.equal(cfo.decided, 8);
  assert.equal(cfo.confirmedRate, 5 / 8);
  assert.equal(cfo.falseInterventionRate, 3 / 8);
  assert.equal(cfo.trend.last30Rate, 0.25);
  assert.equal(cfo.trend.priorRate, 1);
  assert.equal(cfo.drift, true);
  const future = cards.find((c) => c.agentId === "future");
  assert.ok(future);
  assert.equal(future.forecastMeanAbsErrorMinor, 3000);
  assert.equal(future.confirmedRate, null);
  assert.equal(future.smallSample, true);
});

test("learning: proposals from dismissed types with shadow backtest", () => {
  const findings: LearningFindingInput[] = [
    ...Array.from({ length: 4 }, () =>
      finding({ status: "dismissed", severity: "warning" }),
    ),
    finding({ status: "acknowledged", severity: "warning" }),
    // Critical dismissed must never count as demotable in backtest.
    finding({ status: "dismissed", severity: "critical" }),
  ];
  const drafts = proposeTuning({ findings, activeParameters: {} });
  const specific = drafts.find((d) => d.findingType === "cost-growth");
  assert.ok(specific, JSON.stringify(drafts));
  assert.equal(specific.parameterKey, tuningParameterKey("cfo", "cost-growth"));
  assert.equal(specific.currentValue, 0);
  assert.equal(specific.proposedValue, -10);
  // Warning base 60 -> 50 still at threshold; demote count uses < 50,
  // so -10 from 0 keeps warnings at attention: neutral backtest.
  assert.equal(specific.backtest.sampleDecided, 6);
  assert.equal(specific.backtest.wouldDemoteAcknowledged, 0);
  assert.match(specific.rationale, /LEARNING/);

  const stronger = backtestTuning({
    agentId: "cfo",
    findingType: "cost-growth",
    currentValue: 0,
    proposedValue: -15,
    findings,
  });
  // 60-15=45 < 50: 4 dismissed warnings demoted, 1 acknowledged harmed,
  // critical (100) untouched.
  assert.equal(stronger.wouldDemoteDismissed, 4);
  assert.equal(stronger.wouldDemoteAcknowledged, 1);
  assert.equal(stronger.netBenefit, 3);
  assert.equal(stronger.verdict, "beneficial");
});

test("learning: acknowledged types propose a raise; bounds are clamped", () => {
  const findings = Array.from({ length: 5 }, () =>
    finding({ agentId: "tax", type: "obligation-due-soon", status: "acknowledged" }),
  );
  const drafts = proposeTuning({ findings, activeParameters: {} });
  const draft = drafts.find((d) => d.findingType === "obligation-due-soon");
  assert.ok(draft);
  assert.equal(draft.proposedValue, 10);
  assert.equal(clampTuningValue(99), 15);
  assert.equal(clampTuningValue(-99), -15);
  // Already at bound: no proposal.
  const atBound = proposeTuning({
    findings,
    activeParameters: { [tuningParameterKey("tax", "obligation-due-soon")]: 15 },
  });
  assert.equal(
    atBound.some((d) => d.findingType === "obligation-due-soon"),
    false,
  );
});

test("learning: approved tuning moves priority within bounds, never critical down", () => {
  const drafts = [
    {
      agentId: "cfo" as const,
      type: "cost-growth",
      severity: "warning" as const,
      title: "t",
      description: "d",
      evidence: [],
      recommendation: "r",
      dedupeKey: "cfo:cost-growth:x",
    },
    {
      agentId: "cfo" as const,
      type: "cost-growth",
      severity: "critical" as const,
      title: "t2",
      description: "d",
      evidence: [],
      recommendation: "r",
      dedupeKey: "cfo:cost-growth:y",
    },
  ];
  const tuned = applyExperiencePriorities(drafts, [], {
    "finding_priority:cfo:cost-growth": -10,
  });
  assert.equal(tuned[0].priority, 50);
  assert.match(tuned[0].priorityNote ?? "", /LEARNING/);
  assert.equal(tuned[1].priority, 100);
  assert.equal(tuned[1].priorityNote, null);
});

test("learning: weekly report labels small samples", () => {
  const lines = weeklyLearningLines({
    experiences: [
      experience({ effectiveness: 1, verifiedAt: "2026-12-11T00:00:00.000Z" }),
      experience({ effectiveness: 0, verifiedAt: "2026-12-03T00:00:00.000Z" }),
    ],
    now: NOW,
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /CFO/);
  assert.match(lines[0], /mała próba/);
  const empty = weeklyLearningLines({ experiences: [], now: NOW });
  assert.match(empty[0], /brak zweryfikowanych doświadczeń/);
});

test("collective: 13 agents, operator/learning experiences and competences", () => {
  assert.equal(AGENTS.length, 13);
  assert.ok(AGENTS.some((a) => a.id === "operator"));
  assert.ok(AGENTS.some((a) => a.id === "learning"));
  const op = operatorOutcomeExperience({
    taskId: "t1",
    taskKind: "generate-briefing",
    status: "done",
    attempts: 1,
    error: null,
  });
  assert.equal(op.kind, "operator_outcome");
  assert.equal(op.outcome, "confirmed");
  const blocked = operatorOutcomeExperience({
    taskId: "t2",
    taskKind: "ksef-sync",
    status: "blocked",
    attempts: 1,
    error: "KSeF nie jest połączony",
  });
  assert.equal(blocked.outcome, "partial");
  const learning = learningOutcomeExperience({
    proposalId: "p1",
    parameterKey: "finding_priority:cfo:cost-growth",
    currentValue: 0,
    proposedValue: -10,
    decision: "rejected",
    backtestVerdict: "neutral",
  });
  assert.equal(learning.kind, "learning_outcome");
  assert.equal(learning.outcome, "refuted");
  const relevant = relevantExperiences("learning", [
    experience({ ...op, id: "e1" }),
    experience({ ...learning, id: "e2" }),
  ]);
  assert.equal(relevant.length, 2);
  assert.equal(can("viewer", "operator:manage"), false);
  assert.equal(can("viewer", "learning:read"), true);
  assert.equal(can("accountant", "learning:manage"), true);
  assert.equal(can("agent", "operator:manage"), false);
});

test("ceo: operator/learning findings map to their own topics", () => {
  const base = {
    description: "d",
    recommendation: "r",
    priority: 60,
    status: "open",
  };
  const priorities = coordinateFindings([
    {
      ...base,
      id: "1",
      agentId: "operator",
      type: "operator-task-failed",
      severity: "warning",
      title: "Zadanie OPERATORA w dead-letter",
      dedupeKey: "operator:failed:1",
    },
    {
      ...base,
      id: "2",
      agentId: "learning",
      type: "learning-drift",
      severity: "warning",
      title: "Dryf skuteczności agenta CFO",
      dedupeKey: "learning:drift:cfo",
    },
  ]);
  assert.deepEqual(
    priorities.map((p) => p.topic).sort(),
    ["learning", "operations"],
  );
  assert.equal(
    findingTopic({
      ...base,
      id: "3",
      agentId: "learning",
      type: "learning-proposals-open",
      severity: "info",
      title: "Propozycje",
      dedupeKey: "learning:proposals-open",
    }),
    "learning",
  );
});
