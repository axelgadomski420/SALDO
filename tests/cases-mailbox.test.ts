import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  alertLevelForDeadline,
  channelCanSend,
  classifyDocumentText,
  deadlineKindLabelPl,
  detectDates,
} from "../src/domain/cases.ts";
import {
  allowedTaxRegimes,
  can,
  defaultTaxRegime,
  validateOrganizationInput,
} from "../src/domain/organizations.ts";
import { PLANS } from "../src/domain/pricing.ts";

test("personal account kind: no business regime, cases permissions", () => {
  assert.equal(defaultTaxRegime("personal"), "none");
  assert.deepEqual(allowedTaxRegimes("personal"), ["none"]);
  const valid = validateOrganizationInput({
    kind: "personal",
    legalName: "Jan Kowalski",
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.taxRegime, "none");
    assert.equal(valid.value.nip, null);
  }
  assert.equal(can("owner", "cases:manage"), true);
  assert.equal(can("owner", "mailbox:manage"), true);
  assert.equal(can("viewer", "cases:read"), true);
  assert.equal(can("viewer", "cases:manage"), false);
  assert.equal(can("agent", "mailbox:manage"), false);
});

test("classification: ZUS letter with evidence and detected dates", () => {
  const result = classifyDocumentText(
    "Zakład Ubezpieczeń Społecznych. Decyzja: zasiłek chorobowy. " +
      "Odwołanie do 2027-01-15, pismo z dnia 14.12.2026.",
  );
  assert.equal(result.category, "zus");
  assert.equal(result.institutionKind, "zus");
  assert.equal(result.confidence, "high");
  assert.ok(result.evidence.length >= 2);
  assert.deepEqual(result.detectedDates, ["2026-12-14", "2027-01-15"]);
});

test("classification: tax office, housing, and honest unknown", () => {
  assert.equal(
    classifyDocumentText("Naczelnik Urzędu Skarbowego wzywa do wyjaśnień PIT-37").category,
    "taxes",
  );
  assert.equal(
    classifyDocumentText("Wypowiedzenie umowy najmu, zwrot kaucji").category,
    "housing",
  );
  const unknown = classifyDocumentText("Zaproszenie na spotkanie w czwartek");
  assert.equal(unknown.category, "other");
  assert.equal(unknown.institution, null);
  assert.equal(unknown.confidence, "low");
  assert.deepEqual(detectDates("termin 3.4.2027 oraz 2027-04-03"), ["2027-04-03"]);
});

test("typed deadlines: predicted is never statutory or escalated", () => {
  assert.match(deadlineKindLabelPl("predicted"), /nie jest terminem ustawowym/);
  const base = { dueDate: "2026-12-20", today: "2026-12-14" };
  assert.equal(
    alertLevelForDeadline({ ...base, kind: "predicted", confirmed: false }),
    "reminder",
  );
  assert.equal(
    alertLevelForDeadline({
      dueDate: "2026-11-01",
      today: "2026-12-14",
      kind: "predicted",
      confirmed: false,
    }),
    "reminder",
    "overdue predicted deadline only reminds to confirm",
  );
  assert.equal(
    alertLevelForDeadline({
      dueDate: "2026-11-01",
      today: "2026-12-14",
      kind: "statutory",
      confirmed: true,
    }),
    "escalation",
  );
  assert.equal(
    alertLevelForDeadline({ ...base, kind: "official", confirmed: true }),
    "reminder",
  );
  assert.equal(
    alertLevelForDeadline({
      dueDate: "2026-12-16",
      today: "2026-12-14",
      kind: "official",
      confirmed: true,
    }),
    "due_soon",
  );
  assert.equal(
    alertLevelForDeadline({
      dueDate: "2027-06-01",
      today: "2026-12-14",
      kind: "statutory",
      confirmed: true,
    }),
    null,
  );
});

test("mailbox channels: only email can actually send today", () => {
  assert.equal(channelCanSend("email"), true);
  assert.equal(channelCanSend("e-delivery"), false);
  assert.equal(channelCanSend("post"), false);
  assert.equal(channelCanSend("manual"), false);
});

test("no old company price remains in UI, API, docs or config", () => {
  const roots = ["src", "docs", "README.md", ".env.example"];
  const offenders: string[] = [];
  const walk = (path: string) => {
    const stat = statSync(path);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) walk(join(path, entry));
      return;
    }
    if (!/\.(ts|tsx|md|example)$/.test(path) && !path.endsWith(".env.example")) {
      return;
    }
    // Superseded price history lives only in the decision registry
    // (seed + decision log) and the dated master audit.
    if (
      path === "src/domain/memory.ts" ||
      path === "docs/knowledge/DECISION_LOG.md" ||
      path === "docs/MASTER_AUDIT.md" ||
      path === "docs/PRODUCTION_PLAN.md" ||
      path === "docs/MASTER_EXCELLENCE_AUDIT.md"
    ) {
      return;
    }
    const text = readFileSync(path, "utf8");
    // The old net company price and its gross must not survive anywhere
    // customer-facing; historical migrations are excluded by root choice.
    if (/699\s*zł|699,00|859,77|SPÓŁKA PRO 699|SPOLKA PRO 699|159\s*zł netto|499\s*zł netto|149\s*zł netto/.test(text)) {
      offenders.push(path);
    }
  };
  for (const root of roots) walk(root);
  assert.deepEqual(offenders, []);
  const company = PLANS.find((p) => p.id === "spolka-pro");
  assert.equal(company?.monthlyGross.minor, 49900);
  assert.equal(company?.priceBasis, "gross");
});
