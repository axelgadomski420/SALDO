import assert from "node:assert/strict";
import { test } from "node:test";

import { runAgentRules, type AgentExtras } from "../src/domain/agents.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";
import {
  buildGrantReport,
  checkAllocation,
  grantFirewall,
  renderGrantReportCsv,
  renderGrantReportHtml,
  requiredOwnContributionMinor,
  summarizeProject,
  validateDonationInput,
  validateProjectInput,
  type BudgetLine,
  type GrantProject,
} from "../src/domain/ngo.ts";
import { can } from "../src/domain/organizations.ts";
import { buildTwin, type TwinInput } from "../src/domain/twin.ts";

const project: GrantProject = {
  id: "proj-1",
  organizationId: "org-ngo",
  name: "Program wsparcia",
  grantor: "Fundacja Grantowa",
  contractNumber: "UM/2026/1",
  periodStart: "2026-01-01",
  periodEnd: "2026-12-31",
  grantAmountMinor: 10_000_000,
  ownContributionRequiredMinor: 1_000_000,
  ownContributionRequiredBps: null,
  indirectCostLimitBps: 1500,
  status: "active",
};

const line: BudgetLine = {
  id: "line-1",
  projectId: "proj-1",
  category: "personel",
  name: "Wynagrodzenia",
  limitMinor: 6_000_000,
  isIndirect: false,
};

const indirectLine: BudgetLine = {
  id: "line-2",
  projectId: "proj-1",
  category: "administracja",
  name: "Koszty pośrednie",
  limitMinor: 1_000_000,
  isIndirect: true,
};

function allocationCheck(
  partial: Partial<Parameters<typeof checkAllocation>[0]> = {},
) {
  return checkAllocation({
    project,
    budgetLine: line,
    lineUsedMinor: 0,
    directAllocatedMinor: 0,
    indirectAllocatedMinor: 0,
    allocatedMinor: 123_000,
    sourceAmountMinor: 123_000,
    sourceAlreadyAllocatedMinor: 0,
    costDate: "2026-06-15",
    sourceConfirmed: true,
    declaredCategory: null,
    fundingSource: "grant",
    sourceType: "document",
    ...partial,
  });
}

test("ngo permissions: ngo:read/ngo:manage by role", () => {
  assert.equal(can("owner", "ngo:manage"), true);
  assert.equal(can("admin", "ngo:manage"), true);
  assert.equal(can("accountant", "ngo:manage"), true);
  assert.equal(can("viewer", "ngo:read"), true);
  assert.equal(can("viewer", "ngo:manage"), false);
  assert.equal(can("agent", "ngo:read"), true);
  assert.equal(can("agent", "ngo:manage"), false);
});

test("project validation rejects bad period and amounts", () => {
  const bad = validateProjectInput({
    name: "Projekt X",
    grantor: "Grantodawca Y",
    periodStart: "2026-12-31",
    periodEnd: "2026-01-01",
    grantAmountMinor: -5,
    status: "active",
  });
  assert.equal(bad.ok, false);
  const good = validateProjectInput({
    name: "Projekt X",
    grantor: "Grantodawca Y",
    contractNumber: null,
    periodStart: "2026-01-01",
    periodEnd: "2026-12-31",
    grantAmountMinor: 100_000,
    ownContributionRequiredMinor: 0,
    ownContributionRequiredBps: 1000,
    indirectCostLimitBps: null,
    status: "draft",
  });
  assert.equal(good.ok, true);
});

test("donation validation: anonymous and restricted rules", () => {
  // Anonymous donations never store a donor name, even if one was typed.
  const anonymous = validateDonationInput({
    anonymous: true,
    donorName: "Jan",
    amountMinor: 1000,
    donationDate: "2026-01-01",
    restricted: false,
  });
  assert.equal(anonymous.ok, true);
  if (anonymous.ok) assert.equal(anonymous.value.donorName, null);
  assert.equal(
    validateDonationInput({
      anonymous: false,
      donorName: "Jan",
      amountMinor: 1000,
      donationDate: "2026-01-01",
      restricted: true,
      purpose: null,
    }).ok,
    false,
  );
  assert.equal(
    validateDonationInput({
      anonymous: true,
      donorName: null,
      amountMinor: 1000,
      donationDate: "2026-01-01",
      restricted: true,
      purpose: "Program wsparcia",
    }).ok,
    true,
  );
});

