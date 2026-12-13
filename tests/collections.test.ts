import assert from "node:assert/strict";
import { test } from "node:test";

import { collectionsFindings } from "../src/domain/agents.ts";
import {
  DEFAULT_REMINDER_STEPS,
  agingBuckets,
  allocatePayment,
  badDebtReliefEligible,
  calculateInterest,
  compensationEur,
  compensationPlnMinor,
  compensationRateMonth,
  installmentSchedule,
  renderTemplate,
  validateReminderSteps,
} from "../src/domain/collections.ts";

test("commercial interest splits at the half-year rate change", () => {
  const result = calculateInterest({
    principalMinor: 1_000_000, dueDate: "2025-12-15",
    asOf: "2026-01-15", kind: "commercial",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.segments.length, 2);
  assert.deepEqual(
    result.segments.map((s) => [s.rateBps, s.days, s.interestMinor]),
    [[1525, 16, 6685], [1400, 15, 5753]],
  );
  assert.equal(result.totalMinor, 12438);
});

test("statutory interest follows NBP changes; healthcare pays +8 pp", () => {
  const statutory = calculateInterest({
    principalMinor: 1_000_000, dueDate: "2026-03-01",
    asOf: "2026-03-10", kind: "statutory",
  });
  assert.equal(statutory.ok, true);
  if (statutory.ok) {
    assert.deepEqual(statutory.segments.map((s) => [s.rateBps, s.days]),
      [[950, 3], [925, 6]]);
  }
  const healthcare = calculateInterest({
    principalMinor: 1_000_000, dueDate: "2026-01-01",
    asOf: "2026-01-31", kind: "commercial-healthcare",
  });
  assert.equal(healthcare.ok && healthcare.segments[0].rateBps, 1200);
  const onTime = calculateInterest({
    principalMinor: 1_000_000, dueDate: "2026-01-31",
    asOf: "2026-01-31", kind: "commercial",
  });
  assert.equal(onTime.ok && onTime.totalMinor, 0);
});

test("interest beyond seeded rates is explicit missing, never guessed", () => {
  const result = calculateInterest({
    principalMinor: 1_000_000, dueDate: "2026-12-15",
    asOf: "2027-01-15", kind: "commercial",
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.missingFrom, "2027-01-01");
});

test("compensation thresholds 40/70/100 EUR and FX month rule", () => {
  assert.equal(compensationEur(500_000), 40);
  assert.equal(compensationEur(500_001), 70);
  assert.equal(compensationEur(4_999_999), 70);
  assert.equal(compensationEur(5_000_000), 100);
  assert.equal(compensationPlnMinor(40, 4_300_000), 17_200);
  assert.equal(compensationRateMonth("2026-03-14"), "2026-02");
  assert.equal(compensationRateMonth("2026-01-01"), "2025-12");
});

test("payment allocation follows the configured order", () => {
  const due = {
    openCostsMinor: 5_000, openInterestMinor: 10_000,
    openPrincipalMinor: 100_000,
  };
  assert.deepEqual(
    allocatePayment({ amountMinor: 12_000, ...due, order: "costs-interest-principal" }),
    { costsMinor: 5_000, interestMinor: 7_000, principalMinor: 0, unallocatedMinor: 0 },
  );
  assert.deepEqual(
    allocatePayment({ amountMinor: 12_000, ...due, order: "principal-interest-costs" }),
    { costsMinor: 0, interestMinor: 0, principalMinor: 12_000, unallocatedMinor: 0 },
  );
  assert.equal(
    allocatePayment({ amountMinor: 200_000, ...due, order: "costs-interest-principal" })
      .unallocatedMinor,
    85_000,
  );
});

test("reminder sequences validate, render PL/EN and escalate tone", () => {
  assert.deepEqual(DEFAULT_REMINDER_STEPS.map((s) => s.offsetDays),
    [-3, 0, 7, 21, 45]);
  assert.deepEqual(DEFAULT_REMINDER_STEPS.map((s) => s.tone),
    ["friendly", "friendly", "firm", "firm", "final"]);
  const rendered = renderTemplate(DEFAULT_REMINDER_STEPS[2].bodyPl, {
    numer: "FV/2026/1", kwota: "1 230,00 zł", termin: "2026-01-14",
    dni: "7", odsetki: "5,00 zł", razem: "1 235,00 zł",
  });
  assert.ok(rendered.includes("FV/2026/1"));
  assert.ok(!rendered.includes("{numer}"));
  assert.equal(validateReminderSteps([
    { offsetDays: 0, tone: "friendly", subjectPl: "a", bodyPl: "b" },
    { offsetDays: 0, tone: "firm", subjectPl: "a", bodyPl: "b" },
  ]), null);
  assert.equal(validateReminderSteps([]), null);
  const enFallback = validateReminderSteps([
    { offsetDays: 7, tone: "firm", subjectPl: "Temat", bodyPl: "Treść" },
  ]);
  assert.equal(enFallback?.[0].subjectEn, "Temat");
});

test("aging buckets, bad-debt 90 days and installments", () => {
  const buckets = agingBuckets([
    { dueDate: "2026-04-10", openMinor: 100 },
    { dueDate: "2026-03-20", openMinor: 200 },
    { dueDate: "2026-01-01", openMinor: 400 },
  ], "2026-04-02");
  assert.deepEqual(buckets, {
    currentMinor: 100, d1_30Minor: 200, d31_60Minor: 0,
    d61_90Minor: 0, over90Minor: 400,
  });
  const base = {
    dueDate: "2026-01-01", issueDate: "2025-12-18", openMinor: 61_500,
  };
  assert.equal(badDebtReliefEligible({ ...base, asOf: "2026-03-31" }).eligible, false);
  const eligible = badDebtReliefEligible({ ...base, asOf: "2026-04-02" });
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.reliefDate, "2026-04-02");
  assert.equal(
    badDebtReliefEligible({ ...base, openMinor: 0, asOf: "2026-05-01" }).eligible,
    false,
  );
  assert.equal(
    badDebtReliefEligible({ ...base, asOf: "2029-01-01" }).eligible, false,
  );
  const schedule = installmentSchedule({
    totalMinor: 100_001, count: 3, firstDueDate: "2026-02-01",
  });
  assert.deepEqual(schedule.map((i) => i.amountMinor), [33_333, 33_333, 33_335]);
  assert.deepEqual(schedule.map((i) => i.dueDate),
    ["2026-02-01", "2026-03-01", "2026-04-01"]);
});

test("CFO/GUARDIAN collections findings carry evidence", () => {
  const findings = collectionsFindings({
    transactions: [], findings: [], overduePostings: 0,
    collections: {
      overdueTotalMinor: 500_000, overdueCount: 3, over90Minor: 200_000,
      badDebtEligibleCount: 1, badDebtEligibleVatMinor: 18_699,
      brokenPromises: 1, dsoDays: 47,
      topDebtors: [{ name: "Alfa", totalDueMinor: 200_000, daysOverdue: 120, number: "FV/1" }],
    },
  } as never);
  assert.deepEqual(findings.map((f) => f.agentId).sort(),
    ["cfo", "cfo", "guardian"]);
  assert.ok(findings.some((f) => f.type === "collections-bad-debt-relief"));
});
