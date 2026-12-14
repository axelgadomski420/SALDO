import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { appendAuditEvent, verifyAuditChain } from "../src/domain/audit.ts";
import { validateJournalEntry } from "../src/domain/ledger.ts";
import { add, money } from "../src/domain/money.ts";
import { can } from "../src/domain/organizations.ts";
import { PLANS, planById } from "../src/domain/pricing.ts";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

test("pricing is exactly the owner price list 3.0: PRIVATE 99, JDG 149, COMPANY 499, FOUNDATION 499 gross", () => {
  assert.deepEqual(
    PLANS.map((p) => [
      p.name,
      p.priceBasis,
      p.monthlyPrice.minor,
      p.monthlyNet.minor,
      p.monthlyVat.minor,
      p.monthlyGross.minor,
    ]),
    [
      ["SALDO PRIVATE", "gross", 9900, 8049, 1851, 9900],
      ["SALDO JDG", "gross", 14900, 12114, 2786, 14900],
      ["SALDO COMPANY", "gross", 49900, 40569, 9331, 49900],
      ["SALDO FOUNDATION", "gross", 49900, 40569, 9331, 49900],
    ],
  );
  assert.equal(planById("personal-pro").monthlyGross.minor, 9900);
  assert.deepEqual(PLANS.map((p) => p.profile), ["PRIVATE", "JDG", "COMPANY", "FOUNDATION"]);
  assert.equal(planById("spolka-pro").monthlyGross.minor, 49900);
});

test("money rejects floats and currency mixing", () => {
  assert.throws(() => money(10.5));
  assert.throws(() => add(money(100, "PLN"), money(100, "EUR")));
  assert.equal(add(money(15900), money(100)).minor, 16000);
});

test("agents hold no standing payment or autonomy rights", () => {
  assert.equal(can("agent", "payments:execute"), false);
  assert.equal(can("agent", "autonomy:manage"), false);
  assert.equal(can("owner", "autonomy:manage"), true);
  assert.equal(can("viewer", "ledger:post"), false);
});

const balanced = {
  organizationId: "org-1",
  period: "2026-12",
  description: "Faktura zakupu",
  currency: "PLN" as const,
  evidenceIds: ["ev-1"],
  lines: [
    { accountCode: "401", debitMinor: 12300, creditMinor: 0 },
    { accountCode: "202", debitMinor: 0, creditMinor: 12300 },
  ],
};

test("balanced entry in an open period validates", () => {
  const result = validateJournalEntry(balanced, new Set(["2026-12"]));
  assert.equal(result.ok, true);
});

test("unbalanced, closed-period and evidenceless entries are rejected", () => {
  const unbalanced = {
    ...balanced,
    lines: [
      { accountCode: "401", debitMinor: 12300, creditMinor: 0 },
      { accountCode: "202", debitMinor: 0, creditMinor: 12000 },
    ],
  };
  assert.equal(validateJournalEntry(unbalanced, new Set(["2026-12"])).ok, false);
  assert.equal(validateJournalEntry(balanced, new Set(["2026-11"])).ok, false);
  assert.equal(
    validateJournalEntry({ ...balanced, evidenceIds: [] }, new Set(["2026-12"])).ok,
    false,
  );
});

test("audit chain verifies and detects tampering", () => {
  const first = appendAuditEvent(
    [],
    {
      organizationId: "org-1",
      actor: "user-1",
      action: "organization.created",
      subject: "org-1",
      occurredAt: "2026-12-12T18:00:00Z",
    },
    sha256,
  );
  const second = appendAuditEvent(
    [first],
    {
      organizationId: "org-1",
      actor: "agent-accountant",
      action: "journal.proposed",
      subject: "entry-1",
      occurredAt: "2026-12-12T18:01:00Z",
    },
    sha256,
  );
  assert.equal(verifyAuditChain([first, second], sha256), true);
  assert.equal(
    verifyAuditChain([first, { ...second, action: "journal.posted" }], sha256),
    false,
  );
});
