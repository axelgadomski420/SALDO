import assert from "node:assert/strict";
import { test } from "node:test";

import { cfoFindings, type AgentExtras } from "../src/domain/agents.ts";
import { can } from "../src/domain/organizations.ts";
import {
  buildFinancialReport,
  classifyCostAccount,
  makePeriod,
  monthlyReportPeriod,
  previousPeriod,
  renderReportCsv,
  renderReportHtml,
  validateReportPeriod,
  type ReportInput,
} from "../src/domain/reports.ts";
import { buildTwin, type TwinInput } from "../src/domain/twin.ts";

const accounts = [
  { code: "130", name: "Rachunek bankowy", kind: "asset" },
  { code: "200", name: "Rozrachunki z odbiorcami", kind: "settlement" },
  { code: "201", name: "Rozrachunki z dostawcami", kind: "settlement" },
  { code: "221", name: "VAT należny", kind: "settlement" },
  { code: "222", name: "VAT naliczony", kind: "settlement" },
  { code: "224", name: "ZUS", kind: "settlement" },
  { code: "401", name: "Zużycie materiałów", kind: "expense" },
  { code: "403", name: "Usługi obce", kind: "expense" },
  { code: "404", name: "Podatki i opłaty", kind: "expense" },
  { code: "700", name: "Przychody ze sprzedaży", kind: "revenue" },
];

function baseInput(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    organizationKind: "company",
    taxRegime: "full-accounting",
    period: makePeriod("2026-12-01", "2026-12-31"),
    generatedAt: "2027-01-05T08:00:00.000Z",
    accounts,
    journalLines: [
      // December: sale 10 000 zł net, costs 4 000 + 2 000.
      { date: "2026-12-10", accountCode: "200", debitMinor: 1_230_000, creditMinor: 0 },
      { date: "2026-12-10", accountCode: "700", debitMinor: 0, creditMinor: 1_000_000 },
      { date: "2026-12-10", accountCode: "221", debitMinor: 0, creditMinor: 230_000 },
      { date: "2026-12-12", accountCode: "401", debitMinor: 400_000, creditMinor: 0 },
      { date: "2026-12-12", accountCode: "201", debitMinor: 0, creditMinor: 400_000 },
      { date: "2026-12-15", accountCode: "403", debitMinor: 200_000, creditMinor: 0 },
      { date: "2026-12-15", accountCode: "130", debitMinor: 0, creditMinor: 200_000 },
      { date: "2026-12-20", accountCode: "130", debitMinor: 1_230_000, creditMinor: 0 },
      { date: "2026-12-20", accountCode: "200", debitMinor: 0, creditMinor: 1_230_000 },
      // November (previous period): revenue 8 000, costs 6 000 → margin 25%.
      { date: "2026-11-10", accountCode: "700", debitMinor: 0, creditMinor: 800_000 },
      { date: "2026-11-11", accountCode: "403", debitMinor: 600_000, creditMinor: 0 },
    ],
    salesInvoices: [
      {
        number: "FV/2026/12",
        date: "2026-12-10",
        dueDate: "2026-12-24",
        buyerName: "Klient <script>alert(1)</script>",
        buyerNip: "5261040828",
        netMinor: 1_000_000,
        vatMinor: 230_000,
        grossMinor: 1_230_000,
        status: "sent",
        paidMinor: 1_230_000,
      },
      {
        number: "FV/2026/13",
        date: "2026-12-28",
        dueDate: "2027-01-11",
        buyerName: "Drugi Klient",
        buyerNip: null,
        netMinor: 100_000,
        vatMinor: 23_000,
        grossMinor: 123_000,
        status: "sent",
        paidMinor: 0,
      },
    ],
    purchaseInvoices: [
      {
        number: "Z/1",
        date: "2026-12-12",
        dueDate: null,
        sellerName: "Dostawca A",
        sellerNip: "5261040828",
        netMinor: 400_000,
        vatMinor: 0,
        grossMinor: 400_000,
        paidMinor: 0,
        evidenceId: "EV-2026-AAAA-BBBB-CCCC-DDDD",
      },
      {
        number: "Z/2",
        date: "2026-12-15",
        dueDate: null,
        sellerName: "Dostawca B",
        sellerNip: null,
        netMinor: 100_000,
        vatMinor: 0,
        grossMinor: 100_000,
        paidMinor: 100_000,
        evidenceId: null,
      },
    ],
    bankAccounts: [{ currency: "PLN", balanceMinor: 1_030_000 }],
    transactions: [
      { date: "2026-12-20", amountMinor: 1_230_000, category: "other", counterpartyName: "Klient" },
      { date: "2026-12-15", amountMinor: -200_000, category: "other", counterpartyName: "Usługi" },
      { date: "2026-12-16", amountMinor: -50_000, category: "zus", counterpartyName: "ZUS" },
    ],
    tax: {
      vatPayableMinor: 230_000,
      vatExcessMinor: 0,
      complete: true,
      warnings: [],
      obligationsEstimatedMinor: 50_000,
    },
    pendingProposals: 0,
    unpostedDocuments: 0,
    grantRestrictedMinor: 0,
    ...overrides,
  };
}

