import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EMPTY_NOTES,
  buildStatement,
  classifySize,
  defaultPositionForAccount,
  renderStatementCsv,
  renderStatementHtml,
  renderStatementXml,
  yearClosingPlan,
  type AccountBalance,
} from "../src/domain/financialStatements.ts";

const bal = (
  code: string,
  kind: string,
  balanceMinor: number,
): AccountBalance => ({ code, name: `Konto ${code}`, kind, balanceMinor });

// Books: capital 100k, bank 130k, receivables 20k, payables 10k,
// revenue 80k, nature costs 35k, goods sold 5k -> result 40k.
const current: AccountBalance[] = [
  bal("800", "equity", -10_000_000),
  bal("130", "asset", 13_000_000),
  bal("200", "settlement", 2_000_000),
  bal("201", "settlement", -1_000_000),
  bal("010", "asset", 1_000_000),
  bal("070", "asset", -200_000),
];
const pnl: AccountBalance[] = [
  bal("700", "revenue", -8_000_000),
  bal("402", "expense", 2_000_000),
  bal("404", "expense", 1_500_000),
  bal("731", "expense", 500_000),
  bal("400", "expense", 200_000),
  bal("760", "revenue", -100_000),
  bal("751", "expense", 50_000),
];
// Assets: 13+2+0.8 = 15.8m; equity 10m + result; liab 1m.
// Result: 8.1m rev - 4.25m costs = 3.85m -> pasywa 14.85m != 15.8m.
// Adjust bank to balance: assets must equal 14.85m -> bank 12.05m.
current[1] = bal("130", "asset", 12_050_000);

test("mapping defaults and balance totals balance", () => {
  assert.equal(defaultPositionForAccount("130", "asset"), "B.III");
  assert.equal(defaultPositionForAccount("800", "equity"), "P.A.I");
  const statement = buildStatement({
    variant: "micro",
    pnlVariant: "comparative",
    current,
    prior: [],
    currentPnl: pnl,
    priorPnl: [],
    notes: { ...EMPTY_NOTES, incomeTaxMinor: 0 },
    closedPeriods: ["2025-12"],
    expectedPeriods: ["2025-12"],
  });
  assert.equal(statement.totalAssetsMinor, 14_850_000);
  assert.equal(statement.totalLiabilitiesMinor, 14_850_000);
  assert.equal(statement.netResultMinor, 3_850_000);
  assert.ok(statement.controls.find((c) => c.code === "balance")?.ok);
  assert.ok(statement.controls.find((c) => c.code === "result-equity")?.ok);
  assert.equal(statement.unmappedAccounts.length, 0);
});

test("P&L comparative and calculation agree on net result", () => {
  const comparative = buildStatement({
    variant: "small",
    pnlVariant: "comparative",
    current,
    prior: [],
    currentPnl: pnl,
    priorPnl: [],
    notes: { ...EMPTY_NOTES, incomeTaxMinor: 100_000 },
  });
  const calculation = buildStatement({
    variant: "small",
    pnlVariant: "calculation",
    current,
    prior: [],
    currentPnl: pnl,
    priorPnl: [],
    notes: { ...EMPTY_NOTES, incomeTaxMinor: 100_000 },
  });
  assert.equal(comparative.netResultMinor, 3_750_000);
  assert.equal(calculation.netResultMinor, comparative.netResultMinor);
  assert.ok(
    calculation.pnl.find((p) => p.code === "R.B")?.currentMinor === 500_000,
  );
});

test("controls detect mismatch from ignore override and open periods", () => {
  const statement = buildStatement({
    variant: "micro",
    pnlVariant: "comparative",
    current,
    prior: [],
    currentPnl: pnl,
    priorPnl: [],
    overrides: { "130": "ignore" },
    closedPeriods: [],
    expectedPeriods: ["2025-11", "2025-12"],
    proposedCount: 2,
  });
  const balance = statement.controls.find((c) => c.code === "balance");
  assert.equal(balance?.ok, false);
  assert.equal(balance?.severity, "blocker");
  assert.equal(
    statement.controls.find((c) => c.code === "periods-closed")?.ok,
    false,
  );
  assert.equal(statement.controls.find((c) => c.code === "proposals")?.ok, false);
  assert.equal(
    statement.controls.find((c) => c.code === "income-tax")?.ok,
    false,
  );
});

