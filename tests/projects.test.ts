import assert from "node:assert/strict";
import { test } from "node:test";

import { can } from "../src/domain/organizations.ts";
import {
  groupBillableEntries,
  invoiceLineNetMinor,
  projectBudgetUsage,
  projectProfitability,
  resolveRates,
  timeAmountMinor,
  timerMinutes,
  workRegisterDay,
  workingDays,
} from "../src/domain/projects.ts";
import { projectsFindings } from "../src/domain/agents.ts";

test("projects: czas fakturowalny liczony co do grosza (half-up, całkowite)", () => {
  // 60 min przy 100 zł/h = 100,00 zł
  assert.equal(timeAmountMinor(60, 10000), 10000);
  // 25 min przy 100 zł/h = 41,666... -> 41,67 zł
  assert.equal(timeAmountMinor(25, 10000), 4167);
  // 1 min przy 150 zł/h = 2,50 zł
  assert.equal(timeAmountMinor(1, 15000), 250);
  // 7 min przy 33,33 zł/h = 3,888... -> 3,89 zł
  assert.equal(timeAmountMinor(7, 3333), 389);
  assert.equal(timeAmountMinor(0, 10000), 0);
  assert.throws(() => timeAmountMinor(-1, 10000), RangeError);
  assert.throws(() => timeAmountMinor(10, -5), RangeError);
});

test("projects: pozycja faktury za czas zgodna z formułą computeLine faktur", () => {
  // 50 min przy 100 zł/h: ilość 833 milli * 10000 / 1000 = 8330 gr
  assert.equal(invoiceLineNetMinor(833, 10000), 8330);
  const drafts = groupBillableEntries([
    { id: "a", minutes: 25, hourlyRateMinor: 10000 },
    { id: "b", minutes: 25, hourlyRateMinor: 10000 },
    { id: "c", minutes: 60, hourlyRateMinor: 20000 },
  ]);
  assert.equal(drafts.length, 2);
  assert.deepEqual(drafts[0]?.entryIds, ["a", "b"]);
  assert.equal(drafts[0]?.minutes, 50);
  assert.equal(drafts[0]?.netMinor, 8330);
  assert.equal(drafts[1]?.netMinor, 20000);
  // Wpis bez stawki blokuje fakturowanie.
  assert.throws(() => groupBillableEntries([
    { id: "x", minutes: 30, hourlyRateMinor: null },
  ]), /bez stawki/);
});

test("projects: rozstrzyganie stawek — pracownik > projekt > domyślna", () => {
  const employee = resolveRates({
    employeeRate: { billableRateMinor: 18000, costRateMinor: 9000 },
    projectRate: { billableRateMinor: 15000, costRateMinor: 8000 },
    defaultBillableRateMinor: 12000, defaultCostRateMinor: 7000,
  });
  assert.equal(employee.source, "employee");
  assert.equal(employee.billableRateMinor, 18000);
  const project = resolveRates({
    employeeRate: null,
    projectRate: { billableRateMinor: 15000, costRateMinor: 8000 },
    defaultBillableRateMinor: 12000, defaultCostRateMinor: 7000,
  });
  assert.equal(project.source, "project");
  const fallback = resolveRates({
    employeeRate: null, projectRate: null,
    defaultBillableRateMinor: 12000, defaultCostRateMinor: null,
  });
  assert.equal(fallback.source, "default");
  assert.equal(fallback.costRateMinor, null);
  const none = resolveRates({
    employeeRate: null, projectRate: null,
    defaultBillableRateMinor: null, defaultCostRateMinor: null,
  });
  assert.equal(none.source, "none");
});

test("projects: budżet projektu — progi alertów i przekroczenie", () => {
  const usage = projectBudgetUsage({
    budgetMinutes: 6000, budgetCostMinor: 500000,
    usedMinutes: 5400, usedCostMinor: 400000,
  });
  assert.equal(usage.usedMinutesPercent, 90);
  assert.equal(usage.minutesAlert, "threshold");
  assert.equal(usage.alert, "threshold");
  const over = projectBudgetUsage({
    budgetMinutes: 6000, budgetCostMinor: 500000,
    usedMinutes: 6001, usedCostMinor: 400000,
  });
  assert.equal(over.alert, "over");
  const noBudget = projectBudgetUsage({
    budgetMinutes: null, budgetCostMinor: null,
    usedMinutes: 100, usedCostMinor: 100,
  });
  assert.equal(noBudget.alert, "none");
  assert.equal(noBudget.usedMinutesPercent, null);
});

