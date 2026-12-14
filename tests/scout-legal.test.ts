import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENTS, runAgentRules } from "../src/domain/agents.ts";
import { buildBriefing } from "../src/domain/briefing.ts";
import { forecastCashflow } from "../src/domain/forecast.ts";
import {
  LEGAL_CHANGE_SEED,
  addMonthsClamped,
  documentRiskFlags,
  legalFindings,
  legalObligations,
  validateLegalChangeInput,
} from "../src/domain/legal.ts";
import { can } from "../src/domain/organizations.ts";
import {
  externalSources,
  fxExposureSignal,
  parseNbpTableA,
  scoutSignals,
  type ScoutInput,
} from "../src/domain/scout.ts";
import { buildDecisionPackages, detectConflicts } from "../src/domain/strategy.ts";
import { buildTwin } from "../src/domain/twin.ts";

const AS_OF = "2026-12-12";

function invoice(
  id: string,
  buyerName: string,
  issueDate: string,
  netMinor: number,
) {
  return {
    id,
    number: `FV/2026/${id}`,
    buyerName,
    buyerNip: null,
    issueDate,
    netMinor,
    grossMinor: Math.round(netMinor * 1.23),
    status: "sent",
  };
}

function scoutInput(overrides: Partial<ScoutInput> = {}): ScoutInput {
  return {
    asOf: AS_OF,
    invoices: [],
    transactions: [],
    cashFreeMinor: null,
    outflow90Minor: 0,
    overdueReceivablesMinor: 0,
    overdueReceivablesCount: 0,
    ...overrides,
  };
}

test("scout: growing buyer and dormant buyer signals with values", () => {
  const signals = scoutSignals(
    scoutInput({
      invoices: [
        // Growing: 1 000 zł previous 90d -> 2 000 zł recent 90d.
        invoice("g1", "Rosnący Sp. z o.o.", "2026-07-01", 100_000),
        invoice("g2", "Rosnący Sp. z o.o.", "2026-10-01", 100_000),
        invoice("g3", "Rosnący Sp. z o.o.", "2026-11-15", 100_000),
        // Dormant: regular Jan-Jun, silent since June (>90 days).
        invoice("d1", "Uśpiony S.A.", "2026-01-15", 50_000),
        invoice("d2", "Uśpiony S.A.", "2026-03-15", 50_000),
        invoice("d3", "Uśpiony S.A.", "2026-05-15", 50_000),
        invoice("d4", "Uśpiony S.A.", "2026-06-15", 50_000),
      ],
    }),
  );
  const growing = signals.find((s) => s.type === "growing-buyer");
  assert.ok(growing, "growing buyer detected");
  assert.equal(growing.estimatedValueMinor, 100_000);
  assert.ok(growing.evidence.length >= 2);
  const dormant = signals.find((s) => s.type === "dormant-buyer");
  assert.ok(dormant, "dormant buyer detected");
  assert.equal(dormant.estimatedValueMinor, 50_000);
});

test("scout: cost outpacing revenue, surplus, soft collections, seasonality", () => {
  const monthlyInvoices = Array.from({ length: 12 }, (_, i) => {
    const month = String(i + 1).padStart(2, "0");
    // December peak 3x the flat months.
    return invoice(`m${i}`, "Sezonowy", `2026-${month}-10`, i === 11 ? 300_000 : 100_000);
  });
  const signals = scoutSignals(
    scoutInput({
      invoices: monthlyInvoices,
      transactions: [
        { id: "t1", bookingDate: "2026-07-15", amountMinor: -100_000, category: "marketing" },
        { id: "t2", bookingDate: "2026-11-15", amountMinor: -200_000, category: "marketing" },
      ],
      cashFreeMinor: 1_000_000,
      outflow90Minor: 600_000,
      overdueReceivablesMinor: 123_00,
      overdueReceivablesCount: 2,
    }),
  );
  const types = signals.map((s) => s.type);
  assert.ok(types.includes("cost-outpacing-revenue"), types.join(","));
  assert.ok(types.includes("revenue-seasonality"), types.join(","));
  const surplus = signals.find((s) => s.type === "cash-surplus");
  assert.equal(surplus?.estimatedValueMinor, 400_000);
  const collections = signals.find((s) => s.type === "soft-collections");
  assert.equal(collections?.estimatedValueMinor, 123_00);
});