test("override remaps account to another position", () => {
  const statement = buildStatement({
    variant: "micro",
    pnlVariant: "comparative",
    current,
    prior: [],
    currentPnl: pnl,
    priorPnl: [],
    overrides: { "200": "B.III" },
  });
  assert.equal(
    statement.balance.find((p) => p.code === "B.II")?.currentMinor,
    0,
  );
  assert.equal(
    statement.mapping.find((m) => m.accountCode === "200")?.overridden,
    true,
  );
});

test("year closing transfers result to 860/820 and opening balance", () => {
  const plan = yearClosingPlan({ pnlBalances: pnl, balanceBalances: current });
  assert.equal(plan.resultMinor, 3_850_000);
  const debit = plan.closingLines.reduce((s, l) => s + l.debitMinor, 0);
  const credit = plan.closingLines.reduce((s, l) => s + l.creditMinor, 0);
  assert.equal(debit, credit);
  assert.ok(plan.closingLines.some((l) => l.accountCode === "820" && l.creditMinor === 3_850_000));
  assert.ok(plan.openingBalance.some((l) => l.accountCode === "130" && l.debitMinor === 12_050_000));
  assert.ok(!plan.openingBalance.some((l) => l.accountCode === "700"));
});

test("threshold classification micro/small/other/ngo with warning", () => {
  const micro = classifySize({
    kind: "company",
    current: { assetsMinor: 100_000_000, salesRevenueMinor: 200_000_000, averageEmploymentFte: 5 },
    prior: { assetsMinor: 90_000_000, salesRevenueMinor: 180_000_000, averageEmploymentFte: 4 },
  });
  assert.equal(micro.suggested, "micro");
  const small = classifySize({
    kind: "company",
    current: { assetsMinor: 1_000_000_000, salesRevenueMinor: 2_000_000_000, averageEmploymentFte: 30 },
    prior: null,
  });
  assert.equal(small.suggested, "small");
  const other = classifySize({
    kind: "company",
    current: { assetsMinor: 9_000_000_000, salesRevenueMinor: 9_000_000_000, averageEmploymentFte: 200 },
    prior: null,
  });
  assert.equal(other.suggested, "other");
  assert.match(other.warning, /art\. 3/);
  assert.equal(
    classifySize({
      kind: "ngo",
      current: { assetsMinor: 0, salesRevenueMinor: 0, averageEmploymentFte: null },
      prior: null,
    }).suggested,
    "ngo",
  );
});

test("XML/CSV/HTML exports carry structure codes and totals", () => {
  const statement = buildStatement({
    variant: "micro",
    pnlVariant: "comparative",
    current,
    prior: [],
    currentPnl: pnl,
    priorPnl: [],
    notes: { ...EMPTY_NOTES, incomeTaxMinor: 0, accountingPolicy: "Polityka <test>" },
  });
  const header = {
    legalName: "Firma & Syn sp. z o.o.",
    nip: "5261040828",
    krs: "0000123456",
    address: "ul. Testowa 1, Warszawa",
    periodFrom: "2025-01-01",
    periodTo: "2025-12-31",
    preparedDate: "2026-03-31",
    notes: { ...EMPTY_NOTES, incomeTaxMinor: 0, accountingPolicy: "Polityka <test>" },
  };
  const xml = renderStatementXml(statement, header);
  assert.match(xml, /<JednostkaMikro>/);
  assert.match(xml, /SFJMIZ \(2\)/);
  assert.match(xml, /<OkresOd>2025-01-01<\/OkresOd>/);
  assert.match(xml, /Firma &amp; Syn/);
  assert.match(xml, /<KwotaA>148500\.00<\/KwotaA>/);
  assert.match(xml, /NIE walidowany/);
  const csv = renderStatementCsv(statement);
  assert.match(csv, /AKTYWA/);
  const html = renderStatementHtml(statement, header, "draft");
  assert.match(html, /Sprawozdanie finansowe/);
  assert.match(html, /KRS/);
});
