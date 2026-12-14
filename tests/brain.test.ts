import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENTS, runAgentRules } from "../src/domain/agents.ts";
import {
  assessPaymentPackage,
  brainFindings,
  buildAgentContracts,
  guardianGate,
  redTeamVerifyCalculation,
  redTeamVerifyDeadline,
  validateAgentContract,
  type BrainContext,
} from "../src/domain/brain.ts";
import { relevantExperiences } from "../src/domain/experiences.ts";
import { detectConflicts } from "../src/domain/strategy.ts";
import type { CashflowForecast } from "../src/domain/forecast.ts";
import type { DigitalTwin } from "../src/domain/twin.ts";

const CTX: BrainContext = {
  asOf: "2026-12-14",
  memory: {
    conflicts: [{ topic: "cennik", recordIds: ["m1", "m2"], contents: ["99 zł", "149 zł"] }],
    stale: [{ id: "m3", topic: "dostawca", validUntil: "2026-01-01" }],
    unverifiedImportant: [{ id: "m4", topic: "decyzja", importance: 5 }],
  },
  government: {
    cases: [{
      id: "c1", number: "SPR/2026/1", title: "Odwołanie ZUS",
      institution: null, status: "in_progress", missingDocuments: 2, blockedSteps: 1,
    }],
    deadlines: [{
      id: "d1", caseId: "c1", caseNumber: "SPR/2026/1",
      title: "Odwołanie od decyzji", dueDate: "2026-12-20",
      kind: "predicted", confirmed: false,
    }],
  },
  document: {
    unclassified: [{ id: "doc1", evidenceId: "EV-1", receivedAt: "2026-12-01" }],
    incompleteExtractions: [{ id: "e1", evidenceId: "EV-2", status: "needs_review" }],
    duplicateNames: [{ filename: "umowa.pdf", count: 2, ids: ["doc2", "doc3"] }],
    expiring: [{ id: "doc4", label: "Umowa najmu", dueDate: "2026-12-28" }],
  },
  payment: {
    packages: [
      { id: "p1", recipientName: "Dostawca", amountMinor: 12300, title: "FV 1", dueDate: "2026-12-20", status: "prepared", duplicateOf: null },
      { id: "p2", recipientName: "Dostawca", amountMinor: 12300, title: "FV 1", dueDate: "2026-12-20", status: "prepared", duplicateOf: "p1" },
    ],
    overduePayables: [{
      id: "inv1", sellerName: "Dostawca", invoiceNumber: "FV 2",
      grossMinor: 50000, dueDate: "2026-12-01",
    }],
  },
  supplier: {
    priceGrowth: [{ sellerName: "Dostawca", recentMinor: 200000, previousMinor: 100000, growthPercent: 100 }],
    expiringContracts: [{ id: "ct1", label: "Umowa dostaw", endDate: "2027-01-15" }],
    concentration: [{ sellerName: "Dostawca", sharePercent: 80, totalMinor: 900000 }],
  },
  grant: {
    calls: [{
      id: "g1", title: "Nabór X", grantor: "Fundusz", deadline: "2026-12-21",
      status: "open", eligibilityNotes: "fundacje",
    }],
    projects: [{
      id: "gp1", name: "Projekt", status: "active", periodEnd: "2027-01-31",
      grantAmountMinor: 1000000, allocatedMinor: 100000,
    }],
    deadlines: [{
      id: "gd1", projectName: "Projekt", title: "Raport",
      dueDate: "2026-12-18", status: "upcoming",
    }],
  },
};

test("brain: collective has 21 agents with valid contracts", () => {
  assert.equal(AGENTS.length, 21);
  const contracts = buildAgentContracts(AGENTS);
  assert.equal(contracts.length, 21);
  for (const contract of contracts) {
    assert.deepEqual(validateAgentContract(contract), [], contract.agentId);
    assert.ok(contract.dataScope.includes("own-organization-only"));
    if (contract.agentId !== "operator") assert.equal(contract.canExecute, false);
  }
  const broken = { ...contracts[0], permissions: ["execute-payment"], canExecute: true };
  assert.ok(validateAgentContract(broken).length >= 2);
});