test("scout: no data means no invented signals", () => {
  assert.deepEqual(scoutSignals(scoutInput()), []);
});

test("nbp: parses table A fixture and rejects malformed payloads", () => {
  const table = parseNbpTableA([
    {
      table: "A",
      no: "240/A/NBP/2026",
      effectiveDate: "2026-12-11",
      rates: [
        { currency: "euro", code: "EUR", mid: 4.3123 },
        { currency: "dolar amerykański", code: "USD", mid: 3.9876 },
      ],
    },
  ]);
  assert.equal(table.effectiveDate, "2026-12-11");
  assert.equal(table.rates[0].mid, 4.3123);
  assert.throws(() => parseNbpTableA([]));
  assert.throws(() => parseNbpTableA([{ table: "A" }]));
  assert.throws(() =>
    parseNbpTableA([
      {
        table: "A",
        no: "1/A/NBP/2026",
        effectiveDate: "2026-12-11",
        rates: [{ currency: "euro", code: "EUR", mid: -1 }],
      },
    ]),
  );
});

test("scout fx: values foreign purchases at cached NBP rate, never invents", () => {
  const purchases = [
    {
      documentId: "doc-1",
      evidenceId: "EV-2026-AAAA",
      currency: "EUR",
      grossMinor: 100_00, // 100 EUR
      issueDate: "2026-12-01",
    },
    {
      documentId: "doc-2",
      evidenceId: "EV-2026-BBBB",
      currency: "JPY",
      grossMinor: 10_000_00,
      issueDate: "2026-12-02",
    },
  ];
  const signal = fxExposureSignal(purchases, [
    { code: "EUR", currency: "euro", mid: 4.3, effectiveDate: "2026-12-11" },
  ]);
  assert.ok(signal);
  assert.equal(signal.estimatedValueMinor, 43_000); // 100 EUR * 4.30 = 430 zł
  assert.match(signal.description, /JPY/);
  const unvalued = fxExposureSignal(purchases, []);
  assert.equal(unvalued?.estimatedValueMinor, null);
  assert.equal(fxExposureSignal([], []), null);
});

test("scout sources: registry is honest about what is not fetched", () => {
  const sources = externalSources({
    nbpLastFetchedAt: null,
    nbpEffectiveDate: null,
  });
  const nbp = sources.find((s) => s.id === "nbp");
  assert.equal(nbp?.status, "active");
  assert.match(nbp?.statusNote ?? "", /nie zostały jeszcze pobrane/);
  const gus = sources.find((s) => s.id === "gus-bdl");
  assert.equal(gus?.status, "registered");
  assert.match(gus?.access ?? "", /5\/s/);
});

