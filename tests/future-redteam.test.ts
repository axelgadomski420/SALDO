import assert from "node:assert/strict";
import { test } from "node:test";

import {
  forecastCashflow,
  seasonalityProfile,
  type ScheduledFlow,
} from "../src/domain/forecast.ts";
import {
  verifyAnnualSummary,
  verifyForecast,
  verifyPaymentPackage,
  verifyPayrollTotals,
  verifyStatementBalance,
  verifyTaxCalculation,
} from "../src/domain/redteam.ts";
import { assertVerified } from "../src/server/redteam/service.ts";

const flow = (
  partial: Partial<ScheduledFlow> & Pick<ScheduledFlow, "date" | "amountMinor" | "kind">,
): ScheduledFlow => ({
  label: partial.kind,
  source: "test",
  certainty: "confirmed",
  ...partial,
});

test("forecast includes payables, advances, taxes, ZUS, loans and installments grosz for grosz", () => {
  const forecast = forecastCashflow({
    asOf: "2026-12-14",
    days: 180,
    startingMinor: 1000_00,
    receivables: [{
      invoiceId: "inv-1", number: "FV/1", buyerName: "Klient",
      dueDate: "2026-12-20", openMinor: 500_00, historicalDelayDays: 0,
    }],
    recurringCharges: [],
    vatDue: null,
    scheduledFlows: [
      flow({ date: "2026-12-18", amountMinor: -300_00, kind: "payable", label: "Zobowiązanie zakupowe" }),
      flow({ date: "2026-12-19", amountMinor: -100_00, kind: "advance-out", label: "Zaliczka do dostawcy" }),
      flow({ date: "2026-12-25", amountMinor: -123_45, kind: "vat", label: "VAT 2026-11", certainty: "estimated" }),
      flow({ date: "2026-12-15", amountMinor: -200_00, kind: "zus", label: "ZUS 2026-11" }),
      flow({ date: "2027-01-10", amountMinor: -250_00, kind: "loan", label: "Rata leasingu" }),
      flow({ date: "2027-01-05", amountMinor: 80_00, kind: "installment", label: "Rata ugody" }),
      flow({ date: "2027-02-01", amountMinor: -400_00, kind: "tax", label: "CIT zaliczka" }),
    ],
    restrictedInflows: [
      flow({ date: "2027-01-15", amountMinor: 900_00, kind: "grant", label: "Transza grantu", certainty: "planned" }),
    ],
  });
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  assert.ok(base);
  // 100000 +50000 -30000 -10000 -12345 -20000 -25000 +8000 -40000
  assert.equal(base.endingMinor, 20_655);
  // Grant tranche is restricted: reported, never in free cash.
  assert.equal(forecast.restrictedInflows.length, 1);
  assert.ok(!base.events.some((e) => e.kind === "grant"));
  // Horizons 30/90/180 derived from the same daily path.
  assert.deepEqual(forecast.horizons.map((h) => h.days), [30, 90, 180]);
  assert.equal(forecast.horizons[2].baseEndingMinor, base.endingMinor);
  // Source totals expose every obligation kind.
  const kinds = forecast.sourceTotals.map((t) => t.kind);
  for (const kind of ["payable", "advance-out", "vat", "zus", "loan", "installment", "tax", "receivable"]) {
    assert.ok(kinds.includes(kind as never), `missing ${kind}`);
  }
  // Obligations are not scaled by scenarios: crisis pays the same VAT.
  const crisis = forecast.scenarios.find((s) => s.assumptions.id === "crisis");
  assert.equal(
    crisis?.events.find((e) => e.kind === "vat")?.amountMinor, -123_45);
  // Inflow installments are scaled like receivables in crisis (70%).
  assert.equal(
    crisis?.events.find((e) => e.kind === "installment")?.amountMinor, 56_00);
  // RED TEAM independently recalculates the whole forecast.
  const verification = verifyForecast(forecast);
  assert.equal(verification.status, "verified", verification.issues.join(" "));
  assert.equal(verification.differenceMinor, 0);
});

