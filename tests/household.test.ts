import assert from "node:assert/strict";
import { test } from "node:test";

import {
  categorizeHouseholdTransaction,
  emergencyFundMonths,
  expenseAnomalies,
  findDuplicateBill,
  goalProgress,
  householdRecommendations,
  rollDueDate,
  subscriptionAlerts,
  subscriptionYearlyCostMinor,
  summarizeBudget,
  type HouseholdEntryInput,
} from "../src/domain/household.ts";
import { householdFindings } from "../src/domain/agents.ts";
import { can } from "../src/domain/organizations.ts";

const entries: HouseholdEntryInput[] = [
  { kind: "income", category: "income", amountMinor: 800_000, entryDate: "2026-12-05", title: "Wynagrodzenie" },
  { kind: "expense", category: "housing", amountMinor: 250_050, entryDate: "2026-12-10", title: "Czynsz" },
  { kind: "expense", category: "food", amountMinor: 123_456, entryDate: "2026-12-12", title: "Zakupy" },
  { kind: "expense", category: "subscriptions", amountMinor: 4_999, entryDate: "2026-12-12", title: "Netflix" },
  { kind: "expense", category: "food", amountMinor: 999_999, entryDate: "2026-11-12", title: "Poprzedni miesiąc" },
];

test("household: plan vs actual grosz-exact, savings rate, fixed/variable", () => {
  const summary = summarizeBudget(
    "2026-12",
    [
      { category: "income", plannedMinor: 800_000 },
      { category: "housing", plannedMinor: 250_000 },
      { category: "food", plannedMinor: 100_000 },
    ],
    entries,
  );
  assert.equal(summary.incomeActualMinor, 800_000);
  assert.equal(summary.expenseActualMinor, 250_050 + 123_456 + 4_999);
  assert.equal(summary.balanceActualMinor, 800_000 - 378_505);
  const food = summary.categories.find((c) => c.category === "food");
  assert.equal(food?.actualMinor, 123_456);
  assert.equal(food?.varianceMinor, 23_456);
  assert.equal(food?.usedPercent, 123.5);
  assert.equal(summary.fixedExpenseMinor, 250_050 + 4_999);
  assert.equal(summary.variableExpenseMinor, 123_456);
  assert.equal(summary.savingsRatePercent, 52.7);
  const noIncome = summarizeBudget("2026-12", [], entries.filter((e) => e.kind === "expense"));
  assert.equal(noIncome.savingsRatePercent, null);
});

test("household: duplicate bill detection and due date roll", () => {
  const existing = [
    {
      id: "bill-1", title: "Prąd PGE", payee: "PGE", category: "utilities" as const,
      amountMinor: 18_000, nextDueDate: "2026-12-15",
      recurrence: "monthly" as const, active: true,
    },
  ];
  assert.equal(
    findDuplicateBill(
      { title: "prad pge", payee: null, amountMinor: 18_000, nextDueDate: "2026-12-15", recurrence: "monthly" },
      existing,
    ),
    "bill-1",
  );
  // Same due day next month is still the same obligation.
  assert.equal(
    findDuplicateBill(
      { title: "Inny tytuł", payee: "pge", amountMinor: 18_000, nextDueDate: "2027-01-15", recurrence: "monthly" },
      existing,
    ),
    "bill-1",
  );
  assert.equal(
    findDuplicateBill(
      { title: "Prąd PGE", payee: "PGE", amountMinor: 19_000, nextDueDate: "2026-12-15", recurrence: "monthly" },
      existing,
    ),
    null,
  );
  assert.equal(rollDueDate("2026-01-31", "monthly"), "2026-02-28");
  assert.equal(rollDueDate("2026-12-15", "quarterly"), "2027-03-15");
  assert.equal(rollDueDate("2024-02-29", "yearly"), "2025-02-28");
});

test("household: subscription yearly cost, renewal and price-increase alerts", () => {
  assert.equal(subscriptionYearlyCostMinor({ amountMinor: 4_999, period: "monthly" }), 59_988);
  assert.equal(subscriptionYearlyCostMinor({ amountMinor: 59_988, period: "yearly" }), 59_988);
  const alerts = subscriptionAlerts(
    [
      {
        id: "sub-1", name: "Netflix", amountMinor: 5_999, previousAmountMinor: 4_999,
        period: "monthly", nextRenewalDate: "2026-12-20", status: "active",
      },
      {
        id: "sub-2", name: "Stara", amountMinor: 1_000, previousAmountMinor: null,
        period: "monthly", nextRenewalDate: "2026-12-16", status: "cancelled",
      },
    ],
    "2026-12-14",
  );
  assert.equal(alerts.length, 2);
  assert.deepEqual(alerts.map((a) => a.kind).sort(), ["price-increase", "renewal-soon"]);
  assert.equal(alerts[0].yearlyCostMinor, 71_988);
});

