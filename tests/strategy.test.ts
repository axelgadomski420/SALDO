import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDecisionPackages,
  coordinateFindings,
  detectConflicts,
  guardianVerifyPackage,
  simulateScenarios,
  validateScenarioParams,
  type CollectiveFinding,
  type StrategyContext,
} from "../src/domain/strategy.ts";
import { strategyOutcomeExperience } from "../src/domain/experiences.ts";
import { buildBriefing } from "../src/domain/briefing.ts";
import { buildTwin } from "../src/domain/twin.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";

function context(overrides: Partial<StrategyContext> = {}): StrategyContext {
  return {
    asOf: "2026-12-12",
    organizationKind: "company",
    revenue90Minor: 900_000_00,
    revenueSource: "raport 2026-11 × 3 (księgi)",
    costs90Minor: 720_000_00,
    marginPercent: 20,
    costsByCategory90: [
      { category: "usługi obce", outflowMinor: 300_000_00 },
      { category: "wynagrodzenia", outflowMinor: 240_000_00 },
    ],
    freeCashMinor: 1_200_000_00,
    restrictedCashMinor: 0,
    monthlyOutflowMinor: 240_000_00,
    openReceivablesMinor: 200_000_00,
    overdueReceivablesMinor: 50_000_00,
    dsoDays: 20,
    topBuyerSharePercent: 30,
    forecastMinBalanceMinor: 800_000_00,
    forecastFirstNegativeDate: null,
    taxPayableMinor: 40_000_00,
    healthScore: 82,
    grantProjects: [],
    completeness: {
      hasBankBalance: true,
      transactions90: 120,
      reportSource: "ledger",
      pendingProposals: 0,
      unpostedDocuments: 0,
      taxComplete: true,
    },
    experienceSignals: {
      rejectedByKind: {},
      acceptedByKind: {},
      dismissedFindings: 0,
      acknowledgedFindings: 0,
    },
    ...overrides,
  };
}

test("price increase: constant volume and churn variant numbers", () => {
  const { scenarios } = simulateScenarios(context(), {
    priceIncreasePercent: 10,
    churnPercent: 20,
    costCategory: null,
    costReductionPercent: 10,
    dsoReductionDays: 7,
    bufferMonths: 3,
  });
  const price = scenarios.find((s) => s.kind === "price-increase");
  assert.ok(price);
  // 900 000 zł × 10% = 90 000 zł.
  assert.equal(price.impact.result90Minor, 90_000_00);
  assert.equal(price.impact.cash90Minor, 90_000_00);
  // Margin 20% → (180k+90k)/990k = 27,27% → +7,27 pp.
  assert.equal(price.impact.marginDeltaPp, 7.27);
  const churn = price.variants.find((v) => v.id === "churn");
  assert.ok(churn);
  // 900k × 1,10 × 0,80 = 792k → −108k.
  assert.equal(churn.impact.result90Minor, -108_000_00);
  assert.equal(price.riskLevel, "high");
  assert.ok(price.assumptions.length >= 3);
});

test("cost reduction picks the largest category and computes savings", () => {
  const { scenarios } = simulateScenarios(context());
  const cost = scenarios.find((s) => s.kind === "cost-reduction");
  assert.ok(cost);
  assert.equal(cost.params.costCategory, "usługi obce");
  // 300 000 zł × 10% = 30 000 zł; margin +30k/900k = +3,33 pp.
  assert.equal(cost.impact.result90Minor, 30_000_00);
  assert.equal(cost.impact.marginDeltaPp, 3.33);
  assert.equal(cost.reversibility, "high");
});