test("legal: company calendar has statement, CIT-8, CRBR, KRS; JDG differs", () => {
  const company = legalObligations({
    kind: "company",
    taxRegime: "full-accounting",
    asOf: AS_OF,
  });
  const kinds = company.map((o) => o.kind);
  for (const kind of [
    "financial-statement-prepare",
    "financial-statement-approve",
    "financial-statement-file-krs",
    "cit-8",
    "crbr-update",
    "krs-changes",
    "jpk-v7-reference",
    "zus-reference",
    "ksef-obligation",
    "gdpr-basics",
  ]) {
    assert.ok(kinds.includes(kind as never), `company has ${kind}`);
  }
  const prepare = company.find(
    (o) => o.kind === "financial-statement-prepare" && o.fiscalYearLabel === "2026",
  );
  assert.equal(prepare?.dueDate, "2027-03-31");
  const approve = company.find(
    (o) => o.kind === "financial-statement-approve" && o.fiscalYearLabel === "2026",
  );
  assert.equal(approve?.dueDate, "2027-06-30");
  const cit = company.find(
    (o) => o.kind === "cit-8" && o.fiscalYearLabel === "2026",
  );
  assert.equal(cit?.dueDate, "2027-03-31");
  assert.match(cit?.legalBasis ?? "", /art\. 27/);
  const ksef = company.find((o) => o.kind === "ksef-obligation");
  assert.equal(ksef?.status, "active"); // Dec 2026: obligation in force

  const jdg = legalObligations({
    kind: "jdg",
    taxRegime: "kpir",
    asOf: AS_OF,
  });
  const jdgKinds = jdg.map((o) => o.kind);
  assert.ok(jdgKinds.includes("pit-annual"));
  assert.ok(!jdgKinds.includes("cit-8"));
  assert.ok(!jdgKinds.includes("crbr-update"));
  assert.ok(!jdgKinds.includes("financial-statement-prepare"));
  const pit = jdg.find((o) => o.kind === "pit-annual" && o.fiscalYearLabel === "2026");
  assert.equal(pit?.dueDate, "2027-04-30");
});

test("legal: fiscal-year parameterization and weekend shift", () => {
  assert.equal(addMonthsClamped("2026-12-31", 3), "2027-03-31");
  assert.equal(addMonthsClamped("2026-12-31", 6), "2027-06-30");
  assert.equal(addMonthsClamped("2026-06-30", 3), "2026-09-30");
  const juneYear = legalObligations({
    kind: "company",
    taxRegime: "full-accounting",
    asOf: "2026-12-12",
    profile: { fiscalYearEndMonth: 6, oppStatus: false },
  });
  const prepare = juneYear.find(
    (o) => o.kind === "financial-statement-prepare",
  );
  // FY ending 2026-06-30 -> prepare by 2026-09-30 is >45 days past,
  // next cycle FY ending 2027-06-30 -> 2027-09-30.
  assert.equal(prepare?.dueDate, "2027-09-30");
  // ZUS reference for a company: 15th; Jan 2027-01-15 is a Friday.
  const zus = legalObligations({
    kind: "company",
    taxRegime: "full-accounting",
    asOf: AS_OF,
  }).find((o) => o.kind === "zus-reference");
  assert.equal(zus?.dueDate, "2027-01-15");
});

test("legal: NGO OPP publication only with OPP status", () => {
  const withOpp = legalObligations({
    kind: "ngo",
    taxRegime: "full-accounting",
    asOf: AS_OF,
    profile: { fiscalYearEndMonth: 12, oppStatus: true },
  });
  const opp = withOpp.find(
    (o) => o.kind === "opp-report-publish" && o.fiscalYearLabel === "2026",
  );
  assert.equal(opp?.dueDate, "2027-07-15");
  const withoutOpp = legalObligations({
    kind: "ngo",
    taxRegime: "full-accounting",
    asOf: AS_OF,
  });
  assert.ok(!withoutOpp.some((o) => o.kind === "opp-report-publish"));
});

