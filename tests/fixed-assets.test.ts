import assert from "node:assert/strict";
import { test } from "node:test";

import { accountantFindings } from "../src/domain/agents.ts";
import {
  depreciationSchedule,
  disposalResultMinor,
  kstRate,
  oneOffEligibility,
  validateAssetInput,
  valueAsOf,
} from "../src/domain/fixedAssets.ts";
import { can } from "../src/domain/organizations.ts";
import { buildFinancialReport, makePeriod } from "../src/domain/reports.ts";
import {
  calculateCit,
  calculatePit,
  type IncomeData,
} from "../src/domain/tax/calculations.ts";
import { defaultTaxSettings } from "../src/domain/tax/rules.ts";
import { buildTwin } from "../src/domain/twin.ts";

const base = {
  initialValueMinor: 12_000_00,
  commissionedDate: "2026-01-15",
  track: { method: "linear" as const, rateBps: 3000 },
};

test("KŚT seed: exact and group rates, unknown outside seed", () => {
  assert.equal(kstRate("487")?.rateBps, 3000);
  assert.equal(kstRate("741")?.rateBps, 2000);
  assert.equal(kstRate("491")?.symbol, "4");
  assert.equal(kstRate(""), null);
});

test("linear plan starts month after commissioning, grosz rounding, final equalising", () => {
  const schedule = depreciationSchedule(base);
  assert.equal(schedule[0].period, "2026-02");
  assert.equal(schedule[0].amountMinor, 30_000);
  assert.equal(schedule.length, 40);
  assert.equal(schedule.at(-1)?.accumulatedMinor, 12_000_00);
  assert.equal(schedule.at(-1)?.netBookValueMinor, 0);
  // odd amount: 10 001 zł at 20% -> monthly 166,68..., sum exact
  const odd = depreciationSchedule({
    initialValueMinor: 10_001_00,
    commissionedDate: "2026-03-01",
    track: { method: "linear", rateBps: 2000 },
  });
  assert.equal(odd.reduce((s, e) => s + e.amountMinor, 0), 10_001_00);
  assert.equal(odd.at(-1)?.netBookValueMinor, 0);
});

test("one-off lands in commissioning month; eligibility routes", () => {
  const schedule = depreciationSchedule({ ...base, track: { method: "one-off", rateBps: 0 } });
  assert.deepEqual(
    schedule.map((e) => [e.period, e.amountMinor]),
    [["2026-01", 12_000_00]],
  );
  assert.equal(
    oneOffEligibility({
      initialValueMinor: 9_999_00,
      kstSymbol: "8",
      factoryNew: false,
      passengerCar: false,
      smallTaxpayerOrStarting: false,
    }).route,
    "low-value",
  );
  assert.equal(
    oneOffEligibility({
      initialValueMinor: 50_000_00,
      kstSymbol: "487",
      factoryNew: true,
      passengerCar: false,
      smallTaxpayerOrStarting: false,
    }).route,
    "factory-new",
  );
  assert.equal(
    oneOffEligibility({
      initialValueMinor: 50_000_00,
      kstSymbol: "741",
      factoryNew: false,
      passengerCar: true,
      smallTaxpayerOrStarting: true,
    }).eligible,
    false,
  );
  assert.equal(
    oneOffEligibility({
      initialValueMinor: 50_000_00,
      kstSymbol: "5",
      factoryNew: false,
      passengerCar: false,
      smallTaxpayerOrStarting: true,
    }).route,
    "de-minimis",
  );
});