test("DSO reduction releases daily sales × days, capped by receivables", () => {
  const { scenarios } = simulateScenarios(context(), {
    priceIncreasePercent: 5,
    churnPercent: 5,
    costCategory: null,
    costReductionPercent: 10,
    dsoReductionDays: 9,
    bufferMonths: 3,
  });
  const dso = scenarios.find((s) => s.kind === "dso-reduction");
  assert.ok(dso);
  // Daily sales 900k/90 = 10k zł; × 9 dni = 90k zł < 200k należności.
  assert.equal(dso.impact.cash90Minor, 90_000_00);
  assert.equal(dso.impact.result90Minor, 0);
});

test("surplus buffer excludes restricted cash and tax reserve (Grant Firewall)", () => {
  const { scenarios } = simulateScenarios(
    context({
      organizationKind: "ngo",
      freeCashMinor: 500_000_00,
      restrictedCashMinor: 400_000_00,
    }),
  );
  const surplus = scenarios.find((s) => s.kind === "surplus-buffer");
  assert.ok(surplus);
  // 500k − 3×240k − 40k = −260k: no surplus, restricted 400k untouched.
  assert.equal(surplus.amountMinor, -260_000_00);
  assert.match(surplus.title, /Budowanie bufora/);
  assert.ok(
    surplus.assumptions.some((a) => a.includes("Grant Firewall")),
  );
  assert.equal(surplus.impact.result90Minor, 0);
});

test("grant spending pace only for NGO with active projects", () => {
  const company = simulateScenarios(context());
  assert.ok(
    company.unavailable.some((u) => u.kind === "grant-spending-pace"),
  );
  const ngo = simulateScenarios(
    context({
      organizationKind: "ngo",
      grantProjects: [
        {
          id: "p1",
          name: "Projekt A",
          status: "active",
          periodEnd: "2027-03-12",
          grantAmountMinor: 600_000_00,
          grantAllocatedMinor: 300_000_00,
          projectBalanceMinor: 100_000_00,
        },
      ],
    }),
  );
  const pace = ngo.scenarios.find((s) => s.kind === "grant-spending-pace");
  assert.ok(pace);
  assert.equal(pace.amountMinor, 300_000_00);
  assert.ok(pace.assumptions.some((a) => a.includes("100")));
});

test("ranking is deterministic with score breakdown", () => {
  const first = simulateScenarios(context()).scenarios;
  const second = simulateScenarios(context()).scenarios;
  assert.deepEqual(
    first.map((s) => [s.id, s.score.total]),
    second.map((s) => [s.id, s.score.total]),
  );
  for (let i = 1; i < first.length; i += 1) {
    assert.ok(first[i - 1].score.total >= first[i].score.total);
  }
  for (const scenario of first) {
    assert.equal(
      scenario.score.total,
      scenario.score.impact +
        scenario.score.safety +
        scenario.score.reversibility +
        scenario.score.confidence,
    );
    assert.match(scenario.score.explanation, /Wpływ \d+\/40/);
  }
});

test("RED TEAM uses concentration, rejections and incomplete data", () => {
  const { scenarios } = simulateScenarios(
    context({
      topBuyerSharePercent: 65,
      completeness: {
        hasBankBalance: false,
        transactions90: 5,
        reportSource: "none",
        pendingProposals: 3,
        unpostedDocuments: 2,
        taxComplete: false,
      },
      experienceSignals: {
        rejectedByKind: { "price-increase": 2 },
        acceptedByKind: {},
        dismissedFindings: 4,
        acknowledgedFindings: 1,
      },
    }),
  );
  const price = scenarios.find((s) => s.kind === "price-increase");
  assert.ok(price);
  assert.equal(price.redTeam.verdict, "caution");
  const text = price.redTeam.counterarguments.join(" ");
  assert.match(text, /Koncentracja/);
  assert.match(text, /odrzucono już 2×/);
  assert.match(text, /sezonowość/);
  assert.ok(price.confidence < 0.6);
});

