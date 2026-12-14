import assert from "node:assert/strict";
import test from "node:test";
import {
  calculatePayroll,
  isValidPesel,
  isValidPolishIban,
  maskIban,
  maskPesel,
  payrollParams,
  payrollPostingLines,
  peselBirthDate,
} from "../src/domain/payroll.ts";
import { AGENTS, payrollFindings } from "../src/domain/agents.ts";
import { can } from "../src/domain/organizations.ts";
import { generateObligations } from "../src/domain/tax/calendar.ts";
import { defaultTaxSettings } from "../src/domain/tax/rules.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";

test("payroll: 2026 minimum wage hand-verified (4806 zł gross)", () => {
  const r = calculatePayroll({
    year: 2026, contractKind: "employment", grossMinor: 480_600,
    pit2ReductionMinor: 30_000,
  });
  // Employee: 9,76% + 1,5% + 2,45% of 4806,00 = 469,07 + 72,09 + 117,75.
  assert.equal(r.employee.pensionMinor, 46_907);
  assert.equal(r.employee.disabilityMinor, 7_209);
  assert.equal(r.employee.sicknessMinor, 11_775);
  assert.equal(r.employee.socialTotalMinor, 65_891);
  // Health 9% of (4806,00 − 658,91) = 373,24; no art. 83 cap at this level.
  assert.equal(r.employee.healthMinor, 37_324);
  assert.equal(r.employee.healthCapped, false);
  // PIT base 3897 zł, 12% = 467,64 − 300 PIT-2 → 168 zł.
  assert.equal(r.taxableBaseMinor, 389_700);
  assert.equal(r.pitAdvanceMinor, 16_800);
  assert.equal(r.netMinor, 360_585);
  // Employer: 469,07 + 312,39 + 80,26 (1,67%) + 117,75 FP/FS + 4,81 FGŚP.
  assert.equal(r.employer.totalMinor, 98_428);
  assert.equal(r.employerCostMinor, 579_028);
  assert.equal(r.zusTotalMinor, 65_891 + 37_324 + 98_428);
});

test("payroll: crossing the 120 000 zł PIT threshold splits 12%/32%", () => {
  const r = calculatePayroll({
    year: 2026, contractKind: "employment", grossMinor: 2_000_000,
    pit2ReductionMinor: 30_000, ytdTaxableBaseMinor: 11_000_000,
  });
  assert.equal(r.taxableBaseMinor, 1_700_800);
  // 10 000 × 12% + 7 008 × 32% = 1 200 + 2 242,56 − 300 → 3 143 zł.
  assert.equal(r.pitAdvanceMinor, 314_300);
  assert.ok(r.warnings.some((w) => w.includes("32%")));
});

test("payroll: mandate student under 26 pays no ZUS/health", () => {
  const r = calculatePayroll({
    year: 2026, contractKind: "mandate", grossMinor: 500_000,
    studentUnder26: true,
  });
  assert.equal(r.employee.socialTotalMinor, 0);
  assert.equal(r.employee.healthMinor, 0);
  assert.equal(r.kupMinor, 100_000); // 20% KUP
  assert.equal(r.pitAdvanceMinor, 48_000);
  assert.equal(r.netMinor, 452_000);
});

test("payroll: mandate standard and health-only variant", () => {
  const full = calculatePayroll({
    year: 2026, contractKind: "mandate", grossMinor: 500_000,
  });
  assert.equal(full.employee.socialTotalMinor, 56_300); // no sickness
  assert.equal(full.employee.healthMinor, 39_933);
  assert.equal(full.kupMinor, 88_740);
  assert.equal(full.netMinor, 361_167);
  const healthOnly = calculatePayroll({
    year: 2026, contractKind: "mandate", grossMinor: 500_000,
    otherTitleAtLeastMinimum: true,
  });
  assert.equal(healthOnly.employee.socialTotalMinor, 0);
  assert.equal(healthOnly.employee.healthMinor, 45_000);
  assert.equal(healthOnly.employer.totalMinor, 0);
});