test("degressive switches to linear and fully depreciates", () => {
  const schedule = depreciationSchedule({
    initialValueMinor: 100_000_00,
    commissionedDate: "2026-01-10",
    track: { method: "degressive", rateBps: 2000, coefficientX100: 200 },
  });
  // year 1: 40% of initial /12
  assert.equal(schedule[0].amountMinor, Math.round(100_000_00 * 0.4 / 12));
  assert.equal(schedule.at(-1)?.netBookValueMinor, 0);
  assert.equal(schedule.reduce((s, e) => s + e.amountMinor, 0), 100_000_00);
  // monthly amounts never increase after switch
  const amounts = schedule.map((e) => e.amountMinor);
  const peak = amounts.indexOf(Math.max(...amounts));
  for (let i = peak + 1; i < amounts.length - 1; i += 1) {
    assert.ok(amounts[i] <= amounts[i - 1] + 1, `month ${i}`);
  }
});

test("improvement raises base from next month; suspension extends plan", () => {
  const improved = depreciationSchedule({
    ...base,
    events: [{ kind: "improvement", date: "2026-06-20", amountMinor: 6_000_00 }],
  });
  const june = improved.find((e) => e.period === "2026-06");
  const july = improved.find((e) => e.period === "2026-07");
  assert.equal(june?.amountMinor, 30_000);
  assert.equal(july?.amountMinor, 45_000);
  assert.equal(improved.at(-1)?.accumulatedMinor, 18_000_00);

  const suspended = depreciationSchedule({
    ...base,
    events: [
      { kind: "suspension", date: "2026-03-01", untilPeriod: "2026-05" },
    ],
  });
  assert.equal(suspended.some((e) => e.period === "2026-04"), false);
  assert.equal(suspended.length, 40);
  assert.equal(suspended.at(-1)?.period, "2029-08");
});

test("disposal includes disposal month then stops; result gain/loss", () => {
  const schedule = depreciationSchedule({
    ...base,
    events: [{ kind: "disposal", date: "2026-05-20" }],
  });
  assert.deepEqual(
    schedule.map((e) => e.period),
    ["2026-02", "2026-03", "2026-04", "2026-05"],
  );
  const value = valueAsOf(base, "2026-05");
  assert.equal(value.accumulatedMinor, 120_000);
  assert.equal(value.netBookValueMinor, 12_000_00 - 120_000);
  assert.equal(disposalResultMinor(11_000_00, value.netBookValueMinor), 20_000);
  assert.equal(disposalResultMinor(0, value.netBookValueMinor), -1_080_000);
});

test("book residual value is never depreciated below", () => {
  const schedule = depreciationSchedule({ ...base, track: { ...base.track, residualMinor: 2_000_00 } });
  assert.equal(schedule.at(-1)?.netBookValueMinor, 2_000_00);
  assert.equal(schedule.reduce((s, e) => s + e.amountMinor, 0), 10_000_00);
});

test("validation: manual rate outside seed needs justification", () => {
  const problem = validateAssetInput({
    name: "Maszyna",
    kstSymbol: "999",
    commissionedDate: "2026-01-01",
    initialValueMinor: 50_000_00,
    taxMethod: "linear",
    taxRateBps: 1000,
    rateJustification: null,
  });
  assert.ok(problem?.includes("seeda"));
  assert.equal(
    validateAssetInput({
      name: "Laptop",
      kstSymbol: "487",
      commissionedDate: "2026-01-01",
      initialValueMinor: 12_000_00,
      taxMethod: "linear",
      taxRateBps: 3000,
      rateJustification: null,
    }),
    null,
  );
});

test("permissions: viewer reads, accountant manages assets", () => {
  assert.equal(can("viewer", "assets:read"), true);
  assert.equal(can("viewer", "assets:manage"), false);
  assert.equal(can("accountant", "assets:manage"), true);
  assert.equal(can("owner", "assets:manage"), true);
});

function income(partial: Partial<IncomeData> = {}): IncomeData {
  return {
    revenueYtdMinor: 0,
    revenuePeriodMinor: 0,
    documentedCostsYtdMinor: 0,
    bankCostsYtdMinor: 0,
    unextractedDocuments: 0,
    unmatchedInflowsMinor: 0,
    salesCount: 0,
    purchaseCount: 0,
    ...partial,
  };
}

