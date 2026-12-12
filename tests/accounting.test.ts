import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CORE_ACCOUNTS,
  agingBuckets,
  aggregateKpir,
  aggregateVatRegister,
  chartTemplate,
  impliedVatRate,
  isValidAccountCode,
  periodResult,
  toCsv,
  trialBalance,
  type VatRegisterRow,
} from "../src/domain/accounting.ts";
import { AGENTS, runAgentRules } from "../src/domain/agents.ts";
import { postingOutcomeExperience } from "../src/domain/experiences.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";
import {
  bankFeeProposal,
  bankMatchProposal,
  counterpartyKey,
  linesBalanced,
  publicLawProposal,
  purchaseInvoiceProposal,
  reversalLines,
  salesInvoiceProposal,
  suggestCostAccount,
} from "../src/domain/posting.ts";
import { buildTwin, type TwinInput } from "../src/domain/twin.ts";

test("chart templates: full books cover teams 0-8, JDG gets the simplified set", () => {
  const full = chartTemplate("company", "full-accounting");
  const teams = new Set(full.map((account) => account.code[0]));
  for (const team of ["0", "1", "2", "3", "4", "5", "6", "7", "8"]) {
    assert.ok(teams.has(team), `zespół ${team}`);
  }
  const jdg = chartTemplate("jdg", "kpir");
  assert.ok(jdg.length < full.length);
  const jdgCodes = new Set(jdg.map((account) => account.code));
  for (const core of Object.values(CORE_ACCOUNTS)) {
    assert.ok(jdgCodes.has(core), `konto rdzeniowe ${core} w planie JDG`);
  }
  // A JDG may voluntarily keep full books; NGO runs full accounting.
  assert.equal(chartTemplate("jdg", "full-accounting").length, full.length);
  assert.equal(chartTemplate("ngo", "full-accounting").length, full.length);
  assert.equal(isValidAccountCode("401"), true);
  assert.equal(isValidAccountCode("401-01"), true);
  assert.equal(isValidAccountCode("abc"), false);
  assert.equal(isValidAccountCode("4"), false);
});

test("sales invoice proposal: Wn receivables gross / Ma revenue net / Ma VAT", () => {
  const proposal = salesInvoiceProposal({
    invoiceId: "inv-1",
    number: "FV/2026/12/1",
    buyerName: "Klient A",
    buyerNip: "1234567883",
    issueDate: "2026-12-10",
    status: "accepted",
    xmlDocumentId: "doc-xml",
    xmlEvidenceId: "EV-2026-AAAA-BBBB-CCCC-DDDD",
    netMinor: 100_000,
    vatMinor: 23_000,
    grossMinor: 123_000,
  });
  assert.ok(linesBalanced(proposal.lines));
  assert.deepEqual(
    proposal.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [
      ["200", 123_000, 0],
      ["700", 0, 100_000],
      ["221", 0, 23_000],
    ],
  );
  assert.ok(proposal.confidence > 0.9);
  assert.equal(proposal.sourceKey, "sales-invoice:inv-1");
  assert.equal(proposal.evidence[0]?.evidenceId, "EV-2026-AAAA-BBBB-CCCC-DDDD");

  // A draft carries a visible KSeF warning and lower confidence.
  const draft = salesInvoiceProposal({
    invoiceId: "inv-2",
    number: "FV/2026/12/2",
    buyerName: "Klient B",
    buyerNip: null,
    issueDate: "2026-12-11",
    status: "draft",
    xmlDocumentId: null,
    xmlEvidenceId: null,
    netMinor: 10_000,
    vatMinor: 2_300,
    grossMinor: 12_300,
  });
  assert.ok(draft.confidence < proposal.confidence);
  assert.match(draft.justification, /KSeF/);
});