test("own contribution: percent of total value, higher requirement wins", () => {
  // 10% of total => grant 9 000 000 is 90%, own = 1 000 000.
  assert.equal(
    requiredOwnContributionMinor({
      grantAmountMinor: 9_000_000,
      ownContributionRequiredMinor: 0,
      ownContributionRequiredBps: 1000,
    }),
    1_000_000,
  );
  assert.equal(
    requiredOwnContributionMinor({
      grantAmountMinor: 9_000_000,
      ownContributionRequiredMinor: 2_000_000,
      ownContributionRequiredBps: 1000,
    }),
    2_000_000,
  );
});

test("allocation eligibility: happy path and >90% line warning", () => {
  const ok = allocationCheck();
  assert.equal(ok.eligible, true);
  assert.deepEqual(ok.reasons, []);
  const nearLimit = allocationCheck({ lineUsedMinor: 5_500_000 });
  assert.equal(nearLimit.eligible, true);
  assert.ok(nearLimit.warnings.some((w) => w.includes("%")));
});

test("allocation blocked after project period and before it", () => {
  const after = allocationCheck({ costDate: "2027-01-15" });
  assert.equal(after.eligible, false);
  assert.ok(after.reasons.some((r) => r.includes("po okresie")));
  const before = allocationCheck({ costDate: "2025-12-31" });
  assert.equal(before.eligible, false);
  assert.ok(before.reasons.some((r) => r.includes("przed okresem")));
});

test("allocation limits: source amount, 100% sum, budget line", () => {
  assert.equal(allocationCheck({ allocatedMinor: 200_000 }).eligible, false);
  const over100 = allocationCheck({
    allocatedMinor: 60_000,
    sourceAlreadyAllocatedMinor: 70_000,
  });
  assert.equal(over100.eligible, false);
  assert.ok(over100.reasons.some((r) => r.includes("100%")));
  const overLine = allocationCheck({ lineUsedMinor: 5_950_000 });
  assert.equal(overLine.eligible, false);
  assert.ok(overLine.reasons.some((r) => r.includes("limit linii")));
});

test("allocation blocked: unconfirmed source, category, closed project", () => {
  assert.equal(allocationCheck({ sourceConfirmed: false }).eligible, false);
  const category = allocationCheck({ declaredCategory: "sprzęt" });
  assert.equal(category.eligible, false);
  assert.ok(category.reasons.some((r) => r.includes("Kategoria")));
  assert.equal(
    allocationCheck({ project: { ...project, status: "closed" } }).eligible,
    false,
  );
});

test("volunteer contribution is manual-only, manual is volunteer-only", () => {
  assert.equal(
    allocationCheck({ fundingSource: "volunteer" }).eligible,
    false,
  );
  assert.equal(
    allocationCheck({ sourceType: "manual", fundingSource: "grant" })
      .eligible,
    false,
  );
  assert.equal(
    allocationCheck({ sourceType: "manual", fundingSource: "volunteer" })
      .eligible,
    true,
  );
});

test("indirect cost cap warns but does not block", () => {
  const check = allocationCheck({
    budgetLine: indirectLine,
    directAllocatedMinor: 1_000_000,
    indirectAllocatedMinor: 100_000,
    allocatedMinor: 100_000,
    sourceAmountMinor: 100_000,
  });
  assert.equal(check.eligible, true);
  assert.ok(check.warnings.some((w) => w.includes("pośrednie")));
});

test("project summary: own contribution, tranches, balance, lines", () => {
  const summary = summarizeProject({
    project,
    budgetLines: [line, indirectLine],
    tranches: [
      {
        label: "I",
        plannedDate: "2026-02-01",
        plannedAmountMinor: 5_000_000,
        receivedDate: "2026-02-03",
        receivedAmountMinor: 5_000_000,
      },
      {
        label: "II",
        plannedDate: "2026-08-01",
        plannedAmountMinor: 5_000_000,
        receivedDate: null,
        receivedAmountMinor: null,
      },
    ],
    allocations: [
      { budgetLineId: "line-1", allocatedMinor: 3_000_000, fundingSource: "grant", eligible: true },
      { budgetLineId: "line-1", allocatedMinor: 400_000, fundingSource: "own", eligible: true },
      { budgetLineId: "line-1", allocatedMinor: 300_000, fundingSource: "donation", eligible: true },
      { budgetLineId: "line-1", allocatedMinor: 100_000, fundingSource: "volunteer", eligible: true },
      { budgetLineId: "line-1", allocatedMinor: 999_000, fundingSource: "grant", eligible: false },
    ],
  });
  assert.equal(summary.grantAllocatedMinor, 3_000_000);
  assert.equal(summary.ownAllocatedMinor, 800_000);
  assert.equal(summary.requiredOwnMinor, 1_000_000);
  assert.equal(summary.ownMissingMinor, 200_000);
  assert.equal(summary.tranchesReceivedMinor, 5_000_000);
  assert.equal(summary.projectBalanceMinor, 2_000_000);
  assert.equal(summary.restrictedCashMinor, 2_000_000);
  const usage = summary.lines.find((l) => l.budgetLineId === "line-1");
  assert.equal(usage?.usedMinor, 3_800_000);
  assert.equal(usage?.remainingMinor, 2_200_000);
});