test("tax engine subtracts tax depreciation in PIT and CIT", () => {
  const data = income({
    revenueYtdMinor: 200_000_00,
    documentedCostsYtdMinor: 50_000_00,
    depreciationYtdMinor: 12_000_00,
  });
  const pit = calculatePit({
    period: "2026-12",
    settings: { ...defaultTaxSettings("jdg", "kpir"), configured: true },
    data,
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.ok(pit.breakdown.some((l) => l.label.includes("Amortyzacja")));
  const citSettings = {
    ...defaultTaxSettings("company", "full-accounting"),
    configured: true,
    citSmallTaxpayer: true,
  };
  const cit = calculateCit({
    period: "2026-12",
    settings: citSettings,
    data,
    priorAdvancesMinor: 0,
    evidence: [],
  });
  const without = calculateCit({
    period: "2026-12",
    settings: citSettings,
    data: { ...data, depreciationYtdMinor: 0 },
    priorAdvancesMinor: 0,
    evidence: [],
  });
  assert.ok(cit.breakdown.some((l) => l.label.includes("Amortyzacja")));
  assert.ok((cit.amountMinor ?? 0) < (without.amountMinor ?? 0));
});

test("report balance carries fixed assets net from the register", () => {
  const report = buildFinancialReport({
    organizationKind: "company",
    taxRegime: "full-accounting",
    period: makePeriod("2026-06-01", "2026-06-30"),
    generatedAt: "2026-07-05T08:00:00.000Z",
    accounts: [
      { code: "010", name: "Środki trwałe", kind: "asset" },
      { code: "070", name: "Umorzenie", kind: "asset" },
      { code: "130", name: "Rachunek bankowy", kind: "asset" },
    ],
    journalLines: [
      { date: "2026-06-10", accountCode: "010", debitMinor: 12_000_00, creditMinor: 0 },
      { date: "2026-06-28", accountCode: "070", debitMinor: 0, creditMinor: 1_500_00 },
    ],
    salesInvoices: [],
    purchaseInvoices: [],
    bankAccounts: [{ currency: "PLN", balanceMinor: 5_000_00 }],
    transactions: [],
    tax: {
      vatPayableMinor: 0,
      vatExcessMinor: 0,
      complete: true,
      warnings: [],
      obligationsEstimatedMinor: 0,
    },
    pendingProposals: 0,
    unpostedDocuments: 0,
    grantRestrictedMinor: 0,
    fixedAssetsNetMinor: 10_500_00,
  });
  const line = report.balanceSheet.assets.find((l) => l.key === "fixed-assets");
  assert.equal(line?.amountMinor, 10_500_00);
});

function twin() {
  return buildTwin({
    organizationId: "org-1",
    asOf: "2026-06-30",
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
    fixedAssets: { netMinor: 10_500_00, grossMinor: 12_000_00, count: 1 },
  });
}

test("twin carries fixed assets with provenance", () => {
  const result = twin();
  assert.equal(result.fixedAssets.netMinor, 10_500_00);
  assert.equal(result.fixedAssets.count, 1);
});

test("ACCOUNTANT findings: missing depreciation, fully depreciated, inventory", () => {
  const findings = accountantFindings(twin(), {
    accounting: {
      pendingProposals: [],
      unpostedDocuments: [],
      periodsToClose: [],
      vatRegisterDifferenceMinor: null,
      vatPeriod: "2026-06",
      fixedAssets: {
        missingDepreciation: [
          { id: "a1", label: "ST/2026/1 Laptop", period: "2026-05" },
        ],
        fullyDepreciatedInUse: [{ id: "a2", label: "ST/2021/2 Monitor" }],
        lastInventoryDate: null,
        activeCount: 2,
      },
    },
  });
  const types = findings.map((f) => f.type);
  assert.ok(types.includes("depreciation-missing"));
  assert.ok(types.includes("fully-depreciated-in-use"));
  assert.ok(types.includes("inventory-due"));
});