test("purchase invoice proposal: cost account from rule, dictionary, default", () => {
  const base = {
    documentId: "doc-1",
    evidenceId: "EV-2026-AAAA-BBBB-CCCC-DDDD",
    invoiceNumber: "Z/1",
    sellerName: "Orlen Paliwa Sp. z o.o.",
    sellerNip: "5261040828",
    date: "2026-12-05",
    netMinor: 50_000,
    vatMinor: 11_500,
    grossMinor: 61_500,
  };
  const dictionary = purchaseInvoiceProposal(base);
  assert.ok(linesBalanced(dictionary.lines));
  assert.equal(dictionary.costAccountCode, "401"); // paliwo → materiały
  assert.match(dictionary.justification, /słownik/);
  assert.equal(dictionary.counterpartyKey, "nip:5261040828");
  assert.deepEqual(
    dictionary.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [
      ["401", 50_000, 0],
      ["222", 11_500, 0],
      ["201", 0, 61_500],
    ],
  );

  const learned = purchaseInvoiceProposal({ ...base, learnedAccountCode: "402" });
  assert.equal(learned.costAccountCode, "402");
  assert.match(learned.justification, /zatwierdzonej wcześniej/);
  assert.ok(learned.confidence > dictionary.confidence);

  const unknown = suggestCostAccount({ sellerName: "Nieznany kontrahent XYZ" });
  assert.equal(unknown.accountCode, "402");
  assert.match(unknown.reason, /domyślne/);
});

test("bank match, public-law and bank-fee proposals balance", () => {
  const inflow = bankMatchProposal({
    matchId: "m-1",
    transactionId: "tx-1",
    bookingDate: "2026-12-12",
    amountMinor: 123_000,
    counterpartyName: "Klient A",
    title: "Zapłata FV/1",
    matchedKind: "sales-invoice",
    matchedLabel: "Faktura FV/1",
    matchedDocumentId: null,
    matchedEvidenceId: null,
    statementDocumentId: null,
    statementEvidenceId: null,
  });
  assert.ok(linesBalanced(inflow.lines));
  assert.deepEqual(
    inflow.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [
      ["130", 123_000, 0],
      ["200", 0, 123_000],
    ],
  );

  const outflow = bankMatchProposal({
    matchId: "m-2",
    transactionId: "tx-2",
    bookingDate: "2026-12-12",
    amountMinor: -61_500,
    counterpartyName: "Dostawca",
    title: "Zapłata Z/1",
    matchedKind: "purchase-document",
    matchedLabel: "Faktura zakupowa Z/1",
    matchedDocumentId: "doc-1",
    matchedEvidenceId: "EV-1",
    statementDocumentId: null,
    statementEvidenceId: null,
  });
  assert.deepEqual(
    outflow.lines.map((l) => [l.accountCode, l.debitMinor, l.creditMinor]),
    [
      ["201", 61_500, 0],
      ["130", 0, 61_500],
    ],
  );

  const zus = publicLawProposal({
    transactionId: "tx-3",
    bookingDate: "2026-12-10",
    amountMinor: -150_000,
    category: "zus",
    counterpartyName: "ZUS",
    title: "Składki ZUS",
    statementDocumentId: null,
    statementEvidenceId: null,
  });
  assert.ok(linesBalanced(zus.lines));
  assert.equal(zus.lines[0]?.accountCode, "224");

  const tax = publicLawProposal({
    transactionId: "tx-4",
    bookingDate: "2026-12-20",
    amountMinor: -80_000,
    category: "tax_office",
    counterpartyName: "Urząd Skarbowy",
    title: "VAT-7",
    statementDocumentId: null,
    statementEvidenceId: null,
  });
  assert.equal(tax.lines[0]?.accountCode, "223");

  const fee = bankFeeProposal({
    transactionId: "tx-5",
    bookingDate: "2026-12-31",
    amountMinor: -2_500,
    counterpartyName: "Bank",
    title: "Opłata za prowadzenie rachunku",
    statementDocumentId: null,
    statementEvidenceId: null,
  });
  assert.ok(linesBalanced(fee.lines));
  assert.equal(fee.lines[0]?.accountCode, "406");
});

test("negative (correction) amounts flip sides and still balance", () => {
  const correction = salesInvoiceProposal({
    invoiceId: "inv-c",
    number: "FK/1",
    buyerName: "Klient A",
    buyerNip: null,
    issueDate: "2026-12-15",
    status: "accepted",
    xmlDocumentId: null,
    xmlEvidenceId: null,
    netMinor: -10_000,
    vatMinor: -2_300,
    grossMinor: -12_300,
  });
  assert.ok(linesBalanced(correction.lines));
  assert.equal(correction.lines[0]?.creditMinor, 12_300); // receivable reduced
  assert.equal(correction.lines[0]?.debitMinor, 0);
});