test("GUARDIAN passes a clean package and blocks firewall breach", () => {
  const ctx = context();
  const { scenarios } = simulateScenarios(ctx);
  const ok = guardianVerifyPackage(scenarios, ctx);
  assert.notEqual(ok.verdict, "block");
  assert.ok(ok.checks.every((c) => c.status !== "block"));

  // Tampered surplus above free cash minus buffer → block.
  const tampered = scenarios.map((s) =>
    s.kind === "surplus-buffer"
      ? { ...s, amountMinor: 9_999_999_00 }
      : s,
  );
  const blocked = guardianVerifyPackage(tampered, ctx);
  assert.equal(blocked.verdict, "block");
  assert.ok(
    blocked.checks.some(
      (c) => c.id === "grant-firewall" && c.status === "block",
    ),
  );
});

test("GUARDIAN blocks numbers that do not recompute from sources", () => {
  const ctx = context();
  const { scenarios } = simulateScenarios(ctx);
  const tampered = scenarios.map((s) =>
    s.kind === "price-increase"
      ? { ...s, impact: { ...s.impact, result90Minor: 1 } }
      : s,
  );
  const verdict = guardianVerifyPackage(tampered, ctx);
  assert.equal(verdict.verdict, "block");
  assert.ok(
    verdict.checks.some(
      (c) => c.id === "numbers-recomputed" && c.status === "block",
    ),
  );
});

function finding(
  overrides: Partial<CollectiveFinding>,
): CollectiveFinding {
  return {
    id: "f1",
    agentId: "future",
    type: "overdue-receivables",
    severity: "warning",
    title: "Przeterminowane należności",
    description: "Opis",
    recommendation: "Rekomendacja",
    priority: 60,
    status: "open",
    dedupeKey: "future:overdue-receivables",
    ...overrides,
  };
}

test("CEO deduplicates findings of several agents into one priority", () => {
  const priorities = coordinateFindings([
    finding({ id: "a" }),
    finding({
      id: "b",
      agentId: "accountant",
      type: "settlements-overdue",
      title: "Przeterminowane rozrachunki",
      dedupeKey: "accountant:settlements-overdue",
    }),
    finding({
      id: "c",
      agentId: "tax",
      type: "obligation-overdue",
      severity: "critical",
      title: "Przeterminowany VAT",
      priority: 100,
      dedupeKey: "tax:overdue:vat-jpk:2026-11",
    }),
    finding({ id: "d", status: "dismissed" }),
  ]);
  assert.equal(priorities.length, 2);
  assert.equal(priorities[0].topic, "tax");
  const receivables = priorities.find((p) => p.topic === "receivables");
  assert.ok(receivables);
  assert.deepEqual([...receivables.agents].sort(), ["accountant", "future"]);
  assert.equal(receivables.findingIds.length, 2);
  assert.match(receivables.justification, /łączy je w jeden priorytet/);
});

test("CEO flags liquidity vs surplus conflict with safety-first resolution", () => {
  const ctx = context({ freeCashMinor: 2_000_000_00 });
  const { scenarios } = simulateScenarios(ctx);
  const surplus = scenarios.find((s) => s.kind === "surplus-buffer");
  assert.ok(surplus && (surplus.amountMinor ?? 0) > 0);
  const conflicts = detectConflicts(
    [
      finding({
        type: "liquidity-risk",
        severity: "critical",
        title: "Prognoza: saldo spadnie poniżej zera",
        dedupeKey: "future:liquidity-risk:base",
      }),
    ],
    scenarios,
    ctx,
  );
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].id, "liquidity-vs-surplus");
  assert.match(conflicts[0].resolution, /Priorytet bezpieczeństwa/);
});