test("payroll: specific-work with and without 50% creative KUP", () => {
  const creative = calculatePayroll({
    year: 2026, contractKind: "specific-work", grossMinor: 500_000,
    creativeKup50: true,
  });
  assert.equal(creative.kupMinor, 250_000);
  assert.equal(creative.pitAdvanceMinor, 30_000);
  assert.equal(creative.netMinor, 470_000);
  const standard = calculatePayroll({
    year: 2026, contractKind: "specific-work", grossMinor: 500_000,
  });
  assert.equal(standard.kupMinor, 100_000);
  assert.equal(standard.netMinor, 452_000);
  // Small civil contract ≤ 200 zł: flat 12% ryczałt, no KUP.
  const small = calculatePayroll({
    year: 2026, contractKind: "specific-work", grossMinor: 20_000,
  });
  assert.equal(small.flatTax, true);
  assert.equal(small.pitAdvanceMinor, 2_400);
});

test("payroll: youth exemption, health cap, contribution cap, PPK", () => {
  const youth = calculatePayroll({
    year: 2026, contractKind: "employment", grossMinor: 480_600,
    pit2ReductionMinor: 30_000, youthExemption: true,
  });
  assert.equal(youth.pitAdvanceMinor, 0);
  assert.equal(youth.employee.healthMinor, 37_324); // health still due
  assert.equal(youth.netMinor, 480_600 - 65_891 - 37_324);

  const capped = calculatePayroll({
    year: 2026, contractKind: "employment", grossMinor: 100_000,
    pit2ReductionMinor: 30_000,
  });
  assert.equal(capped.employee.healthCapped, true);
  assert.equal(capped.employee.healthMinor, 6_045); // 17% × 613 − 43,76

  const cap = calculatePayroll({
    year: 2026, contractKind: "employment", grossMinor: 3_000_000,
    pit2ReductionMinor: 30_000, ytdContributionBaseMinor: 28_000_000,
  });
  assert.equal(cap.cappedBaseMinor, 260_000); // 282 600 − 280 000
  assert.equal(cap.employee.pensionMinor, 25_376);

  const ppk = calculatePayroll({
    year: 2026, contractKind: "employment", grossMinor: 1_000_000,
    pit2ReductionMinor: 30_000, ppkEmployeeBps: 200, ppkEmployerBps: 150,
  });
  assert.equal(ppk.employee.ppkMinor, 20_000);
  assert.equal(ppk.employer.ppkMinor, 15_000);
  // Employer PPK is taxable revenue: base includes 150 zł.
  assert.equal(ppk.taxableBaseMinor, 852_900);
});

test("payroll: unknown year and B2B are explicit errors, never guesses", () => {
  assert.equal(payrollParams(2028), null);
  assert.throws(
    () => calculatePayroll({ year: 2028, contractKind: "employment", grossMinor: 100_000 }),
    /Brak zweryfikowanych parametrów/,
  );
  // 2027 ma zweryfikowane parametry (Dz.U. 2026 poz. 1213, M.P. 2026 poz. 1098).
  const p2027 = calculatePayroll({ year: 2027, contractKind: "employment", grossMinor: 495_000, pit2ReductionMinor: 30_000 });
  assert.equal(p2027.netMinor, 370_393);
  assert.throws(
    () => calculatePayroll({ year: 2026, contractKind: "b2b", grossMinor: 100_000 }),
    /poza listą płac/,
  );
  assert.ok(payrollParams(2025));
  assert.equal(payrollParams(2026)?.minimumWageMinor, 480_600);
  assert.equal(payrollParams(2026)?.contributionCapMinor, 28_260_000);
});

test("payroll: PESEL/IBAN validation and masks", () => {
  assert.equal(isValidPesel("44051401359"), true);
  assert.equal(peselBirthDate("44051401359"), "1944-05-14");
  assert.equal(isValidPesel("44051401358"), false);
  assert.equal(maskPesel("44051401359"), "44*******59");
  assert.equal(isValidPolishIban("PL61109010140000071219812874"), true);
  assert.equal(isValidPolishIban("61109010140000071219812874"), true);
  assert.equal(isValidPolishIban("PL61109010140000071219812875"), false);
  assert.equal(maskIban("PL61109010140000071219812874"),
    "PL61 **** **** **** **** **** 2874");
});