test("liquidity gap is detected early with concrete preventive actions", () => {
  const forecast = forecastCashflow({
    asOf: "2026-12-14",
    days: 90,
    startingMinor: 100_00,
    receivables: [{
      invoiceId: "inv-2", number: "FV/2", buyerName: "Dłużnik",
      dueDate: "2026-11-01", openMinor: 500_00, historicalDelayDays: 60,
    }],
    recurringCharges: [],
    vatDue: null,
    scheduledFlows: [
      flow({ date: "2026-12-20", amountMinor: -400_00, kind: "payable" }),
      flow({ date: "2026-12-25", amountMinor: -100_00, kind: "zus" }),
    ],
  });
  assert.ok(forecast.liquidityGap);
  assert.equal(forecast.liquidityGap.firstNegativeDate, "2026-12-20");
  assert.equal(forecast.liquidityGap.gapMinor, 400_00);
  assert.equal(forecast.liquidityGap.daysUntilGap, 6);
  const actions = forecast.liquidityGap.preventiveActions.join(" ");
  assert.match(actions, /Zabezpiecz co najmniej 400\.00 zł/);
  assert.match(actions, /przeterminowane należności 500\.00 zł/);
  assert.match(actions, /Negocjuj przesunięcie zobowiązań zakupowych 400\.00 zł/);
});

test("seasonality needs 12 months and only counts the residual over receivables", () => {
  const short = seasonalityProfile(
    [{ month: "2026-11", inflowMinor: 100_00, outflowMinor: 50_00 }]);
  assert.equal(short.sufficient, false);

  const history = Array.from({ length: 12 }, (_, i) => ({
    month: `2026-${String(i + 1).padStart(2, "0")}`,
    inflowMinor: 1000_00,
    outflowMinor: 600_00,
  }));
  const profile = seasonalityProfile(history);
  assert.equal(profile.sufficient, true);
  assert.equal(profile.averageMonthlyInflowMinor, 1000_00);

  const forecast = forecastCashflow({
    asOf: "2026-12-14",
    days: 90,
    startingMinor: 0,
    receivables: [{
      invoiceId: "inv-3", number: "FV/3", buyerName: "Klient",
      dueDate: "2027-01-20", openMinor: 600_00, historicalDelayDays: 0,
    }],
    recurringCharges: [],
    vatDue: null,
    monthlyHistory: history,
  });
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  const seasonal = base?.events.filter((e) => e.kind === "seasonal") ?? [];
  // Jan residual: 1000 - 600 already invoiced = 400, base counts 50%.
  assert.ok(seasonal.some((e) => e.date === "2027-01-31" && e.amountMinor === 200_00));
  // Feb/Mar have no receivables: full residual 1000 at 50% in base.
  assert.ok(seasonal.some((e) => e.date === "2027-02-28" && e.amountMinor === 500_00));
  const crisis = forecast.scenarios.find((s) => s.assumptions.id === "crisis");
  assert.ok(!crisis?.events.some((e) => e.kind === "seasonal"));
});

test("RED TEAM detects a deliberately wrong forecast and blocks", () => {
  const forecast = forecastCashflow({
    asOf: "2026-12-14",
    days: 30,
    startingMinor: 100_00,
    receivables: [],
    recurringCharges: [],
    vatDue: null,
    scheduledFlows: [flow({ date: "2026-12-20", amountMinor: -40_00, kind: "payable" })],
  });
  const tampered = {
    ...forecast,
    scenarios: forecast.scenarios.map((s) =>
      s.assumptions.id === "base"
        ? { ...s, endingMinor: s.endingMinor + 1 }
        : s),
  };
  const verification = verifyForecast(tampered);
  assert.equal(verification.status, "discrepancy");
  assert.equal(verification.differenceMinor, 1);
  assert.throws(() => assertVerified(verification), /RED TEAM/);
});

