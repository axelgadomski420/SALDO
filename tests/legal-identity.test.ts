import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  actStage,
  classifyLegalImpact,
  eliRequestPath,
  entryIntoForceAlerts,
  isValidPesel,
  maskPesel,
  parseCeidg,
  parseEliAct,
  parseKrsRepresentation,
  poaState,
  poaUsable,
  profileOfKind,
  validateManualLegalChange,
} from "../src/domain/legal-intelligence.ts";
import { legalFindings } from "../src/domain/legal.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/legal-identity-fixture.json", import.meta.url), "utf8"),
) as { eli: unknown; krs: unknown; ceidg: unknown };

test("ELI fixture parses with dates, status and keywords", () => {
  const act = parseEliAct(fixture.eli);
  assert.equal(act.eli, "DU/2026/9999");
  assert.equal(act.displayAddress, "Dz.U. 2026 poz. 9999");
  assert.equal(act.promulgationDate, "2026-12-10");
  assert.equal(act.entryIntoForceDate, "2027-03-01");
  assert.deepEqual(act.keywords, [
    "spółki z ograniczoną odpowiedzialnością",
    "rachunkowość",
  ]);
  assert.throws(() => parseEliAct({}), /tytułu/);
  assert.equal(eliRequestPath("DU/2024/123"), "/acts/DU/2024/volumes/0/123");
  assert.equal(eliRequestPath("WDU20240000123"), "/acts/WDU20240000123");
  assert.equal(eliRequestPath("projekt ustawy"), null);
});

test("stage distinguishes draft, published-not-in-force and in-force", () => {
  const act = parseEliAct(fixture.eli);
  assert.equal(actStage(act, "2026-12-14"), "published-not-in-force");
  assert.equal(actStage(act, "2027-03-01"), "in-force");
  assert.equal(
    actStage({ status: "uchylony", inForce: "0", entryIntoForceDate: "2020-01-01", repealDate: null }, "2026-12-14"),
    "repealed",
  );
  assert.equal(
    actStage({ status: null, inForce: null, entryIntoForceDate: null, repealDate: null }, "2026-12-14"),
    "unknown",
  );
});

test("impact classification is deterministic with matched-term evidence", () => {
  const act = parseEliAct(fixture.eli);
  const impacts = classifyLegalImpact({
    title: act.title, keywords: act.keywords,
  });
  const profiles = impacts.map((i) => i.profile);
  assert.ok(profiles.includes("COMPANY"), JSON.stringify(impacts));
  assert.ok(profiles.includes("FOUNDATION")); // rachunkowości
  assert.ok(!profiles.includes("PRIVATE"));
  const company = impacts.find((i) => i.profile === "COMPANY");
  assert.ok(company?.matchedTerms.includes("spółek handlowych"));
  assert.match(company?.rationale ?? "", /dopasowano/);
  assert.deepEqual(
    classifyLegalImpact({ title: "Ustawa o rybołówstwie morskim" }),
    [],
  );
  assert.equal(profileOfKind("ngo"), "FOUNDATION");
  assert.equal(profileOfKind("personal"), "PRIVATE");
});

test("entry alerts 90/30/7/0, never for drafts", () => {
  const alerts = entryIntoForceAlerts({
    stage: "published-not-in-force",
    entryIntoForceDate: "2027-03-01",
    asOf: "2026-12-14",
  });
  assert.deepEqual(alerts.map((a) => a.thresholdDays), [90, 30, 7, 0]);
  assert.ok(alerts.every((a) => a.dueDate === "2027-03-01"));
  assert.deepEqual(
    entryIntoForceAlerts({
      stage: "draft", entryIntoForceDate: "2027-03-01", asOf: "2026-12-14",
    }),
    [],
  );
  const dueSoon = entryIntoForceAlerts({
    stage: "published-not-in-force",
    entryIntoForceDate: "2026-12-20",
    asOf: "2026-12-14",
  });
  assert.ok(dueSoon.find((a) => a.thresholdDays === 7)?.due);
});