test("P&L from ledger: revenue, costs per account, result, margin", () => {
  const report = buildFinancialReport(baseInput());
  const pl = report.profitAndLoss;
  assert.equal(pl.source, "ledger");
  assert.equal(pl.totalRevenueMinor, 1_000_000);
  assert.equal(pl.totalCostsMinor, 600_000);
  assert.equal(pl.operatingResultMinor, 400_000);
  assert.equal(pl.marginPercent, 40);
  assert.deepEqual(
    pl.costLines.map((l) => [l.key, l.amountMinor]),
    [
      ["401", 400_000],
      ["403", 200_000],
    ],
  );
  assert.equal(report.completeness.complete, true);
});

test("period comparison vs previous period of the same length", () => {
  const report = buildFinancialReport(baseInput());
  assert.equal(report.comparison.previousPeriod.from, "2026-10-31");
  assert.equal(report.comparison.previousPeriod.to, "2026-11-30");
  assert.equal(report.comparison.previous.totalRevenueMinor, 800_000);
  assert.equal(report.comparison.previous.marginPercent, 25);
  assert.equal(report.comparison.revenueDeltaMinor, 200_000);
  assert.equal(report.comparison.revenueDeltaPercent, 25);
  assert.equal(report.comparison.marginDeltaPp, 15);
});

test("previousPeriod and monthlyReportPeriod arithmetic", () => {
  assert.deepEqual(previousPeriod(makePeriod("2027-01-01", "2027-01-31")), {
    from: "2026-12-01",
    to: "2026-12-31",
    label: "2026-12",
    days: 31,
  });
  assert.equal(monthlyReportPeriod("2027-01-01").label, "2026-12");
  assert.equal(monthlyReportPeriod("2027-03-15").from, "2027-02-01");
  assert.equal(monthlyReportPeriod("2027-03-15").to, "2027-02-28");
});

test("validateReportPeriod rejects bad ranges honestly", () => {
  assert.equal(validateReportPeriod("2026-12-31", "2026-12-01", "2027-01-05").ok, false);
  assert.equal(validateReportPeriod("2025-01-01", "2026-12-31", "2027-01-05").ok, false);
  assert.equal(validateReportPeriod("2027-02-01", "2027-02-28", "2027-01-05").ok, false);
  assert.equal(validateReportPeriod("nie-data", "2026-12-31", "2027-01-05").ok, false);
  assert.equal(validateReportPeriod("2026-12-01", "2026-12-31", "2027-01-05").ok, true);
});

test("document fallback is explicit when nothing is posted", () => {
  const report = buildFinancialReport(baseInput({ journalLines: [] }));
  assert.equal(report.profitAndLoss.source, "documents");
  assert.match(report.profitAndLoss.sourceLabel, /fallback/);
  assert.equal(report.profitAndLoss.totalRevenueMinor, 1_100_000);
  assert.equal(report.profitAndLoss.totalCostsMinor, 500_000);
  assert.equal(report.completeness.complete, false);
  assert.ok(
    report.completeness.notes.some((n) => n.includes("fallback")),
  );
});