test("RED TEAM verifies tax, payroll, payment package, statement and annual return", () => {
  const tax = verifyTaxCalculation({
    kind: "vat", period: "2026-11", amountMinor: 123_00, excessMinor: 0,
    breakdown: [
      { label: "VAT należny (sprzedaż)", amountMinor: 223_00 },
      { label: "VAT naliczony (zakupy z ekstrakcją)", amountMinor: 100_00 },
      { label: "VAT do zapłaty (pełne złote)", amountMinor: 123_00 },
    ],
    rules: [{ id: "pl.vat", legalBasis: "art. 103 ustawy o VAT", sourceUrl: "https://example.test" }],
  });
  assert.equal(tax.status, "verified", tax.issues.join(" "));

  const vatExcess = verifyTaxCalculation({
    kind: "vat", period: "2026-11", amountMinor: 0, excessMinor: 19_00,
    breakdown: [
      { label: "VAT należny (sprzedaż)", amountMinor: 0 },
      { label: "VAT naliczony (zakupy z ekstrakcją)", amountMinor: 19_00 },
      { label: "Do zwrotu lub przeniesienia na następny okres (pełne złote)", amountMinor: 19_00 },
    ],
    rules: [{ id: "pl.vat", legalBasis: "art. 87 ustawy o VAT", sourceUrl: "https://example.test" }],
  });
  assert.equal(vatExcess.status, "verified", vatExcess.issues.join(" "));

  const badTax = verifyTaxCalculation({
    kind: "pit", period: "2026-11", amountMinor: 999_00,
    breakdown: [{ label: "Zaliczka za okres (szacunek)", amountMinor: 100_00 }],
    rules: [{ id: "pl.pit", legalBasis: "art. 44 ustawy o PIT", sourceUrl: "https://example.test" }],
  });
  assert.equal(badTax.status, "discrepancy");
  assert.throws(() => assertVerified(badTax), /RED TEAM/);

  const payroll = verifyPayrollTotals("2026-11",
    { grossTotalMinor: 300_00, netTotalMinor: 220_00, zusTotalMinor: 90_00, pitTotalMinor: 20_00 },
    [
      { grossMinor: 100_00, netMinor: 70_00, zusMinor: 30_00, pitMinor: 5_00 },
      { grossMinor: 200_00, netMinor: 150_00, zusMinor: 60_00, pitMinor: 15_00 },
    ]);
  assert.equal(payroll.status, "verified");

  const badPayroll = verifyPayrollTotals("2026-11",
    { grossTotalMinor: 300_00, netTotalMinor: 221_00, zusTotalMinor: 90_00, pitTotalMinor: 20_00 },
    [{ grossMinor: 300_00, netMinor: 220_00, zusMinor: 90_00, pitMinor: 20_00 }]);
  assert.equal(badPayroll.status, "discrepancy");

  assert.equal(verifyPaymentPackage({
    recipientName: "Dostawca", amountMinor: 100_00, sourceAmountMinor: 100_00,
  }).status, "verified");
  assert.equal(verifyPaymentPackage({
    recipientName: "Dostawca", amountMinor: 101_00, sourceAmountMinor: 100_00,
  }).status, "discrepancy");

  assert.equal(verifyStatementBalance({
    fiscalYear: 2026, totalAssetsMinor: 500_00, totalLiabilitiesMinor: 500_00,
  }).status, "verified");
  assert.equal(verifyStatementBalance({
    fiscalYear: 2026, totalAssetsMinor: 500_00, totalLiabilitiesMinor: 499_00,
  }).status, "discrepancy");

  assert.equal(verifyAnnualSummary({
    form: "cit-8", year: 2026, taxMinor: 1000_00, advancesPaidMinor: 700_00,
    payableMinor: 300_00, overpaymentMinor: 0,
  }).status, "verified");
  assert.equal(verifyAnnualSummary({
    form: "cit-8", year: 2026, taxMinor: 1000_00, advancesPaidMinor: 700_00,
    payableMinor: 301_00, overpaymentMinor: 0,
  }).status, "discrepancy");
});