test("manual change: draft cannot claim entry into force, https source required", () => {
  const draft = validateManualLegalChange({
    title: "Projekt ustawy o zmianie ustawy o fundacjach",
    description: "Projekt z RCL, etap konsultacji publicznych.",
    stage: "draft",
    sourceName: "RCL",
    sourceUrl: "https://legislacja.rcl.gov.pl/projekt/123",
    entryIntoForceDate: "2027-01-01",
  });
  assert.equal(draft.ok, false);
  if (!draft.ok) assert.ok(draft.errors.entryIntoForceDate);
  const badSource = validateManualLegalChange({
    title: "Komunikat MF o zmianie stawek",
    description: "Komunikat ministerstwa finansów.",
    stage: "published-not-in-force",
    sourceName: "MF",
    sourceUrl: "http://example.com",
  });
  assert.equal(badSource.ok, false);
  const ok = validateManualLegalChange({
    title: "Projekt ustawy o zmianie ustawy o fundacjach",
    description: "Projekt z RCL, etap konsultacji publicznych.",
    stage: "draft",
    sourceName: "RCL",
    sourceUrl: "https://legislacja.rcl.gov.pl/projekt/123",
  });
  assert.equal(ok.ok, true);
});

test("KRS representation parser: board, method, prokurenci, masked names", () => {
  const rep = parseKrsRepresentation(fixture.krs);
  assert.equal(rep.found, true);
  assert.equal(rep.bodyName, "ZARZĄD");
  assert.match(rep.representationMethod ?? "", /WSPÓŁDZIAŁANIE DWÓCH/);
  assert.equal(rep.members.length, 2);
  assert.equal(rep.members[0].role, "PREZES ZARZĄDU");
  assert.equal(rep.members[1].suspended, true);
  assert.equal(rep.prokurenci[0].role, "PROKURA ŁĄCZNA");
  assert.equal(rep.namesMaskedBySource, true);
  assert.equal(rep.extractDate, "2026-12-14");
  assert.equal(parseKrsRepresentation({}).found, false);
});

test("CEIDG parser reports published status", () => {
  const result = parseCeidg(fixture.ceidg);
  assert.equal(result.found, true);
  assert.equal(result.status, "AKTYWNY");
  assert.equal(result.active, true);
  assert.equal(parseCeidg({ firmy: [] }).found, false);
  const suspended = parseCeidg({
    firmy: [{ nazwa: "X", status: "ZAWIESZONY", wlasciciel: {} }],
  });
  assert.equal(suspended.active, false);
});

test("expired or revoked power of attorney blocks relying on it", () => {
  const expired = {
    status: "active", validFrom: "2025-01-01",
    validTo: "2026-01-01", scope: "reprezentacja przed ZUS",
  };
  assert.equal(poaState(expired, "2026-12-14"), "expired");
  const check = poaUsable(expired, "2026-12-14");
  assert.equal(check.usable, false);
  assert.match(check.reason, /wygasło/);
  const revoked = poaUsable(
    { ...expired, status: "revoked", validTo: null }, "2026-12-14",
  );
  assert.equal(revoked.usable, false);
  const active = poaUsable(
    { ...expired, validTo: "2027-01-01" }, "2026-12-14",
  );
  assert.equal(active.usable, true);
});

test("PESEL checksum and masking; PESEL is not identity proof", () => {
  assert.equal(isValidPesel("44051401359"), true);
  assert.equal(isValidPesel("44051401358"), false);
  assert.equal(maskPesel("44051401359"), "440******59");
});

test("LEGAL agent finding for upcoming act, drafts excluded", () => {
  const findings = legalFindings({
    asOf: "2027-02-15",
    kind: "company",
    obligations: [],
    changes: [],
    documentFlags: [],
    acts: [
      {
        id: "act-1", title: "Nowelizacja KSH",
        stage: "published-not-in-force",
        entryIntoForceDate: "2027-03-01",
        sourceName: "ISAP / ELI API Sejmu RP",
        sourceUrl: "https://api.sejm.gov.pl/eli",
        displayAddress: "Dz.U. 2026 poz. 9999",
      },
      {
        id: "act-2", title: "Projekt nowelizacji",
        stage: "draft", entryIntoForceDate: "2027-03-01",
        sourceName: "RCL", sourceUrl: "https://legislacja.rcl.gov.pl/",
        displayAddress: null,
      },
    ],
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].type, "legal-act-entry-upcoming");
  assert.equal(findings[0].evidence[0].kind, "legal-act");
});