test("grant firewall: free vs restricted, per-project floor", () => {
  const summaryA = summarizeProject({
    project,
    budgetLines: [line],
    tranches: [
      { label: "I", plannedDate: "2026-02-01", plannedAmountMinor: 5_000_000, receivedDate: "2026-02-03", receivedAmountMinor: 5_000_000 },
    ],
    allocations: [
      { budgetLineId: "line-1", allocatedMinor: 3_000_000, fundingSource: "grant", eligible: true },
    ],
  });
  const summaryB = summarizeProject({
    project: { ...project, id: "proj-2" },
    budgetLines: [line],
    tranches: [],
    allocations: [
      { budgetLineId: "line-1", allocatedMinor: 1_000_000, fundingSource: "grant", eligible: true },
    ],
  });
  const firewall = grantFirewall({
    totalCashMinor: 10_000_000,
    projects: [
      { projectId: "proj-1", name: "A", status: "active", summary: summaryA },
      { projectId: "proj-2", name: "B", status: "active", summary: summaryB },
      { projectId: "proj-3", name: "C", status: "closed", summary: summaryA },
    ],
    unusedRestrictedDonationsMinor: 500_000,
  });
  // A restricted 2 000 000; B pre-financed (floor 0, does not mask A);
  // closed C excluded; restricted donations add 500 000.
  assert.equal(firewall.restrictedGrantMinor, 2_000_000);
  assert.equal(firewall.restrictedMinor, 2_500_000);
  assert.equal(firewall.freeMinor, 7_500_000);
  assert.equal(firewall.projects.length, 2);
  assert.equal(
    firewall.projects.find((p) => p.projectId === "proj-2")?.preFinancingMinor,
    1_000_000,
  );
  const noBalance = grantFirewall({
    totalCashMinor: null,
    projects: [],
    unusedRestrictedDonationsMinor: 0,
  });
  assert.equal(noBalance.freeMinor, null);
});

function twinInput(partial: Partial<TwinInput> = {}): TwinInput {
  return {
    organizationId: "org-ngo",
    asOf: "2026-12-12",
    accounts: [
      {
        id: "acc-1",
        name: "Konto NGO",
        currency: "PLN",
        balanceMinor: 1_000_000,
        balanceUpdatedAt: "2026-12-12T08:00:00Z",
      },
    ],
    transactions: [],
    invoices: [],
    documents: [],
    integrations: {
      ksefConnected: false,
      ksefLastSyncAt: null,
      bankingActiveConnections: 1,
      bankingLastSyncAt: "2026-12-12T08:00:00Z",
    },
    ...partial,
  };
}

test("twin grant firewall: cash split and health uses free cash", () => {
  const twin = buildTwin(
    twinInput({
      grantFirewall: {
        restrictedMinor: 800_000,
        restrictedGrantMinor: 700_000,
        restrictedDonationsMinor: 100_000,
        projects: [
          {
            projectId: "proj-1",
            name: "Program wsparcia",
            status: "active",
            projectBalanceMinor: 700_000,
            restrictedCashMinor: 700_000,
            preFinancingMinor: 0,
          },
        ],
      },
    }),
  );
  assert.equal(twin.cash.totalMinor, 1_000_000);
  assert.equal(twin.cash.restrictedMinor, 800_000);
  assert.equal(twin.cash.freeMinor, 200_000);
  assert.equal(twin.grantFirewall.freeMinor, 200_000);
  assert.equal(twin.grantFirewall.projects.length, 1);
  assert.ok(twin.cash.provenance.note.includes("Grant Firewall"));
  // Health liquidity is judged on free cash: same total balance without
  // restricted funds scores no worse than with 80% restricted.
  const unrestricted = buildTwin(twinInput());
  const liquidityOf = (t: typeof twin) =>
    t.health.components.find((c) => c.id === "liquidity")?.score ?? null;
  const restrictedScore = liquidityOf(twin);
  const freeScore = liquidityOf(unrestricted);
  if (restrictedScore !== null && freeScore !== null) {
    assert.ok(restrictedScore <= freeScore);
  }
});

test("twin without firewall is unchanged (restricted zero)", () => {
  const twin = buildTwin(twinInput());
  assert.equal(twin.cash.restrictedMinor, 0);
  assert.equal(twin.cash.freeMinor, 1_000_000);
  assert.deepEqual(twin.grantFirewall.projects, []);
});

