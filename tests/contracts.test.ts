import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CONTRACT_TEMPLATES,
  analyzeContractRisks,
  canTransition,
  contractObligations,
  expandRecurringObligation,
  noticeDeadline,
  renderContractTemplate,
  signProviderStatus,
} from "../src/domain/contracts.ts";
import { legalFindings } from "../src/domain/legal.ts";
import { can } from "../src/domain/organizations.ts";

test("templates cover all contract types and are versioned drafts", () => {
  assert.equal(CONTRACT_TEMPLATES.length, 13);
  for (const tpl of CONTRACT_TEMPLATES) {
    assert.equal(tpl.version, 1);
    assert.ok(tpl.legalBasis.length > 10, tpl.type);
    assert.ok(tpl.fields.some((f) => f.required), tpl.type);
  }
});

test("lease template renders with penalty clause and draft marking", () => {
  const rendered = renderContractTemplate({
    type: "lease",
    data: {
      partyA: "Jan Wynajmujący, ul. Polna 1",
      partyB: "Anna Najemca, ul. Leśna 2",
      subject: "lokal mieszkalny przy ul. Polnej 1/2",
      value: "2500 zł miesięcznie",
      startDate: "2027-01-01",
      endDate: "2027-12-31",
      noticeDays: "30",
      paymentTerms: "do 10. dnia miesiąca",
      penalty: "1000 zł za każde naruszenie",
    },
  });
  assert.equal(rendered.ok, true);
  assert.match(rendered.body, /szkic do weryfikacji prawnika/);
  assert.match(rendered.body, /§ 5\. Kara umowna/);
  assert.match(rendered.body, /art\. 6 ust\. 4 ustawy o ochronie praw lokatorów/);
});

test("generator refuses incomplete data instead of inventing it", () => {
  const rendered = renderContractTemplate({
    type: "b2b",
    data: { partyA: "Firma A" },
  });
  assert.equal(rendered.ok, false);
  assert.ok(rendered.errors.length >= 4);
  assert.equal(rendered.body, "");
});

test("risk analysis quotes the clause with its paragraph", () => {
  const body = [
    "§ 1. Przedmiot umowy",
    "Najem lokalu mieszkalnego.",
    "§ 5. Kara umowna",
    "Za naruszenie zakazu konkurencji strona zapłaci karę umowną w wysokości 50 000 zł.",
    "§ 6. Zmiany",
    "Wynajmujący zastrzega sobie prawo do zmiany cennika w każdym czasie.",
    "Umowę można wypowiedzieć z zachowaniem okresu wypowiedzenia. Zmiany wymagają formy pisemnej.",
  ].join("\n");
  const risks = analyzeContractRisks(body);
  const penalty = risks.find((r) => r.code === "contractual-penalty");
  assert.ok(penalty);
  assert.equal(penalty.level, "high");
  assert.equal(penalty.paragraph, "§ 5");
  assert.match(penalty.quote, /karę umowną/);
  assert.match(penalty.legalBasis, /483/);
  const nonCompete = risks.find((r) => r.code === "non-compete");
  assert.ok(nonCompete);
  assert.match(nonCompete.quote, /zakazu konkurencji/);
  const unilateral = risks.find((r) => r.code === "unilateral-change");
  assert.ok(unilateral);
  assert.equal(unilateral.paragraph, "§ 6");
  // Protective clauses present: no observations.
  assert.equal(risks.filter((r) => r.level === "observation").length, 0);
});

test("missing protective clauses are observations without a quote", () => {
  const body = `§ 1. Przedmiot\n${"Treść umowy handlowej bez postanowień końcowych. ".repeat(10)}`;
  const risks = analyzeContractRisks(body);
  const observations = risks.filter((r) => r.level === "observation");
  assert.equal(observations.length, 2);
  for (const observation of observations) {
    assert.equal(observation.quote, "");
    assert.equal(observation.paragraph, null);
  }
});

test("notice deadline and obligations derive deterministically from terms", () => {
  assert.equal(noticeDeadline("2027-12-31", 30), "2027-12-01");
  assert.equal(noticeDeadline(null, 30), null);
  const obligations = contractObligations(
    {
      id: "c1",
      title: "Najem biura",
      status: "active",
      endDate: "2027-12-31",
      noticePeriodDays: 30,
      recurringAmountMinor: 250000,
      recurringPeriod: "monthly",
      paymentDay: 10,
      currency: "PLN",
    },
    "2027-11-15",
  );
  const kinds = obligations.map((o) => o.kind).sort();
  assert.deepEqual(kinds, ["expiry", "notice", "payment"]);
  const payment = obligations.find((o) => o.kind === "payment");
  assert.equal(payment?.dueDate, "2027-12-10");
  assert.equal(payment?.amountMinor, 250000);
  // Draft contracts do not schedule payments yet.
  const draft = contractObligations(
    {
      id: "c1", title: "Najem", status: "draft", endDate: null,
      noticePeriodDays: null, recurringAmountMinor: 100,
      recurringPeriod: "monthly", paymentDay: 1, currency: "PLN",
    },
    "2027-01-01",
  );
  assert.equal(draft.length, 0);
});

test("recurring obligation expands into forecast outflows until end date", () => {
  const outflows = expandRecurringObligation(
    {
      dueDate: "2027-01-10",
      amountMinor: 250000,
      recurrence: "monthly",
      title: "Płatność cykliczna z umowy: Najem",
    },
    "2027-01-01",
    90,
    "2027-03-31",
  );
  assert.deepEqual(
    outflows.map((o) => o.date),
    ["2027-01-10", "2027-02-10", "2027-03-10"],
  );
});

test("lifecycle transitions and sign provider stay honest", () => {
  assert.equal(canTransition("draft", "accepted"), true);
  assert.equal(canTransition("draft", "signed"), false);
  assert.equal(canTransition("accepted", "signed"), true);
  assert.equal(canTransition("archived", "active"), false);
  const sign = signProviderStatus();
  assert.equal(sign.status, "IMPLEMENTED_BUT_UNVERIFIED");
  assert.equal(sign.configured, false);
  assert.equal(signProviderStatus(true).configured, true);
});

test("LEGAL agent findings surface contract risks and notice deadlines", () => {
  const findings = legalFindings({
    asOf: "2027-11-20",
    kind: "company",
    obligations: [],
    changes: [],
    documentFlags: [],
    contracts: [
      {
        id: "c1",
        title: "Najem biura",
        status: "active",
        endDate: "2027-12-31",
        noticeDeadline: "2027-12-01",
        highRisks: 2,
      },
    ],
  });
  assert.ok(findings.some((f) => f.type === "contract-high-risk"));
  const notice = findings.find((f) => f.type === "contract-notice-deadline");
  assert.ok(notice);
  assert.match(notice.title, /2027-12-01/);
});

test("contracts permissions: owner/admin manage, viewer/agent read only", () => {
  assert.equal(can("owner", "contracts:manage"), true);
  assert.equal(can("admin", "contracts:manage"), true);
  assert.equal(can("accountant", "contracts:read"), true);
  assert.equal(can("accountant", "contracts:manage"), false);
  assert.equal(can("viewer", "contracts:read"), true);
  assert.equal(can("viewer", "contracts:manage"), false);
  assert.equal(can("agent", "contracts:manage"), false);
});