test("household: goal progress and emergency fund months", () => {
  const progress = goalProgress(
    {
      id: "goal-1", name: "Wakacje", kind: "savings",
      targetMinor: 600_000, currentMinor: 150_000, deadline: "2027-06-14",
    },
    "2026-12-14",
  );
  assert.equal(progress.remainingMinor, 450_000);
  assert.equal(progress.percent, 25);
  assert.equal(progress.monthlyNeededMinor, 64_286); // ceil(450000/7)
  assert.equal(emergencyFundMonths(900_000, [300_000, 320_000, 280_000]), 3);
  assert.equal(emergencyFundMonths(900_000, []), null);
  assert.equal(emergencyFundMonths(900_000, [0, 0]), null);
});

test("household: expense anomaly and recommendations with evidence", () => {
  const previous: HouseholdEntryInput[][] = [
    [{ kind: "expense", category: "food", amountMinor: 100_000, entryDate: "2026-11-10", title: "Zakupy" }],
    [{ kind: "expense", category: "food", amountMinor: 110_000, entryDate: "2026-10-10", title: "Zakupy" }],
  ];
  const current: HouseholdEntryInput[] = [
    { kind: "income", category: "income", amountMinor: 500_000, entryDate: "2026-12-05", title: "Pensja" },
    { kind: "expense", category: "food", amountMinor: 200_000, entryDate: "2026-12-10", title: "Zakupy" },
    { kind: "expense", category: "housing", amountMinor: 350_000, entryDate: "2026-12-10", title: "Czynsz" },
  ];
  const anomalies = expenseAnomalies(current, previous, "2026-12");
  assert.equal(anomalies.length, 1);
  assert.equal(anomalies[0].category, "food");
  const summary = summarizeBudget("2026-12", [{ category: "food", plannedMinor: 100_000 }], current);
  const recommendations = householdRecommendations({
    summary,
    alerts: [],
    anomalies,
    emergencyMonths: 1.5,
    goals: [],
    subscriptionsYearlyMinor: 0,
  });
  const codes = recommendations.map((r) => r.code);
  assert.ok(codes.includes("negative-balance"));
  assert.ok(codes.includes("over-plan-food"));
  assert.ok(codes.includes("emergency-fund-low"));
  assert.ok(codes.includes("anomaly-food"));
  for (const rec of recommendations) assert.ok(rec.evidencePl.length > 0);
});

test("household: bank transaction categorization keywords", () => {
  assert.deepEqual(
    categorizeHouseholdTransaction({ counterpartyName: "BIEDRONKA 123", title: "Płatność kartą", amountMinor: -5_000 }),
    { kind: "expense", category: "food" },
  );
  assert.deepEqual(
    categorizeHouseholdTransaction({ counterpartyName: "NETFLIX.COM", title: "", amountMinor: -4_999 }),
    { kind: "expense", category: "subscriptions" },
  );
  assert.deepEqual(
    categorizeHouseholdTransaction({ counterpartyName: "Pracodawca", title: "Wynagrodzenie", amountMinor: 800_000 }),
    { kind: "income", category: "income" },
  );
  assert.deepEqual(
    categorizeHouseholdTransaction({ counterpartyName: "Nieznany", title: "Przelew", amountMinor: -1_000 }),
    { kind: "expense", category: "other" },
  );
});

test("household: CFO/FUTURE findings and permissions", () => {
  const findings = householdFindings({
    transactions: [],
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
    household: {
      month: "2026-12",
      balanceActualMinor: -10_000,
      incomeActualMinor: 500_000,
      expenseActualMinor: 510_000,
      savingsRatePercent: -2,
      emergencyMonths: 1,
      subscriptionAlerts: [
        {
          subscriptionId: "sub-1", name: "Netflix", kind: "renewal-soon",
          detailPl: "Odnowienie 2026-12-20.", yearlyCostMinor: 59_988,
        },
      ],
      anomalies: [],
      recommendations: [],
      monthEndBaseMinor: -20_000,
      monthEndFirstNegativeDate: "2026-12-28",
      overdueBills: [
        { id: "bill-1", title: "Prąd", amountMinor: 18_000, nextDueDate: "2026-12-10" },
      ],
    },
  });
  const types = findings.map((f) => `${f.agentId}:${f.type}`);
  assert.ok(types.includes("cfo:household-negative-balance"));
  assert.ok(types.includes("cfo:household-subscription-renewal"));
  assert.ok(types.includes("cfo:household-emergency-fund-low"));
  assert.ok(types.includes("future:household-bill-overdue"));
  assert.ok(types.includes("future:household-month-end-negative"));
  assert.equal(can("owner", "household:manage"), true);
  assert.equal(can("viewer", "household:read"), true);
  assert.equal(can("viewer", "household:manage"), false);
  assert.equal(can("agent", "household:manage"), false);
});
