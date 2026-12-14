import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AGENTS,
  filterNewFindings,
  runAgentRules,
  type AgentExtras,
} from "../src/domain/agents.ts";
import {
  detectRecurringCharges,
  forecastCashflow,
  historicalDelayDays,
} from "../src/domain/forecast.ts";
import {
  buildTwin,
  healthScore,
  openReceivables,
  type TwinInput,
  type TwinTransactionInput,
} from "../src/domain/twin.ts";

const AS_OF = "2026-12-12";

function tx(
  partial: Partial<TwinTransactionInput> & { bookingDate: string; amountMinor: number },
): TwinTransactionInput {
  return {
    id: `tx-${partial.bookingDate}-${partial.amountMinor}`,
    category: "other",
    counterpartyName: null,
    title: "",
    matchStatus: "unmatched",
    ...partial,
  };
}

function twinInput(partial: Partial<TwinInput> = {}): TwinInput {
  return {
    organizationId: "org-1",
    asOf: AS_OF,
    accounts: [
      {
        id: "acc-1", name: "Konto firmowe", currency: "PLN",
        balanceMinor: 500_000, balanceUpdatedAt: "2026-12-12T08:00:00Z",
      },
    ],
    transactions: [
      tx({ bookingDate: "2026-12-01", amountMinor: 300_000, counterpartyName: "Klient A" }),
      tx({ bookingDate: "2026-11-15", amountMinor: 200_000, counterpartyName: "Klient B" }),
      tx({ bookingDate: "2026-10-10", amountMinor: 100_000, counterpartyName: "Klient A" }),
      tx({ bookingDate: "2026-12-05", amountMinor: -150_000, category: "zus", counterpartyName: "ZUS" }),
      tx({ bookingDate: "2026-11-05", amountMinor: -150_000, category: "zus", counterpartyName: "ZUS" }),
      tx({ bookingDate: "2026-10-05", amountMinor: -148_000, category: "zus", counterpartyName: "ZUS" }),
    ],
    invoices: [
      {
        id: "inv-1", number: "FV/2026/1", buyerName: "Klient A", buyerNip: "1234567883",
        issueDate: "2026-11-01", paymentDueDate: "2026-11-15",
        grossMinor: 123_000, vatMinor: 23_000, status: "accepted", paidMinor: 0,
      },
      {
        id: "inv-2", number: "FV/2026/2", buyerName: "Klient B", buyerNip: null,
        issueDate: "2026-12-01", paymentDueDate: "2026-12-20",
        grossMinor: 61_500, vatMinor: 11_500, status: "sent", paidMinor: 61_500,
      },
      {
        id: "inv-3", number: "FV/2026/3", buyerName: "Klient C", buyerNip: null,
        issueDate: "2026-12-05", paymentDueDate: null,
        grossMinor: 24_600, vatMinor: 4_600, status: "draft", paidMinor: 0,
      },
    ],
    documents: [
      { id: "doc-1", status: "received", source: "upload", receivedAt: "2026-12-10T10:00:00Z" },
      { id: "doc-2", status: "processed", source: "ksef", receivedAt: "2026-12-01T10:00:00Z" },
    ],
    integrations: {
      ksefConnected: true,
      ksefLastSyncAt: "2026-12-11T10:00:00Z",
      bankingActiveConnections: 1,
      bankingLastSyncAt: "2026-12-12T08:00:00Z",
    },
    ...partial,
  };
}

test("twin aggregates cash, flows, receivables aging and VAT with provenance", () => {
  const twin = buildTwin(twinInput());
  assert.equal(twin.hasData, true);
  assert.equal(twin.cash.totalMinor, 500_000);
  assert.equal(twin.cash.provenance.source, "bank");
  assert.equal(twin.flows.inflow30Minor, 500_000); // 2026-12-01 + 2026-11-15
  assert.equal(twin.flows.outflow30Minor, 150_000);
  assert.equal(twin.flows.inflow90Minor, 600_000);
  // Only inv-1 is open (inv-2 paid, inv-3 draft); 27 days overdue.
  assert.equal(twin.receivables.openMinor, 123_000);
  assert.equal(twin.receivables.overdueMinor, 123_000);
  assert.equal(twin.receivables.aging.days1To30Minor, 123_000);
  assert.equal(twin.receivables.items[0].daysOverdue, 27);
  // VAT current period: inv-2 (sent, Dec) 11_500; draft excluded.
  assert.equal(twin.tax.vatOutputCurrentPeriodMinor, 11_500);
  assert.equal(twin.tax.period, "2026-12");
  assert.equal(twin.tax.vatDueDate, "2027-01-25");
  assert.equal(twin.tax.provenance.source, "calculated");
  assert.equal(twin.documents.pendingCount, 1);
  assert.ok(twin.health.score !== null && twin.health.score >= 0 && twin.health.score <= 100);
  assert.equal(twin.health.components.length, 4);
});

