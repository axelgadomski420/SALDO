import assert from "node:assert/strict";
import { test } from "node:test";

import {
  companyAnnualObligations,
  crbrObligation,
  evaluateVote,
  foundationAnnualObligations,
  fsFileObligation,
  krsChangeObligation,
  summarizeFoundationActivity,
  summarizeShareCapital,
  termAlerts,
  volunteerNeedsWrittenAgreement,
} from "../src/domain/governance.ts";
import { governanceFindings } from "../src/domain/agents.ts";
import { can } from "../src/domain/organizations.ts";

test("governance: quorum and majority from agreement data", () => {
  // Quorum 50% of 100 votes, absolute majority of votes cast.
  const adopted = evaluateVote({
    votesFor: 40, votesAgainst: 10, votesAbstain: 5,
    totalVotes: 100, quorumBps: 5000, majorityBps: 5000,
  });
  assert.equal(adopted.quorumRequiredVotes, 50);
  assert.equal(adopted.presentVotes, 55);
  assert.equal(adopted.quorumMet, true);
  assert.equal(adopted.majorityMet, true);
  assert.equal(adopted.adopted, true);

  const noQuorum = evaluateVote({
    votesFor: 30, votesAgainst: 0, votesAbstain: 0,
    totalVotes: 100, quorumBps: 5000, majorityBps: 5000,
  });
  assert.equal(noQuorum.quorumMet, false);
  assert.equal(noQuorum.adopted, false);

  // Tie is not an absolute majority; abstentions are not votes cast.
  const tie = evaluateVote({
    votesFor: 10, votesAgainst: 10, votesAbstain: 30,
    totalVotes: 100, quorumBps: null, majorityBps: 5000,
  });
  assert.equal(tie.quorumMet, null);
  assert.equal(tie.majorityMet, false);
  assert.equal(tie.adopted, false);

  // Qualified 2/3 majority from the statute.
  const qualified = evaluateVote({
    votesFor: 66, votesAgainst: 34, votesAbstain: 0,
    totalVotes: 100, quorumBps: null, majorityBps: 6667,
  });
  assert.equal(qualified.majorityMet, false);
  const qualifiedMet = evaluateVote({
    votesFor: 67, votesAgainst: 33, votesAbstain: 0,
    totalVotes: 100, quorumBps: null, majorityBps: 6667,
  });
  assert.equal(qualifiedMet.adopted, true);
});

test("governance: share capital, votes and beneficial owner flag", () => {
  const summary = summarizeShareCapital([
    { name: "Anna", sharesCount: 60, shareValueMinor: 5000, votesPerShare: 1, status: "active" },
    { name: "Bartosz", sharesCount: 40, shareValueMinor: 5000, votesPerShare: 2, status: "active" },
    { name: "Były", sharesCount: 10, shareValueMinor: 5000, votesPerShare: 1, status: "exited" },
  ], 500_000);
  assert.equal(summary.totalShares, 100);
  assert.equal(summary.totalVotes, 140);
  assert.equal(summary.capitalMinor, 500_000);
  assert.equal(summary.capitalMatchesDeclared, true);
  assert.equal(summary.shareholders[0]?.potentialBeneficialOwner, true);
  const mismatch = summarizeShareCapital([
    { name: "Anna", sharesCount: 10, shareValueMinor: 5000, votesPerShare: 1, status: "active" },
  ], 500_000);
  assert.equal(mismatch.capitalMatchesDeclared, false);
});

test("governance: term expiry alerts within 90 days and expired", () => {
  const alerts = termAlerts([
    { id: "1", personName: "Anna", bodyKind: "board", role: "prezes",
      termStart: "2024-01-01", termEnd: "2027-01-15", status: "active" },
    { id: "2", personName: "Bartosz", bodyKind: "board", role: "członek",
      termStart: "2023-01-01", termEnd: "2026-12-01", status: "active" },
    { id: "3", personName: "Celina", bodyKind: "board", role: "członek",
      termStart: "2024-01-01", termEnd: "2028-01-01", status: "active" },
    { id: "4", personName: "Dawid", bodyKind: "board", role: "członek",
      termStart: "2020-01-01", termEnd: "2025-01-01", status: "ended" },
  ], "2026-12-14");
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0]?.kind, "expired");
  assert.equal(alerts[0]?.personName, "Bartosz");
  assert.equal(alerts[1]?.kind, "expiring");
  assert.equal(alerts[1]?.daysLeft, 32);
});

test("governance: company annual deadlines are statutory and exact", () => {
  const drafts = companyAnnualObligations(2026);
  const byKind = new Map(drafts.map((d) => [d.kind, d]));
  assert.equal(byKind.get("financial_statement_prepare")?.dueDate, "2027-03-31");
  assert.equal(byKind.get("ordinary_meeting")?.dueDate, "2027-06-30");
  assert.equal(byKind.get("financial_statement_file_krs")?.dueDate, "2027-07-15");
  assert.ok(drafts.every((d) => d.deadlineKind === "statutory"));
  // Non-calendar fiscal year ending 30 June.
  const shifted = companyAnnualObligations(2027, 6, 30);
  assert.equal(shifted[0]?.dueDate, "2027-09-30");
  assert.equal(shifted[1]?.dueDate, "2027-12-30");
  // Filing runs from the actual approval date.
  assert.equal(fsFileObligation(2026, "2027-05-20").dueDate, "2027-06-04");
  assert.equal(krsChangeObligation("1/2027", "2027-05-20").dueDate, "2027-05-27");
  assert.equal(crbrObligation("1/2027", "2027-05-20").dueDate, "2027-06-03");
});