test("no data at all: result is null, not zero", () => {
  const report = buildFinancialReport(
    baseInput({
      journalLines: [],
      salesInvoices: [],
      purchaseInvoices: [],
      bankAccounts: [],
      transactions: [],
    }),
  );
  assert.equal(report.profitAndLoss.source, "none");
  assert.equal(report.profitAndLoss.operatingResultMinor, null);
  assert.equal(report.cashFlow.netMinor, null);
  assert.equal(report.balanceSheet.totalAssetsMinor, null);
  assert.equal(report.balanceSheet.equityBalancingMinor, null);
  assert.equal(report.receivablesPayables.receivables.dsoDays, null);
});

test("balance sheet balances with labelled equity line", () => {
  const report = buildFinancialReport(baseInput());
  const bs = report.balanceSheet;
  // Cash 1 030 000 + receivables 123 000 + VAT excess 0 + other 0.
  assert.equal(bs.totalAssetsMinor, 1_153_000);
  // Payables 400 000 + VAT 230 000 + public-law 50 000.
  assert.equal(bs.totalLiabilitiesMinor, 680_000);
  assert.equal(bs.equityBalancingMinor, 473_000);
  assert.equal(bs.totalLiabilitiesAndEquityMinor, bs.totalAssetsMinor);
  assert.equal(bs.balanced, true);
});

test("Grant Firewall splits restricted and free cash for NGO", () => {
  const report = buildFinancialReport(
    baseInput({ organizationKind: "ngo", grantRestrictedMinor: 500_000 }),
  );
  assert.equal(report.balanceSheet.cash.totalMinor, 1_030_000);
  assert.equal(report.balanceSheet.cash.restrictedMinor, 500_000);
  assert.equal(report.balanceSheet.cash.freeMinor, 530_000);
  assert.match(report.balanceSheet.assets[0]?.label ?? "", /zastrzeżona/);
});

test("cash flow from transactions with categories, opening unknown", () => {
  const report = buildFinancialReport(baseInput());
  assert.equal(report.cashFlow.inflowMinor, 1_230_000);
  assert.equal(report.cashFlow.outflowMinor, 250_000);
  assert.equal(report.cashFlow.netMinor, 980_000);
  assert.equal(report.cashFlow.openingMinor, null);
  assert.equal(report.cashFlow.closingMinor, 1_030_000);
  assert.equal(report.cashFlow.byCategory.length, 2);
});

test("cost structure: classification, concentration, break-even", () => {
  assert.equal(classifyCostAccount("403"), "fixed");
  assert.equal(classifyCostAccount("401"), "variable");
  assert.equal(classifyCostAccount("409"), "unclassified");
  const report = buildFinancialReport(baseInput());
  const cs = report.costStructure;
  assert.equal(cs.fixedMinor, 200_000);
  assert.equal(cs.variableMinor, 400_000);
  assert.equal(cs.concentrationTop1Percent, 80);
  assert.equal(cs.topCounterparties[0]?.name, "Dostawca A");
  // Contribution ratio (1 000 000 − 400 000)/1 000 000 = 0.6 → 200 000/0.6.
  assert.equal(cs.breakEven.revenueMinor, 333_333);
  assert.ok(cs.breakEven.assumptions.length >= 2);
});

test("DSO/DPO and aging from open items", () => {
  const report = buildFinancialReport(baseInput());
  const rp = report.receivablesPayables;
  assert.equal(rp.receivables.totalOpenMinor, 123_000);
  assert.equal(rp.receivables.overdueMinor, 0);
  // DSO = 123 000 / 1 000 000 * 31 ≈ 4 days.
  assert.equal(rp.receivables.dsoDays, 4);
  assert.equal(rp.payables.totalOpenMinor, 400_000);
  // DPO = 400 000 / 500 000 * 31 ≈ 25 days.
  assert.equal(rp.payables.dpoDays, 25);
});

test("completeness notes pending proposals and unposted documents", () => {
  const report = buildFinancialReport(
    baseInput({ pendingProposals: 3, unpostedDocuments: 2 }),
  );
  assert.equal(report.completeness.complete, false);
  assert.ok(report.completeness.notes.some((n) => n.includes("3 propozycji")));
  assert.ok(report.completeness.notes.some((n) => n.includes("2 potwierdzonych")));
});