const ACCOUNTS = [
  { code: "130", name: "Rachunek bankowy", kind: "asset" },
  { code: "200", name: "Rozrachunki z odbiorcami", kind: "settlement" },
  { code: "221", name: "VAT należny", kind: "liability" },
  { code: "401", name: "Zużycie materiałów i energii", kind: "expense" },
  { code: "700", name: "Przychody ze sprzedaży", kind: "revenue" },
];

test("reversal lines zero the original in the trial balance", () => {
  const original = [
    { accountCode: "200", debitMinor: 123_000, creditMinor: 0 },
    { accountCode: "700", debitMinor: 0, creditMinor: 100_000 },
    { accountCode: "221", debitMinor: 0, creditMinor: 23_000 },
  ];
  const before = trialBalance(ACCOUNTS, original);
  assert.equal(before.balanced, true);
  assert.equal(
    before.rows.find((r) => r.accountCode === "200")?.balanceMinor,
    123_000,
  );

  const after = trialBalance(ACCOUNTS, [...original, ...reversalLines(original)]);
  assert.equal(after.balanced, true);
  assert.ok(after.rows.every((row) => row.balanceMinor === 0));
});

test("trial balance, period result and VAT/KPiR aggregation", () => {
  const lines = [
    { accountCode: "200", debitMinor: 123_000, creditMinor: 0 },
    { accountCode: "700", debitMinor: 0, creditMinor: 100_000 },
    { accountCode: "221", debitMinor: 0, creditMinor: 23_000 },
    { accountCode: "401", debitMinor: 50_000, creditMinor: 0 },
    { accountCode: "130", debitMinor: 0, creditMinor: 50_000 },
  ];
  const result = periodResult(ACCOUNTS, lines);
  assert.equal(result.revenueMinor, 100_000);
  assert.equal(result.costsMinor, 50_000);
  assert.equal(result.resultMinor, 50_000);
  assert.equal(trialBalance(ACCOUNTS, lines).balanced, true);

  const rows: VatRegisterRow[] = [
    {
      date: "2026-12-01", number: "FV/1", counterpartyName: "A",
      counterpartyNip: null, netMinor: 150_000, vatMinor: 34_500,
      grossMinor: 184_500, source: "faktura sprzedażowa (accepted)",
      evidenceId: null,
    },
    {
      date: "2026-12-02", number: "FV/2", counterpartyName: "B",
      counterpartyNip: null, netMinor: 10_000, vatMinor: 800,
      grossMinor: 10_800, source: "faktura sprzedażowa (accepted)",
      evidenceId: null,
    },
  ];
  const vat = aggregateVatRegister(rows, [
    { rate: "23", netMinor: 100_000, vatMinor: 23_000 },
    { rate: "23", netMinor: 50_000, vatMinor: 11_500 },
    { rate: "8", netMinor: 10_000, vatMinor: 800 },
  ]);
  assert.equal(vat.byRate.length, 2);
  assert.equal(vat.byRate[0]?.vatMinor, 34_500);
  assert.equal(vat.totalVatMinor, 35_300);
  assert.equal(impliedVatRate(100_000, 23_000), "23");
  assert.equal(impliedVatRate(10_000, 0), "0");
  assert.equal(impliedVatRate(0, 0), "inna");

  const kpir = aggregateKpir(
    [
      { date: "2026-12-03", description: "Z/1", revenueMinor: 0, costMinor: 50_000, source: "wpis księgowy" },
      { date: "2026-12-01", description: "FV/1", revenueMinor: 100_000, costMinor: 0, source: "wpis księgowy" },
    ],
    ["zaksięgowane wpisy księgowe okresu"],
  );
  assert.equal(kpir.incomeMinor, 50_000);
  assert.equal(kpir.rows[0]?.date, "2026-12-01"); // sorted by date
});