test("legal: change registry requires a source; seed is sourced", () => {
  for (const change of LEGAL_CHANGE_SEED) {
    assert.match(change.sourceUrl, /^https:\/\//);
    assert.ok(change.legalBasis.length > 3);
  }
  const ksef2027 = LEGAL_CHANGE_SEED.find(
    (c) => c.effectiveDate === "2027-01-01",
  );
  assert.ok(ksef2027);
  const invalid = validateLegalChangeInput({
    title: "Zmiana bez źródła",
    description: "Opis zmiany testowej",
    legalBasis: "ustawa testowa",
    sourceName: "blog",
    sourceUrl: "http://example.com",
    effectiveDate: "2027-06-01",
    appliesTo: ["company"],
    impact: "Wpływ testowy",
  });
  assert.equal(invalid.ok, false);
  const valid = validateLegalChangeInput({
    title: "Zmiana ze źródłem",
    description: "Opis zmiany testowej",
    legalBasis: "ustawa testowa",
    sourceName: "gov.pl",
    sourceUrl: "https://www.gov.pl/web/finanse",
    effectiveDate: "2027-06-01",
    appliesTo: ["company", "company", "bogus"],
    impact: "Wpływ testowy",
  });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.deepEqual(valid.value.appliesTo, ["company"]);
});

test("legal: document flags only from contract text present in system", () => {
  const contract =
    "Umowa o świadczenie usług zawarta na czas nieokreślony. " +
    "Strony ustalają wynagrodzenie miesięczne. ".repeat(20);
  const flags = documentRiskFlags([
    { id: "d1", evidenceId: "EV-1", kind: "contract", rawText: contract },
    { id: "d2", evidenceId: "EV-2", kind: "unclassified", rawText: null },
    {
      id: "d3",
      evidenceId: "EV-3",
      kind: "contract",
      rawText:
        contract +
        " Termin płatności wynosi 14 dni. Wynagrodzenie podlega waloryzacji o wskaźnik CPI.",
    },
  ]);
  assert.equal(flags.filter((f) => f.documentId === "d1").length, 2);
  assert.equal(flags.filter((f) => f.documentId === "d2").length, 0);
  assert.equal(flags.filter((f) => f.documentId === "d3").length, 0);
});

test("legal findings: due soon, overdue, upcoming change", () => {
  const obligations = legalObligations({
    kind: "company",
    taxRegime: "full-accounting",
    asOf: "2027-03-20",
  });
  const findings = legalFindings({
    asOf: "2027-03-20",
    kind: "company",
    obligations,
    changes: LEGAL_CHANGE_SEED.map((c, i) => ({
      ...c,
      id: `seed-${i}`,
      origin: "seed" as const,
      createdAt: null,
    })),
    documentFlags: [],
  });
  assert.ok(
    findings.some((f) => f.type === "legal-obligation-due-soon"),
    "statement/CIT deadline within 30 days warned",
  );
  const changeFindings = legalFindings({
    asOf: "2026-12-12",
    kind: "jdg",
    obligations: [],
    changes: LEGAL_CHANGE_SEED.map((c, i) => ({
      ...c,
      id: `seed-${i}`,
      origin: "seed" as const,
      createdAt: null,
    })),
    documentFlags: [],
  });
  assert.ok(
    changeFindings.some((f) => f.type === "legal-change-upcoming"),
    "KSeF 2027 change warned in Dec 2026",
  );
});

test("collective: 15 agents, scout/legal rules run, CEO conflict scout vs future", () => {
  assert.equal(AGENTS.length, 15);
  assert.ok(AGENTS.some((a) => a.id === "scout"));
  assert.ok(AGENTS.some((a) => a.id === "legal"));
  assert.equal(can("viewer", "legal:read"), true);
  assert.equal(can("viewer", "legal:manage"), false);
  assert.equal(can("accountant", "legal:manage"), true);

  const twin = buildTwin({
    organizationId: "org-1",
    asOf: AS_OF,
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
    asOf: AS_OF,
    days: 90,
    startingMinor: null,
    receivables: [],
    recurringCharges: [],
    vatDue: null,
  });
  const extras = {
    transactions: [],
    problematicInvoices: [],
    pendingDocumentsOld: [],
    rejectedDocuments: [],
    scout: {
      signals: scoutSignals(
        scoutInput({ cashFreeMinor: 1_000_000, outflow90Minor: 100_000 }),
      ),
    },
    legal: {
      kind: "company" as const,
      obligations: legalObligations({
        kind: "company",
        taxRegime: "full-accounting",
        asOf: AS_OF,
      }),
      changes: [],
      documentFlags: [],
    },
  };
  const scout = runAgentRules("scout", twin, forecast, extras);
  assert.ok(scout.some((f) => f.type === "cash-surplus"));
  const legal = runAgentRules("legal", twin, forecast, extras);
  assert.ok(Array.isArray(legal));

  const conflicts = detectConflicts(
    [
      {
        id: "f1",
        agentId: "scout",
        type: "growing-buyer",
        severity: "info",
        title: "Rosnący kontrahent",
        description: "x",
        recommendation: "y",
        priority: 30,
        status: "open",
        dedupeKey: "scout:growing-buyer:x",
      },
      {
        id: "f2",
        agentId: "future",
        type: "liquidity-risk",
        severity: "critical",
        title: "Prognoza ujemna",
        description: "x",
        recommendation: "y",
        priority: 100,
        status: "open",
        dedupeKey: "future:liquidity-risk:base",
      },
      {
        id: "f3",
        agentId: "legal",
        type: "legal-obligation-overdue",
        severity: "critical",
        title: "Przeterminowany obowiązek",
        description: "x",
        recommendation: "y",
        priority: 100,
        status: "open",
        dedupeKey: "legal:overdue:x",
      },
    ],
    [],
    {
      organizationKind: "company",
      asOf: AS_OF,
      cashFreeMinor: null,
      restrictedMinor: 0,
      outflow90Minor: 0,
      revenue90Minor: null,
      costs90Minor: null,
      marginPercent: null,
      dsoDays: null,
      overdueReceivablesMinor: 0,
      forecastFirstNegativeDate: null,
      forecastMinBalanceMinor: null,
      reportSource: "none",
      pendingProposals: 0,
      unpostedDocuments: 0,
      revenueSource: "test",
      grantProjects: [],
      topCostCategory: null,
      buyerConcentrationPercent: null,
    } as never,
  );
  assert.ok(conflicts.some((c) => c.id === "scout-opportunity-vs-liquidity"));

  const { priorities } = buildDecisionPackages({
    findings: [
      {
        id: "f3",
        agentId: "legal",
        type: "legal-obligation-overdue",
        severity: "critical",
        title: "Przeterminowany obowiązek",
        description: "x",
        recommendation: "y",
        priority: 100,
        status: "open",
        dedupeKey: "legal:overdue:x",
      },
    ],
    scenarios: [],
    guardian: { verdict: "pass", checks: [] },
    context: {} as never,
  });
  assert.equal(priorities[0]?.topic, "compliance");
});

test("briefing: scout signals and legal deadlines surface", () => {
  const twin = buildTwin({
    organizationId: "org-1",
    asOf: AS_OF,
    accounts: [],
    transactions: [],
    invoices: [],
    documents: [],
    integrations: {
      ksefConnected: true,
      ksefLastSyncAt: AS_OF,
      bankingActiveConnections: 1,
      bankingLastSyncAt: AS_OF,
    },
  });
  const briefing = buildBriefing({
    organizationName: "Test",
    date: AS_OF,
    timezone: "Europe/Warsaw",
    twin,
    forecast: forecastCashflow({
      asOf: AS_OF,
      days: 90,
      startingMinor: null,
      receivables: [],
      recurringCharges: [],
      vatDue: null,
    }),
    previous: null,
    activity: {
      auditActions: 0,
      agentRuns: 0,
      newDocuments: 0,
      newInvoices: 0,
      newTransactions: 0,
      lines: [],
    },
    findings: [],
    obligations: [],
    scoutSignals: [{ title: "Rosnący kontrahent: X", estimatedValueMinor: 100_00 }],
    legalDeadlines: [
      { title: "Zeznanie CIT-8", dueDate: "2026-12-20", status: "due-soon" },
    ],
    reviewQueueCount: 0,
    needsReconciliationCount: 0,
    risingCosts: [],
  });
  const all = briefing.sections.flatMap((s) => s.items.map((i) => i.text)).join("\n");
  assert.match(all, /\[SCOUT\] Rosnący kontrahent/);
  assert.match(all, /\[LEGAL\] Zeznanie CIT-8/);
});