test("twin with no data is honestly empty, health score null", () => {
  const twin = buildTwin(
    twinInput({ accounts: [], transactions: [], invoices: [], documents: [] }),
  );
  assert.equal(twin.hasData, false);
  assert.equal(twin.cash.totalMinor, null);
  assert.equal(twin.health.score, null);
});

test("openReceivables skips drafts and paid invoices, defaults due date +14d", () => {
  const items = openReceivables(
    [
      {
        id: "a", number: "FV/1", buyerName: "X", buyerNip: null,
        issueDate: "2026-12-01", paymentDueDate: null,
        grossMinor: 10_000, vatMinor: 0, status: "accepted", paidMinor: 4_000,
      },
    ],
    AS_OF,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].openMinor, 6_000);
  assert.equal(items[0].dueDate, "2026-12-15");
  assert.equal(items[0].daysOverdue, 0);
});

test("health score formula: components, weights, renormalization", () => {
  const healthy = healthScore({
    cashMinor: 900_000, outflow90Minor: 300_000,
    openReceivablesMinor: 100_000, overdueReceivablesMinor: 0,
    inflowMonthsOfLast3: 3, vatDueMinor: 50_000,
  });
  assert.equal(healthy.score, 100);

  const weak = healthScore({
    cashMinor: 10_000, outflow90Minor: 300_000,
    openReceivablesMinor: 100_000, overdueReceivablesMinor: 100_000,
    inflowMonthsOfLast3: 1, vatDueMinor: 50_000,
  });
  assert.ok(weak.score !== null && weak.score < 30);

  const noCash = healthScore({
    cashMinor: null, outflow90Minor: 0,
    openReceivablesMinor: 0, overdueReceivablesMinor: 0,
    inflowMonthsOfLast3: null, vatDueMinor: 0,
  });
  // Only overdue + tax components scored (both 100) → renormalized to 100.
  assert.equal(noCash.score, 100);
  assert.equal(noCash.components.find((c) => c.id === "liquidity")?.score, null);
});

test("detectRecurringCharges finds monthly ZUS, ignores one-offs", () => {
  const charges = detectRecurringCharges(twinInput().transactions);
  assert.equal(charges.length, 1);
  assert.equal(charges[0].counterparty, "ZUS");
  assert.equal(charges[0].amountMinor, 150_000);
  assert.equal(charges[0].occurrences, 3);
  assert.equal(charges[0].nextDate, "2027-01-05");

  const oneOff = detectRecurringCharges([
    tx({ bookingDate: "2026-12-01", amountMinor: -50_000, counterpartyName: "Sklep" }),
    tx({ bookingDate: "2026-12-20", amountMinor: -50_000, counterpartyName: "Sklep" }),
  ]);
  assert.equal(oneOff.length, 0); // same month only
});

test("forecast scenarios: assumptions move balances in the right direction", () => {
  const forecast = forecastCashflow({
    asOf: AS_OF,
    days: 90,
    startingMinor: 200_000,
    receivables: [
      {
        invoiceId: "inv-1", number: "FV/2026/1", buyerName: "Klient A",
        dueDate: "2026-12-20", openMinor: 300_000, historicalDelayDays: 5,
      },
    ],
    recurringCharges: [
      {
        counterparty: "ZUS", category: "zus", amountMinor: 150_000,
        occurrences: 3, lastDate: "2026-12-05", nextDate: "2027-01-05",
      },
    ],
    vatDue: { amountMinor: 50_000, dueDate: "2027-01-25" },
  });
  const byId = Object.fromEntries(
    forecast.scenarios.map((s) => [s.assumptions.id, s]),
  );
  // Base: 200k + 300k − 3×150k (Jan/Feb/Mar 5th within 90d) − 50k VAT = 0.
  assert.equal(byId.base.endingMinor, 0);
  assert.ok(byId.optimistic.endingMinor >= byId.base.endingMinor);
  assert.ok(byId.pessimistic.endingMinor < byId.base.endingMinor);
  assert.ok(byId.crisis.endingMinor < byId.pessimistic.endingMinor);
  assert.ok(forecast.uncertaintyRangeMinor > 0);
  assert.equal(byId.base.dailyBalanceMinor.length, 91);
  assert.ok(byId.crisis.firstNegativeDate !== null);
});