test("governance: foundation report deadline is official, OPP statutory", () => {
  const plain = foundationAnnualObligations(2026, "none", "Minister Kultury");
  const report = plain.find((d) => d.kind === "foundation_annual_report");
  assert.equal(report?.dueDate, "2027-12-31");
  // The act sets no deadline: never presented as statutory.
  assert.equal(report?.deadlineKind, "official");
  assert.match(report?.legalBasis ?? "", /nie określa terminu/);
  assert.ok(report?.title.includes("Minister Kultury"));

  const opp = foundationAnnualObligations(2026, "opp", null);
  assert.equal(opp.some((d) => d.kind === "foundation_annual_report"), false);
  const oppReport = opp.find((d) => d.kind === "opp_report");
  assert.equal(oppReport?.dueDate, "2027-07-15");
  assert.equal(oppReport?.deadlineKind, "statutory");
});

test("governance: foundation activity separation from journal lines", () => {
  const summary = summarizeFoundationActivity([
    { accountCode: "701", debitMinor: 0, creditMinor: 1_000_000 },
    { accountCode: "501", debitMinor: 400_000, creditMinor: 0 },
    { accountCode: "702", debitMinor: 0, creditMinor: 200_000 },
    { accountCode: "502", debitMinor: 250_000, creditMinor: 0 },
    { accountCode: "703", debitMinor: 0, creditMinor: 90_000 },
    { accountCode: "130", debitMinor: 5_000_000, creditMinor: 0 },
  ], new Map([
    ["701", "unpaid"], ["501", "unpaid"],
    ["702", "paid"], ["502", "paid"],
  ] as const));
  const unpaid = summary.byKind.find((k) => k.kind === "unpaid");
  assert.equal(unpaid?.revenueMinor, 1_000_000);
  assert.equal(unpaid?.costMinor, 400_000);
  assert.equal(unpaid?.resultMinor, 600_000);
  const paid = summary.byKind.find((k) => k.kind === "paid");
  assert.equal(paid?.resultMinor, -50_000);
  // Unmapped revenue account is reported, bank account ignored.
  assert.deepEqual(summary.unmappedAccountCodes, ["703"]);
});

test("governance: volunteer written agreement over 30 days", () => {
  const base = {
    id: "v1", fullName: "Ewa", startDate: "2026-11-01",
    writtenAgreement: false, status: "active",
  };
  assert.equal(
    volunteerNeedsWrittenAgreement({ ...base, endDate: "2026-11-20" }, "2026-12-14"),
    false);
  assert.equal(
    volunteerNeedsWrittenAgreement({ ...base, endDate: "2026-12-31" }, "2026-12-14"),
    true);
  assert.equal(
    volunteerNeedsWrittenAgreement({ ...base, endDate: null }, "2026-12-14"),
    true);
  assert.equal(
    volunteerNeedsWrittenAgreement(
      { ...base, endDate: null, writtenAgreement: true }, "2026-12-14"),
    false);
});

test("governance: LEGAL/GOVERNMENT findings and permissions", () => {
  const findings = governanceFindings({
    transactions: [], problematicInvoices: [],
    pendingDocumentsOld: [], rejectedDocuments: [],
    governance: {
      profileKind: "FOUNDATION",
      overdue: [{
        id: "o1", kind: "foundation_annual_report",
        title: "Sprawozdanie roczne fundacji za 2025 r.",
        dueDate: "2026-12-31", deadlineKind: "official",
        legalBasis: "art. 12 ustawy o fundacjach", daysLeft: -5,
      }],
      upcoming: [],
      termAlerts: [{
        memberId: "m1", personName: "Anna", bodyKind: "foundation_board",
        termEnd: "2027-01-10", daysLeft: 27, kind: "expiring",
        detailPl: "Kadencja kończy się 2027-01-10.",
      }],
      volunteersNeedingWritten: [
        { id: "v1", fullName: "Ewa", startDate: "2026-11-01" },
      ],
    },
  });
  assert.equal(findings.length, 3);
  assert.equal(findings[0]?.agentId, "government");
  assert.equal(findings[0]?.severity, "critical");
  assert.ok(findings.some((f) => f.type === "governance-term-expiring"));
  assert.ok(findings.some(
    (f) => f.type === "governance-volunteer-written-agreement"));

  assert.equal(can("owner", "governance:manage"), true);
  assert.equal(can("admin", "governance:manage"), true);
  assert.equal(can("accountant", "governance:read"), true);
  assert.equal(can("accountant", "governance:manage"), false);
  assert.equal(can("viewer", "governance:read"), true);
  assert.equal(can("agent", "governance:manage"), false);
});