test("brain: each new agent emits evidence-backed findings", () => {
  for (const agentId of ["memory", "government", "document", "payment", "supplier", "grant"] as const) {
    const findings = brainFindings(agentId, CTX);
    assert.ok(findings.length >= 2, agentId);
    assert.ok(findings.every((f) => f.agentId === agentId));
    assert.ok(findings.every((f) => f.evidence.length > 0), agentId);
  }
  const government = brainFindings("government", CTX);
  assert.match(government[0].description, /nie jest terminem ustawowym/);
  const grant = brainFindings("grant", CTX);
  assert.match(grant[0].description, /nie wymyśla konkursów/);
});

test("brain: runAgentRules routes new agents through extras.brain", () => {
  const findings = runAgentRules(
    "government",
    { asOf: "2026-12-14" } as DigitalTwin,
    {} as CashflowForecast,
    { transactions: [], problematicInvoices: [], pendingDocumentsOld: [], rejectedDocuments: [], brain: CTX },
  );
  assert.ok(findings.some((f) => f.type === "government-deadline-soon"));
});

test("red team: independent recalculation catches wrong total and deadline", () => {
  const wrong = redTeamVerifyCalculation({
    label: "VAT", componentsMinor: [2300, 4600], claimedTotalMinor: 7000,
    source: "ustawa o VAT", sourceDate: "2026-01-01", asOf: "2026-12-14",
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.recalculatedMinor, 6900);
  assert.equal(wrong.differenceMinor, 100);
  const right = redTeamVerifyCalculation({
    label: "VAT", componentsMinor: [2300, 4600], claimedTotalMinor: 6900,
    source: "ustawa o VAT", sourceDate: "2026-01-01", asOf: "2026-12-14",
  });
  assert.equal(right.ok, true);
  const deadline = redTeamVerifyDeadline({
    eventDate: "2026-12-01", days: 14, claimedDueDate: "2026-12-16",
    confirmedDelivery: false,
  });
  assert.equal(deadline.ok, false);
  assert.equal(deadline.recalculatedDueDate, "2026-12-15");
  assert.equal(deadline.issues.length, 2);
});

test("guardian gate and payment duplicate assessment block unsafe actions", () => {
  assert.equal(guardianGate({
    action: "prepare-payment-package", hasConsent: true,
    hasActiveMandate: true, withinLimits: true,
    killSwitchOn: false, irreversible: false,
  }).allowed, true);
  assert.equal(guardianGate({
    action: "execute-payment", hasConsent: true,
    hasActiveMandate: true, withinLimits: true,
    killSwitchOn: false, irreversible: true,
  }).allowed, false);
  const duplicate = assessPaymentPackage({
    recipientName: " Dostawca ", amountMinor: 12300, title: "FV 1",
    existing: [{ id: "p1", recipientName: "Dostawca", amountMinor: 12300, title: "fv 1", status: "prepared" }],
    singleLimitMinor: null, availableMinor: null,
  });
  assert.equal(duplicate.blocked, true);
  assert.equal(duplicate.duplicateOf, "p1");
  const overLimit = assessPaymentPackage({
    recipientName: "Inny", amountMinor: 99900, title: "FV 9",
    existing: [], singleLimitMinor: 50000, availableMinor: 10000,
  });
  assert.equal(overLimit.reasons.length, 2);
});

test("brain: CEO conflicts and learning competences cover new agents", () => {
  const conflicts = detectConflicts(
    [
      { id: "f1", agentId: "payment", type: "payment-duplicate-blocked", severity: "critical", title: "Duplikat", description: "", priority: 100, status: "open" },
      { id: "f2", agentId: "payment", type: "payables-overdue", severity: "warning", title: "Zaległe", description: "", priority: 60, status: "open" },
      { id: "f3", agentId: "memory", type: "memory-conflict", severity: "warning", title: "Konflikt", description: "", priority: 60, status: "open" },
    ],
    [{ kind: "price-increase" } as never],
    { forecastFirstNegativeDate: null } as never,
  );
  assert.ok(conflicts.some((c) => c.id === "payment-duplicate-vs-overdue"));
  assert.ok(conflicts.some((c) => c.id === "memory-conflict-vs-strategy"));
  const relevant = relevantExperiences("payment", [{
    id: "x1", agentId: "payment", kind: "finding_outcome",
    verificationStatus: "verified", reliability: 0.9,
    createdAt: "2026-12-14T00:00:00Z",
  } as never]);
  assert.equal(relevant.length, 1);
});