test("aging buckets and Polish CSV formatting", () => {
  const aging = agingBuckets(
    [
      {
        counterpartyName: "A", counterpartyNip: null, number: "FV/1",
        dueDate: "2026-11-01", openMinor: 10_000,
      },
      {
        counterpartyName: "B", counterpartyNip: null, number: "FV/2",
        dueDate: "2026-12-20", openMinor: 5_000,
      },
    ],
    "2026-12-12",
  );
  assert.equal(aging[2]?.totalMinor, 10_000); // 41 days overdue
  assert.equal(aging[0]?.totalMinor, 5_000); // not yet due
  const csv = toCsv(["Data", "Kwota (zł)"], [["2026-12-01", 1234.56]]);
  assert.match(csv, /2026-12-01;1234,56/);
});

test("counterparty key prefers NIP over name", () => {
  assert.equal(counterpartyKey("526-104-08-28", "Firma"), "nip:5261040828");
  assert.equal(counterpartyKey(null, "  Firma  X "), "name:firma x");
  assert.equal(counterpartyKey(null, null), null);
});

test("posting outcome experience: approval, override, rejection", () => {
  const approved = postingOutcomeExperience({
    proposalId: "p-1",
    sourceType: "purchase-invoice",
    description: "Faktura zakupowa Z/1",
    decision: "posted",
    costAccountCode: "402",
    costAccountChanged: false,
  });
  assert.equal(approved.kind, "posting_outcome");
  assert.equal(approved.agentId, "accountant");
  assert.equal(approved.effectiveness, 1);
  assert.equal(approved.outcome, "confirmed");
  const overridden = postingOutcomeExperience({
    proposalId: "p-2",
    sourceType: "purchase-invoice",
    description: "Faktura zakupowa Z/2",
    decision: "posted",
    costAccountCode: "401",
    costAccountChanged: true,
  });
  assert.equal(overridden.effectiveness, 0.7);
  const rejected = postingOutcomeExperience({
    proposalId: "p-3",
    sourceType: "sales-invoice",
    description: "Faktura FV/9",
    decision: "rejected",
    rejectionReason: "Duplikat",
  });
  assert.equal(rejected.effectiveness, 0);
  assert.equal(rejected.outcome, "refuted");
});

test("ACCOUNTANT agent flags stale proposals, unposted documents, VAT mismatch", () => {
  assert.ok(AGENTS.some((agent) => agent.id === "accountant"));
  const input: TwinInput = {
    organizationId: "org-1",
    asOf: "2026-12-12",
    accounts: [],
    transactions: [],
    invoices: [
      {
        id: "inv-1", number: "FV/1", buyerName: "Klient A", buyerNip: null,
        issueDate: "2026-10-01", paymentDueDate: "2026-10-15",
        grossMinor: 123_000, vatMinor: 23_000, status: "accepted", paidMinor: 0,
      },
    ],
    documents: [],
    integrations: {
      ksefConnected: false,
      ksefLastSyncAt: null,
      bankingActiveConnections: 0,
      bankingLastSyncAt: null,
    },
  };
  const twin = buildTwin(input);
  const forecast = forecastCashflow({
    asOf: "2026-12-12",
    days: 30,
    startingMinor: null,
    receivables: [],
    recurringCharges: [],
    vatDue: null,
  });
  const findings = runAgentRules("accountant", twin, forecast, {
    accounting: {
      pendingProposals: [
        {
          id: "p-1", description: "Faktura zakupowa Z/1",
          createdAt: "2026-11-30T08:00:00.000Z", period: "2026-11",
        },
      ],
      unpostedDocuments: [
        { id: "doc-1", evidenceId: "EV-1", receivedAt: "2026-12-01T08:00:00.000Z" },
      ],
      periodsToClose: [{ period: "2026-11", proposedCount: 1 }],
      vatRegisterDifferenceMinor: 5_000,
      vatPeriod: "2026-12",
    },
  });
  const types = findings.map((finding) => finding.type);
  assert.ok(types.includes("posting-proposals-stale"), types.join(","));
  assert.ok(types.includes("documents-without-posting"), types.join(","));
  assert.ok(types.includes("period-ready-to-close"), types.join(","));
  assert.ok(types.includes("settlements-overdue"), types.join(","));
  assert.ok(
    types.some((type) => type.includes("vat")),
    `VAT mismatch finding in: ${types.join(",")}`,
  );
  // No accounting context → no invented findings.
  assert.equal(runAgentRules("accountant", twin, forecast, {}).length, 0);
});