test("payroll: posting lines balance to the grosz", () => {
  const r = calculatePayroll({
    year: 2026, contractKind: "employment", grossMinor: 480_600,
    pit2ReductionMinor: 30_000, ppkEmployeeBps: 200, ppkEmployerBps: 150,
    deductionsMinor: 5_000,
  });
  const lines = payrollPostingLines({
    grossMinor: r.grossMinor,
    employerContributionsMinor: r.employer.totalMinor - r.employer.ppkMinor,
    employerPpkMinor: r.employer.ppkMinor,
    netMinor: r.netMinor,
    zusTotalMinor: r.zusTotalMinor,
    pitAdvanceMinor: r.pitAdvanceMinor,
    ppkTotalMinor: r.employee.ppkMinor + r.employer.ppkMinor,
    deductionsMinor: r.deductionsMinor,
  });
  const debit = lines.reduce((s, l) => s + l.debitMinor, 0);
  const credit = lines.reduce((s, l) => s + l.creditMinor, 0);
  assert.equal(debit, credit);
  assert.deepEqual(lines.map((l) => l.accountCode),
    ["404", "405", "230", "224", "223", "240"]);
});

test("payroll: permissions are hr/payroll only, never viewer/agent", () => {
  assert.equal(can("owner", "hr:manage"), true);
  assert.equal(can("admin", "payroll:run"), true);
  assert.equal(can("accountant", "payroll:run"), true);
  assert.equal(can("accountant", "hr:manage"), false);
  assert.equal(can("viewer", "hr:read"), false);
  assert.equal(can("agent", "hr:read"), false);
  assert.equal(can("agent", "payroll:run"), false);
});

test("payroll: calendar generates payer obligations only for payers", () => {
  const base = defaultTaxSettings("company", "full-accounting");
  const without = generateObligations({
    organizationKind: "company", settings: base, asOf: "2026-12-13",
  });
  assert.equal(without.some((o) => o.kind === "pit-payer-advance"), false);
  const withPayer = generateObligations({
    organizationKind: "company",
    settings: { ...base, zusEmployer: true },
    asOf: "2026-12-13",
  });
  const kinds = new Set(withPayer.map((o) => o.kind));
  assert.ok(kinds.has("zus"));
  assert.ok(kinds.has("pit-payer-advance"));
  assert.ok(kinds.has("pit-4r"));
  assert.ok(kinds.has("pit-11"));
  const pit4r = withPayer.find((o) => o.kind === "pit-4r" && o.period === "2026");
  assert.equal(pit4r?.statutoryDueDate, "2027-01-31");
});

test("payroll: agent HR/PAYROLL findings and forecast outflows", () => {
  assert.equal(AGENTS.length, 21);
  assert.ok(AGENTS.some((a) => a.id === "payroll"));
  const twin = { asOf: "2026-12-13" } as never;
  const findings = payrollFindings(twin, {
    transactions: [], problematicInvoices: [], pendingDocumentsOld: [],
    rejectedDocuments: [],
    payroll: {
      employeeCount: 2, activeContracts: 2,
      contractsEndingSoon: [{ employeeName: "Jan Testowy", kind: "employment", endDate: "2026-12-31" }],
      missingIbanCount: 1, latestRunPeriod: "2026-10", latestRunStatus: "approved",
      unpaidApproved: [{
        period: "2026-11", paymentDate: "2026-12-10",
        netTotalMinor: 360_585, zusTotalMinor: 201_643, pitTotalMinor: 16_800,
      }],
      deadlines: [{ kind: "zus", dueDate: "2026-12-15", amountMinor: 201_643 }],
    },
  });
  const types = findings.map((f) => f.type);
  assert.ok(types.includes("contract-ending"));
  assert.ok(types.includes("missing-iban"));
  assert.ok(types.includes("payroll-unpaid"));
  assert.ok(types.includes("payroll-deadline"));
  assert.ok(types.includes("payroll-run-missing"));
  assert.equal(findings.find((f) => f.type === "payroll-unpaid")?.severity, "critical");

  const forecast = forecastCashflow({
    asOf: "2026-12-13", days: 30, startingMinor: 1_000_000,
    receivables: [], recurringCharges: [], vatDue: null,
    scheduledOutflows: [
      { date: "2026-12-10", label: "Wynagrodzenia netto 2026-11", amountMinor: 360_585 },
      { date: "2026-12-15", label: "Składki ZUS 2026-11", amountMinor: 201_643 },
    ],
  });
  const base = forecast.scenarios[0];
  assert.equal(base.endingMinor, 1_000_000 - 360_585 - 201_643);
  assert.ok(base.events.some((e) => e.kind === "payroll"));
});