test("monthly series covers 12 months ending at period end", () => {
  const report = buildFinancialReport(baseInput());
  assert.equal(report.monthlySeries.length, 12);
  assert.equal(report.monthlySeries[11]?.month, "2026-12");
  assert.equal(report.monthlySeries[11]?.revenueMinor, 1_000_000);
  assert.equal(report.monthlySeries[10]?.month, "2026-11");
  assert.equal(report.monthlySeries[10]?.resultMinor, 200_000);
});

test("CSV export: Polish Excel, disclaimer, no fake zeros", () => {
  const report = buildFinancialReport(baseInput());
  const csv = renderReportCsv(report, "Firma; Testowa");
  assert.ok(csv.includes("RACHUNEK WYNIKÓW"));
  assert.ok(csv.includes("10000,00"));
  assert.ok(csv.includes("nie jest sprawozdaniem finansowym"));
  assert.ok(csv.includes('"Firma; Testowa"'));
  const empty = renderReportCsv(
    buildFinancialReport(
      baseInput({ journalLines: [], salesInvoices: [], purchaseInvoices: [] }),
    ),
    "Pusta",
  );
  assert.ok(empty.includes("brak danych"));
});

test("HTML export escapes organization name and content", () => {
  const report = buildFinancialReport(baseInput());
  const html = renderReportHtml(report, 'Firma <script>alert("x")</script>');
  assert.ok(!html.includes('<script>alert("x")</script>'));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("nie sprawozdanie finansowe"));
  assert.ok(html.includes("wydrukuj tę stronę do PDF"));
});

test("JDG report carries KPiR variant", () => {
  const report = buildFinancialReport(
    baseInput({ organizationKind: "jdg", taxRegime: "kpir" }),
  );
  assert.equal(report.profitAndLoss.kpir?.incomeMinor, 400_000);
  assert.match(report.profitAndLoss.kpir?.sourceLabel ?? "", /KPiR/);
});

test("reports permissions: viewer/agent read-only, accountant manages", () => {
  assert.equal(can("viewer", "reports:read"), true);
  assert.equal(can("viewer", "reports:manage"), false);
  assert.equal(can("agent", "reports:read"), true);
  assert.equal(can("agent", "reports:manage"), false);
  assert.equal(can("accountant", "reports:manage"), true);
  assert.equal(can("owner", "reports:manage"), true);
});

function emptyTwin() {
  const input: TwinInput = {
    asOf: "2027-01-05",
    accounts: [],
    transactions: [],
    invoices: [],
    documents: [],
    integrations: [],
    tax: {
      vatOutputCurrentPeriodMinor: 0,
      vatInputCurrentPeriodMinor: 0,
      vatPayableMinor: null,
      vatExcessMinor: 0,
      period: "2026-12",
      vatDueDate: "2027-01-25",
      complete: true,
      warnings: [],
    },
  };
  return buildTwin(input);
}

test("CFO findings: margin drop, cost concentration, profit-cash divergence", () => {
  const extras: AgentExtras = {
    transactions: [],
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
    reports: {
      periodLabel: "2026-12",
      marginPercent: 10,
      previousMarginPercent: 20,
      concentrationTop1Percent: 80,
      concentrationTop3Percent: 95,
      topCounterpartyName: "Dostawca A",
      operatingResultMinor: 400_000,
      cashFlowNetMinor: -100_000,
    },
  };
  const types = cfoFindings(emptyTwin(), extras).map((f) => f.type);
  assert.ok(types.includes("margin-drop"));
  assert.ok(types.includes("cost-concentration"));
  assert.ok(types.includes("profit-cash-divergence"));
});

test("CFO report findings stay silent without report context or signals", () => {
  const base: AgentExtras = {
    transactions: [],
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
  };
  assert.equal(cfoFindings(emptyTwin(), base).length, 0);
  const healthy: AgentExtras = {
    ...base,
    reports: {
      periodLabel: "2026-12",
      marginPercent: 30,
      previousMarginPercent: 28,
      concentrationTop1Percent: 30,
      concentrationTop3Percent: 60,
      topCounterpartyName: "Dostawca A",
      operatingResultMinor: 400_000,
      cashFlowNetMinor: 100_000,
    },
  };
  assert.equal(cfoFindings(emptyTwin(), healthy).length, 0);
});