test("projects: rentowność i marża co do grosza", () => {
  const result = projectProfitability({
    entries: [
      // 120 min fakturowalne po 150 zł/h, koszt 80 zł/h, zafakturowane
      { minutes: 120, billable: true, hourlyRateMinor: 15000, costRateMinor: 8000, invoiced: true },
      // 60 min fakturowalne po 150 zł/h, koszt 80 zł/h, czeka na fakturę
      { minutes: 60, billable: true, hourlyRateMinor: 15000, costRateMinor: 8000, invoiced: false },
      // 30 min niefakturowalne, koszt 80 zł/h
      { minutes: 30, billable: false, hourlyRateMinor: null, costRateMinor: 8000, invoiced: false },
    ],
    invoiceRevenueMinor: 30000,
    otherRevenueMinor: 5000,
    directCostMinor: 2500,
  });
  assert.equal(result.revenueMinor, 35000);
  assert.equal(result.unbilledMinor, 15000);
  // koszt czasu: (120+60+30) min * 8000/60 = 28000 gr
  assert.equal(result.timeCostMinor, 28000);
  assert.equal(result.totalCostMinor, 30500);
  assert.equal(result.marginMinor, 4500);
  assert.equal(result.marginPercent, 12.9);
  assert.equal(result.billableMinutes, 180);
  assert.equal(result.nonBillableMinutes, 30);
  assert.equal(result.billableSharePercent, 85.7);
  const empty = projectProfitability({
    entries: [], invoiceRevenueMinor: 0, otherRevenueMinor: 0, directCostMinor: 0,
  });
  assert.equal(empty.marginPercent, null);
  assert.equal(empty.billableSharePercent, null);
});

test("projects: timer i ewidencja KP (dni robocze, nadgodziny)", () => {
  assert.equal(
    timerMinutes("2026-12-14T09:00:00.000Z", "2026-12-14T10:30:00.000Z"), 90);
  assert.equal(
    timerMinutes("2026-12-14T09:00:00.000Z", "2026-12-14T09:00:30.000Z"), 1);
  assert.throws(() =>
    timerMinutes("2026-12-14T10:00:00.000Z", "2026-12-14T09:00:00.000Z"), RangeError);
  // 14.12.2026 = poniedziałek; 14–18.12 = 5 dni roboczych, weekend 0.
  assert.equal(workingDays("2026-12-14", "2026-12-18"), 5);
  assert.equal(workingDays("2026-12-19", "2026-12-20"), 0);
  assert.equal(workingDays("2026-12-14", "2026-12-20"), 5);
  const day = workRegisterDay("2026-12-14", 570, null);
  assert.equal(day.overtimeMinutes, 90);
  const absent = workRegisterDay("2026-12-15", 0, "vacation");
  assert.equal(absent.absenceKind, "vacation");
  assert.equal(absent.overtimeMinutes, 0);
});

test("projects: ustalenia CFO/STRATEGIST z kontekstu projektów", () => {
  const findings = projectsFindings({
    transactions: [], problematicInvoices: [], pendingDocumentsOld: [],
    rejectedDocuments: [],
    projects: {
      alerts: [{
        projectId: "p1", projectName: "Wdrożenie X", alert: "over",
        usedMinutesPercent: 120, usedCostPercent: 80,
      }],
      negativeMargin: [{
        projectId: "p2", projectName: "Audyt Y",
        marginMinor: -5000, marginPercent: -25,
      }],
      unbilled: [{ projectId: "p1", projectName: "Wdrożenie X", unbilledMinor: 15000 }],
      overdueTasks: [{ projectName: "Wdrożenie X", title: "Raport", dueDate: "2026-12-01" }],
    },
  });
  assert.equal(findings.length, 4);
  assert.equal(findings[0]?.agentId, "cfo");
  assert.equal(findings[0]?.severity, "critical");
  assert.equal(findings[2]?.agentId, "strategist");
  assert.deepEqual(projectsFindings({
    transactions: [], problematicInvoices: [], pendingDocumentsOld: [],
    rejectedDocuments: [],
  }), []);
});

test("projects: uprawnienia ról", () => {
  assert.equal(can("owner", "projects:manage"), true);
  assert.equal(can("admin", "projects:manage"), true);
  assert.equal(can("accountant", "projects:manage"), true);
  assert.equal(can("viewer", "projects:read"), true);
  assert.equal(can("viewer", "projects:manage"), false);
  assert.equal(can("agent", "projects:read"), true);
  assert.equal(can("agent", "projects:manage"), false);
});
