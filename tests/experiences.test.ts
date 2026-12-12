import assert from "node:assert/strict";
import { test } from "node:test";

import type { FindingDraft } from "../src/domain/agents.ts";
import {
  applyExperiencePriorities,
  computeCollectiveMetrics,
  evaluateForecastPrediction,
  extractionCorrectionExperience,
  findingOutcomeExperience,
  forecastPredictionExperience,
  matchOutcomeExperience,
  relevantExperiences,
  taxOutcomeExperience,
  type ExperienceRecord,
} from "../src/domain/experiences.ts";

let seq = 0;
function record(
  draft: ReturnType<typeof findingOutcomeExperience>,
  createdAt = "2026-12-01T00:00:00.000Z",
): ExperienceRecord {
  seq += 1;
  return {
    ...draft,
    id: `exp-${seq}`,
    createdAt,
    verifiedAt: draft.verificationStatus === "verified" ? createdAt : null,
  };
}

function finding(overrides: Partial<FindingDraft> = {}): FindingDraft {
  return {
    agentId: "guardian",
    type: "unmatched-transactions",
    severity: "warning",
    title: "Duże transakcje bez dopasowania",
    description: "opis",
    evidence: [],
    recommendation: "Przejrzyj dopasowania.",
    dedupeKey: "guardian:unmatched-transactions",
    ...overrides,
  };
}

test("experience builders carry outcome, effectiveness and idempotency keys", () => {
  const ack = findingOutcomeExperience({
    findingId: "f1",
    agentId: "cfo",
    type: "cost-growth",
    severity: "warning",
    title: "Rosnące koszty",
    dedupeKey: "cfo:cost-growth:other",
    decision: "acknowledged",
  });
  assert.equal(ack.outcome, "confirmed");
  assert.equal(ack.effectiveness, 1);
  assert.equal(ack.subjectKey, "finding:f1");
  assert.equal(ack.verificationStatus, "verified");

  const dismissed = findingOutcomeExperience({
    findingId: "f1",
    agentId: "cfo",
    type: "cost-growth",
    severity: "warning",
    title: "Rosnące koszty",
    dedupeKey: "cfo:cost-growth:other",
    decision: "dismissed",
  });
  // Same subject key: re-deciding updates instead of duplicating.
  assert.equal(dismissed.subjectKey, ack.subjectKey);
  assert.equal(dismissed.outcome, "refuted");

  const match = matchOutcomeExperience({
    matchId: "m1",
    score: 80,
    reasons: ["kwota zgodna"],
    decision: "confirmed",
    transactionId: "t1",
  });
  assert.equal(match.agentId, "guardian");
  assert.equal(match.assumptions.score, 80);

  const correction = extractionCorrectionExperience({
    documentId: "d1",
    evidenceId: "EV-2026-AAAA",
    field: "paymentDueDate",
    method: "pdf-text",
    before: null,
    after: "2026-12-19",
  });
  assert.equal(correction.subjectKey, "extraction:d1:paymentDueDate");
  assert.equal(correction.outcome, "refuted");

  const taxExact = taxOutcomeExperience({
    obligationId: "o1",
    kind: "vat-jpk",
    period: "2026-11",
    title: "VAT",
    estimatedAmountMinor: 100_00,
    actualAmountMinor: 101_00,
  });
  assert.equal(taxExact.outcome, "confirmed");
  const taxUnknown = taxOutcomeExperience({
    obligationId: "o2",
    kind: "zus",
    period: "2026-11",
    title: "ZUS",
    estimatedAmountMinor: 100_00,
    actualAmountMinor: null,
  });
  assert.equal(taxUnknown.outcome, "partial");
  assert.equal(taxUnknown.effectiveness, null);
});

test("relevantExperiences respects competence map and verification", () => {
  const experiences = [
    record(
      findingOutcomeExperience({
        findingId: "f1", agentId: "cfo", type: "cost-growth",
        severity: "warning", title: "t", dedupeKey: "k", decision: "acknowledged",
      }),
    ),
    record(
      findingOutcomeExperience({
        findingId: "f2", agentId: "tax", type: "obligation-due-soon",
        severity: "info", title: "t", dedupeKey: "k2", decision: "dismissed",
      }),
    ),
    record(
      extractionCorrectionExperience({
        documentId: "d1", evidenceId: "EV-1", field: "vatMinor",
        method: "pdf-text", before: 1, after: 2,
      }),
    ),
    record(
      forecastPredictionExperience({
        asOf: "2026-12-01", horizonDays: 30, startingMinor: 1000_00,
        predictedMinMinor: 500_00, predictedMinDate: "2026-12-20",
        predictedEndingMinor: 800_00, scenario: "base",
      }),
    ),
  ];

  // FUTURE learns from CFO finding outcomes, not TAX, and not from the
  // still-unverified forecast prediction.
  const future = relevantExperiences("future", experiences);
  assert.deepEqual(future.map((e) => e.kind), ["finding_outcome"]);
  assert.equal(future[0].agentId, "cfo");

  // GUARDIAN learns from extraction corrections.
  const guardian = relevantExperiences("guardian", experiences);
  assert.deepEqual(guardian.map((e) => e.kind), ["extraction_correction"]);

  // TAX learns from its own finding outcomes.
  const tax = relevantExperiences("tax", experiences);
  assert.deepEqual(tax.map((e) => e.agentId), ["tax"]);
});