test("forecast without starting balance is explicit about it", () => {
  const forecast = forecastCashflow({
    asOf: AS_OF, days: 30, startingMinor: null,
    receivables: [], recurringCharges: [], vatDue: null,
  });
  assert.equal(forecast.startingKnown, false);
  assert.match(forecast.note, /Brak salda startowego/);
});

test("historicalDelayDays averages delay beyond due date", () => {
  assert.equal(historicalDelayDays([]), 0);
  assert.equal(
    historicalDelayDays([
      { dueDate: "2026-11-15", paidDate: "2026-11-25" },
      { dueDate: "2026-11-15", paidDate: "2026-11-10" },
    ]),
    5,
  );
});

function extras(partial: Partial<AgentExtras> = {}): AgentExtras {
  return {
    transactions: twinInput().transactions,
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
    ...partial,
  };
}

test("agents produce findings from twin and forecast", () => {
  const input = twinInput();
  const twin = buildTwin(input);
  const forecast = forecastCashflow({
    asOf: AS_OF, days: 90, startingMinor: twin.cash.totalMinor,
    receivables: [], recurringCharges: detectRecurringCharges(input.transactions),
    vatDue: null,
  });

  const future = runAgentRules("future", twin, forecast, extras());
  assert.ok(future.some((f) => f.type === "overdue-receivables"));

  const cfo = runAgentRules("cfo", twin, forecast, extras());
  // Single open receivable = 100% concentration.
  assert.ok(cfo.some((f) => f.type === "counterparty-concentration"));

  const guardian = runAgentRules(
    "guardian",
    twin,
    forecast,
    extras({
      problematicInvoices: [
        { id: "inv-9", number: "FV/2026/9", status: "needs_reconciliation" },
      ],
    }),
  );
  const problem = guardian.find((f) => f.type === "invoice-problem");
  assert.equal(problem?.severity, "critical");
  assert.equal(problem?.evidence[0].id, "inv-9");

  // Healthy integrations: no stale-sync findings.
  assert.ok(!guardian.some((f) => f.type.includes("stale")));
  assert.equal(AGENTS.length, 15); // + NGO, CEO, STRATEGIST, RED TEAM, SCOUT, LEGAL, OPERATOR, LEARNING
});

test("guardian flags missing integrations and unmatched large transactions", () => {
  const input = twinInput({
    integrations: {
      ksefConnected: false, ksefLastSyncAt: null,
      bankingActiveConnections: 0, bankingLastSyncAt: null,
    },
  });
  const twin = buildTwin(input);
  const forecast = forecastCashflow({
    asOf: AS_OF, days: 90, startingMinor: null,
    receivables: [], recurringCharges: [], vatDue: null,
  });
  const guardian = runAgentRules("guardian", twin, forecast, extras());
  assert.ok(guardian.some((f) => f.type === "ksef-not-connected"));
  assert.ok(guardian.some((f) => f.type === "banking-not-connected"));
  assert.ok(guardian.some((f) => f.type === "unmatched-transactions"));
});

test("filterNewFindings deduplicates open findings by dedupeKey", () => {
  const input = twinInput();
  const twin = buildTwin(input);
  const forecast = forecastCashflow({
    asOf: AS_OF, days: 90, startingMinor: twin.cash.totalMinor,
    receivables: [], recurringCharges: [], vatDue: null,
  });
  const drafts = runAgentRules("future", twin, forecast, extras());
  assert.ok(drafts.length > 0);
  const fresh = filterNewFindings(
    drafts,
    new Set(drafts.map((d) => d.dedupeKey)),
  );
  assert.equal(fresh.length, 0);
  assert.equal(filterNewFindings(drafts, new Set()).length, drafts.length);
});