test("decision packages carry options, critique, guardian and status quo", () => {
  const ctx = context();
  const { scenarios } = simulateScenarios(ctx);
  const guardian = guardianVerifyPackage(scenarios, ctx);
  const { priorities, packages } = buildDecisionPackages({
    findings: [finding({})],
    scenarios,
    guardian,
    context: ctx,
  });
  assert.equal(priorities.length, 1);
  assert.equal(packages.length, 1);
  const pkg = packages[0];
  assert.ok(pkg.options.some((o) => o.id === "status-quo"));
  assert.ok(pkg.options.length >= 2);
  assert.ok(pkg.redTeam.counterarguments.length > 0);
  assert.equal(pkg.guardian.verdict, guardian.verdict);
  assert.match(pkg.ceoRecommendation, /CEO rekomenduje/);
  assert.ok(pkg.dedupeKey.startsWith("ceo:receivables:"));
});

test("decision packages fall back to best scenario without findings", () => {
  const ctx = context();
  const { scenarios } = simulateScenarios(ctx);
  const guardian = guardianVerifyPackage(scenarios, ctx);
  const { priorities, packages } = buildDecisionPackages({
    findings: [],
    scenarios,
    guardian,
    context: ctx,
  });
  assert.equal(priorities.length, 0);
  assert.equal(packages.length, 1);
  assert.match(packages[0].problem, /Najwyżej oceniony scenariusz/);
});

test("strategy outcome experience records the human decision", () => {
  const accepted = strategyOutcomeExperience({
    packageId: "pkg-1",
    topic: "margin",
    problem: "Marża spada",
    recommendedOptionId: "price-increase",
    scenarioKind: "price-increase",
    decision: "accepted",
    reason: "Zgoda zarządu",
  });
  assert.equal(accepted.kind, "strategy_outcome");
  assert.equal(accepted.agentId, "ceo");
  assert.equal(accepted.outcome, "confirmed");
  assert.equal(accepted.effectiveness, 1);
  assert.equal(accepted.verificationStatus, "verified");

  const rejected = strategyOutcomeExperience({
    packageId: "pkg-2",
    topic: "margin",
    problem: "Marża spada",
    recommendedOptionId: "price-increase",
    scenarioKind: "price-increase",
    decision: "rejected",
  });
  assert.equal(rejected.outcome, "refuted");
  assert.equal(rejected.effectiveness, 0);
});

test("scenario params validation rejects out-of-range values in Polish", () => {
  const bad = validateScenarioParams({ priceIncreasePercent: 500 });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /Podwyżka cen/);
  const good = validateScenarioParams({ priceIncreasePercent: "7.5" });
  assert.equal(good.ok, true);
  if (good.ok) assert.equal(good.value.priceIncreasePercent, 7.5);
});

test("briefing gains CEO priorities section only when priorities exist", () => {
  const twin = buildTwin({
    organizationId: "org-1",
    asOf: "2026-12-12",
    accounts: [],
    transactions: [],
    invoices: [],
    documents: [],
    integrations: {
      ksefConnected: false,
      ksefLastSyncAt: null,
      bankingActiveConnections: 0,
      bankingLastSyncAt: null,
    },
  });
  const forecast = forecastCashflow({
    asOf: "2026-12-12",
    days: 90,
    startingMinor: null,
    receivables: [],
    recurringCharges: [],
    vatDue: null,
  });
  const base = {
    organizationName: "Test Sp. z o.o.",
    date: "2026-12-12",
    timezone: "Europe/Warsaw",
    twin,
    forecast,
    previous: null,
    activity: { lines: [], newDocuments: 0, newInvoices: 0, newTransactions: 0 },
    findings: [],
    obligations: [],
    reviewQueueCount: 0,
    needsReconciliationCount: 0,
    risingCosts: [],
  };
  const without = buildBriefing(base);
  assert.equal(without.sections.length, 5);
  const withCeo = buildBriefing({
    ...base,
    ceoPriorities: [
      { rank: 1, title: "Płynność: ryzyko", justification: "Prognoza ujemna." },
    ],
  });
  assert.equal(withCeo.sections.length, 6);
  assert.equal(withCeo.sections[2].id, "ceo-priorities");
  assert.match(withCeo.sections[2].items[0].text, /1\. Płynność/);
});