test("priority influence is bounded, annotated and never demotes critical", () => {
  const dismissedTwice = [1, 2].map((n) =>
    record(
      findingOutcomeExperience({
        findingId: `f${n}`, agentId: "guardian",
        type: "unmatched-transactions", severity: "warning", title: "t",
        dedupeKey: "guardian:unmatched-transactions", decision: "dismissed",
      }),
    ),
  );
  const [demoted] = applyExperiencePriorities([finding()], dismissedTwice);
  assert.equal(demoted.priority, 60 - 15);
  assert.match(demoted.priorityNote ?? "", /obniżony o 15 pkt/);
  assert.equal(demoted.experienceRefs.length, 2);

  const [critical] = applyExperiencePriorities(
    [finding({ severity: "critical" })],
    dismissedTwice,
  );
  assert.equal(critical.priority, 100, "critical never demoted");
  assert.equal(critical.priorityNote, null);

  const acked = [1, 2, 3].map((n) =>
    record(
      findingOutcomeExperience({
        findingId: `g${n}`, agentId: "guardian",
        type: "unmatched-transactions", severity: "warning", title: "t",
        dedupeKey: "guardian:unmatched-transactions", decision: "acknowledged",
      }),
    ),
  );
  const [promoted] = applyExperiencePriorities([finding()], acked);
  assert.equal(promoted.priority, 60 + 15);
  assert.match(promoted.priorityNote ?? "", /podniesiony o 15 pkt/);

  // Other agent/type experiences do not leak into the priority.
  const [untouched] = applyExperiencePriorities(
    [finding({ type: "documents-rejected" })],
    acked,
  );
  assert.equal(untouched.priority, 60);
  assert.equal(untouched.priorityNote, null);
  assert.deepEqual(untouched.experienceRefs, []);
});

test("forecast calibration scoring", () => {
  const exact = evaluateForecastPrediction({
    startingMinor: 1000_00, predictedMinMinor: 500_00, actualMinMinor: 520_00,
  });
  assert.equal(exact.outcome, "confirmed");
  assert.equal(exact.errorMinor, 20_00);

  const off = evaluateForecastPrediction({
    startingMinor: 1000_00, predictedMinMinor: 500_00, actualMinMinor: -200_00,
  });
  assert.equal(off.outcome, "refuted");
  assert.equal(off.effectiveness, 0.3);
});

test("metrics: rates, recurrence, calibration, learning gain, small sample", () => {
  const experiences = [
    record(
      extractionCorrectionExperience({
        documentId: "d1", evidenceId: "EV-1", field: "vatMinor",
        method: "pdf-text", before: 1, after: 2,
      }),
      "2026-12-01T00:00:00.000Z",
    ),
    record(
      extractionCorrectionExperience({
        documentId: "d2", evidenceId: "EV-2", field: "vatMinor",
        method: "pdf-text", before: 3, after: 4,
      }),
      "2026-12-02T00:00:00.000Z",
    ),
    {
      ...record(
        forecastPredictionExperience({
          asOf: "2026-11-01", horizonDays: 30, startingMinor: 1000_00,
          predictedMinMinor: 500_00, predictedMinDate: "2026-11-20",
          predictedEndingMinor: 800_00, scenario: "base",
        }),
      ),
      outcome: "partial" as const,
      verificationStatus: "verified" as const,
      actual: { actualMinMinor: 300_00, errorMinor: -200_00 },
      effectiveness: 0.8,
    },
  ];
  const metrics = computeCollectiveMetrics({
    agentIds: ["cfo", "future", "guardian", "tax"],
    findings: [
      { agentId: "guardian", status: "acknowledged", experienceRefs: ["exp-1"] },
      { agentId: "guardian", status: "acknowledged", experienceRefs: ["exp-1"] },
      { agentId: "guardian", status: "dismissed", experienceRefs: [] },
      { agentId: "cfo", status: "open", experienceRefs: [] },
    ],
    experiences,
  });

  const guardian = metrics.perAgent.find((a) => a.agentId === "guardian");
  assert.equal(guardian?.findingsTotal, 3);
  assert.equal(guardian?.falseInterventionRate, 1 / 3);
  // Second vatMinor correction repeats the error pattern: 1 of 2 refuted.
  assert.equal(guardian?.errorRecurrenceRate, 0.5);

  const cfo = metrics.perAgent.find((a) => a.agentId === "cfo");
  assert.equal(cfo?.falseInterventionRate, null, "no decided findings = null, not zero");
  assert.equal(cfo?.errorRecurrenceRate, null);

  assert.equal(metrics.forecastCalibration.evaluated, 1);
  assert.equal(metrics.forecastCalibration.meanAbsoluteErrorMinor, 200_00);
  assert.equal(metrics.forecastCalibration.meanSignedErrorMinor, -200_00);

  const gain = metrics.collectiveLearningGain;
  assert.equal(gain.withExperiencesRate, 1);
  assert.equal(gain.withoutExperiencesRate, 0);
  assert.equal(gain.gain, 1);
  assert.equal(gain.smallSample, true, "tiny samples are flagged, not celebrated");
});