test("grant report aggregations, CSV and HTML with Evidence ID", () => {
  const report = buildGrantReport({
    project,
    budgetLines: [line, indirectLine],
    tranches: [
      { label: "I", plannedDate: "2026-02-01", plannedAmountMinor: 5_000_000, receivedDate: "2026-02-03", receivedAmountMinor: 5_000_000 },
    ],
    allocations: [
      {
        costDate: "2026-03-10",
        description: "Faktura zakupowa FV/1",
        budgetLineId: "line-1",
        category: "personel",
        allocatedMinor: 123_000,
        fundingSource: "grant",
        evidenceId: "EV-2026-AAAA-BBBB-CCCC-DDDD",
        eligible: true,
      },
      {
        costDate: "2026-09-10",
        description: "Wolontariat",
        budgetLineId: "line-1",
        category: "personel",
        allocatedMinor: 50_000,
        fundingSource: "volunteer",
        evidenceId: null,
        eligible: true,
      },
      {
        costDate: "2026-03-11",
        description: "Odrzucony",
        budgetLineId: "line-1",
        category: "personel",
        allocatedMinor: 10_000,
        fundingSource: "grant",
        evidenceId: "EV-2026-XXXX",
        eligible: false,
      },
    ],
    reportFrom: "2026-01-01",
    reportTo: "2026-06-30",
  });
  const lineReport = report.lines.find((l) => l.name === "Wynagrodzenia");
  assert.equal(lineReport?.usedInPeriodMinor, 123_000);
  assert.equal(lineReport?.usedTotalMinor, 173_000);
  assert.equal(report.ownContribution.providedMinor, 50_000);
  assert.equal(report.ownContribution.missingMinor, 950_000);
  assert.equal(report.costs.length, 1);
  assert.equal(report.projectBalanceMinor, 5_000_000 - 123_000);

  const csv = renderGrantReportCsv(report);
  assert.ok(csv.includes("EV-2026-AAAA-BBBB-CCCC-DDDD"));
  assert.ok(csv.includes("1230,00"));
  assert.ok(!csv.includes("Odrzucony"));
  const html = renderGrantReportHtml(report);
  assert.ok(html.includes("Program wsparcia"));
  assert.ok(html.includes("EV-2026-AAAA-BBBB-CCCC-DDDD"));
});

test("ngo agent findings cover the grant risks", () => {
  const twin = buildTwin(twinInput());
  const forecast = forecastCashflow({
    asOf: "2026-12-12",
    days: 90,
    startingMinor: 1_000_000,
    receivables: [],
    recurringCharges: [],
    vatDue: null,
  });
  const extras: AgentExtras = {
    ngo: {
      projects: [
        {
          id: "proj-1",
          name: "Program wsparcia",
          status: "active",
          periodStart: "2026-01-01",
          periodEnd: "2026-12-31",
          grantAmountMinor: 10_000_000,
          grantAllocatedMinor: 4_000_000,
          ownAllocatedMinor: 100_000,
          requiredOwnMinor: 1_000_000,
          projectBalanceMinor: -500_000,
          lines: [
            {
              name: "Wynagrodzenia",
              category: "personel",
              limitMinor: 6_000_000,
              usedMinor: 5_700_000,
              usagePercent: 95,
            },
          ],
        },
      ],
      deadlines: [
        {
          id: "dl-1",
          projectId: "proj-1",
          projectName: "Program wsparcia",
          title: "Sprawozdanie roczne",
          dueDate: "2026-12-20",
          status: "upcoming",
        },
      ],
      rejectedAllocations: [
        {
          id: "alloc-1",
          projectName: "Program wsparcia",
          description: "Faktura po okresie",
          reasons: ["Data kosztu jest po okresie realizacji projektu."],
        },
      ],
      unusedRestrictedDonations: [
        {
          id: "don-1",
          purpose: "Program wsparcia",
          unusedMinor: 200_000,
          donationDate: "2026-10-01",
        },
      ],
    },
  };
  const findings = runAgentRules("ngo", twin, forecast, extras);
  const types = new Set(findings.map((f) => f.type));
  assert.ok(types.has("budget-line-nearly-exhausted"), [...types].join(","));
  assert.ok(
    [...types].some((t) => t.includes("deadline") || t.includes("report")),
    [...types].join(","),
  );
  assert.ok(findings.length >= 5, [...types].join(","));
  assert.ok(findings.every((f) => f.agentId === "ngo"));
  // Without NGO context the agent stays silent (non-NGO organizations).
  assert.deepEqual(runAgentRules("ngo", twin, forecast, {}), []);
});
