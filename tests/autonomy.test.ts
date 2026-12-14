import assert from "node:assert/strict";
import test from "node:test";
import {
  autonomyPaused,
  canTransition,
  evaluateMandate,
  executionTokenHash,
  guardianCheck,
  isValidIban,
  issueExecutionToken,
  maskIban,
  packageHash,
  simulateImpact,
  usagePeriod,
  validateMandateInput,
  validatePaymentPackage,
  verifyExecutionToken,
  type Mandate,
} from "../src/domain/autonomy.ts";
import { pcafeOutcomeExperience } from "../src/domain/experiences.ts";
import {
  OPERATOR_TASK_KINDS,
  validateOperatorTaskKind,
} from "../src/domain/operator.ts";
import { can } from "../src/domain/organizations.ts";

const NOW = new Date("2026-12-14T10:00:00Z"); // Monday 11:00 Warsaw
const ENABLED = { enabled: true, pausedUntil: null, pauseReason: null };

function mandate(overrides: Partial<Mandate> = {}): Mandate {
  return {
    id: "m1",
    name: "Księgowanie rutynowe",
    actions: ["post-proposal"],
    singleLimitMinor: 500_000,
    monthlyLimitMinor: 5_000_000,
    counterpartyAllow: [],
    counterpartyDeny: [],
    window: { fromHour: 6, toHour: 22, days: [] },
    minConfidence: 0.8,
    validFrom: "2026-12-01T00:00:00.000Z",
    validTo: null,
    status: "active",
    suspendReason: null,
    ...overrides,
  };
}

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    action: "post-proposal" as const,
    amountMinor: 100_000,
    counterpartyNip: "5261040828",
    confidence: 0.95,
    monthlyUsedMinor: 0,
    now: NOW,
    ...overrides,
  };
}

test("mandate validation rejects forbidden actions and bad limits", () => {
  const forbidden = validateMandateInput({
    name: "Płatności",
    actions: ["execute-payment"],
    singleLimitMinor: 1000,
    monthlyLimitMinor: 10000,
  });
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.match(forbidden.errors.actions, /nigdy nie może być autonomiczna/);

  const badLimits = validateMandateInput({
    name: "Test",
    actions: ["post-proposal"],
    singleLimitMinor: 10000,
    monthlyLimitMinor: 1000,
  });
  assert.equal(badLimits.ok, false);

  const ok = validateMandateInput({
    name: "Księgowanie",
    actions: ["post-proposal", "send-invoice-ksef"],
    singleLimitMinor: 500000,
    monthlyLimitMinor: 5000000,
    counterpartyAllow: ["526-104-08-28"],
    window: { fromHour: 6, toHour: 22, days: [1, 2, 3, 4, 5] },
    minConfidence: 0.85,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.value.counterpartyAllow, ["5261040828"]);
});

test("mandate evaluation: auto inside limits, human over limit, blocked when revoked/denied/kill switch", () => {
  assert.equal(evaluateMandate(mandate(), ENABLED, ctx()).decision, "auto");

  const overSingle = evaluateMandate(
    mandate(),
    ENABLED,
    ctx({ amountMinor: 600_000 }),
  );
  assert.equal(overSingle.decision, "human");
  assert.match(overSingle.reasons.join(" "), /limit pojedynczy/);

  const overMonthly = evaluateMandate(
    mandate(),
    ENABLED,
    ctx({ monthlyUsedMinor: 4_950_000 }),
  );
  assert.equal(overMonthly.decision, "human");
  assert.match(overMonthly.reasons.join(" "), /limit miesięczny/);

  const lowConfidence = evaluateMandate(
    mandate(),
    ENABLED,
    ctx({ confidence: 0.5 }),
  );
  assert.equal(lowConfidence.decision, "human");

  const night = evaluateMandate(
    mandate(),
    ENABLED,
    ctx({ now: new Date("2026-12-14T02:00:00Z") }),
  );
  assert.equal(night.decision, "human");

  assert.equal(
    evaluateMandate(mandate({ status: "revoked" }), ENABLED, ctx()).decision,
    "blocked",
  );
  assert.equal(
    evaluateMandate(
      mandate({ counterpartyDeny: ["5261040828"] }),
      ENABLED,
      ctx(),
    ).decision,
    "blocked",
  );
  assert.equal(
    evaluateMandate(
      mandate(),
      { enabled: false, pausedUntil: null, pauseReason: null },
      ctx(),
    ).decision,
    "blocked",
  );
  assert.equal(
    evaluateMandate(mandate(), ENABLED, ctx({ action: "send-invoice-ksef" }))
      .decision,
    "blocked",
  );
  // Payment packages are never auto-approved.
  assert.equal(
    evaluateMandate(
      mandate({ actions: ["prepare-payment-package"] }),
      ENABLED,
      ctx({ action: "prepare-payment-package" }),
    ).decision,
    "human",
  );
});

test("kill switch pause window", () => {
  assert.equal(autonomyPaused(ENABLED, NOW).paused, false);
  assert.equal(
    autonomyPaused(
      { enabled: true, pausedUntil: "2026-12-15T00:00:00Z", pauseReason: "audyt" },
      NOW,
    ).paused,
    true,
  );
  assert.equal(
    autonomyPaused(
      { enabled: true, pausedUntil: "2026-12-13T00:00:00Z", pauseReason: null },
      NOW,
    ).paused,
    false,
  );
});

test("execution token: one-time, TTL, bound to package hash", () => {
  const pkg = { action: "post-proposal", amountMinor: 1000 };
  const hash = packageHash(pkg);
  assert.equal(hash, packageHash({ amountMinor: 1000, action: "post-proposal" }));
  const issued = issueExecutionToken(hash, NOW);
  assert.equal(
    verifyExecutionToken({
      token: issued.token,
      pkgHash: hash,
      storedHash: issued.tokenHash,
      expiresAt: issued.expiresAt,
      usedAt: null,
      now: NOW,
    }).ok,
    true,
  );
  // Changed parameter -> different package hash -> token invalid.
  const changed = packageHash({ action: "post-proposal", amountMinor: 2000 });
  assert.equal(
    verifyExecutionToken({
      token: issued.token,
      pkgHash: changed,
      storedHash: issued.tokenHash,
      expiresAt: issued.expiresAt,
      usedAt: null,
      now: NOW,
    }).ok,
    false,
  );
  // Used token rejected.
  assert.equal(
    verifyExecutionToken({
      token: issued.token,
      pkgHash: hash,
      storedHash: issued.tokenHash,
      expiresAt: issued.expiresAt,
      usedAt: NOW.toISOString(),
      now: NOW,
    }).ok,
    false,
  );
  // Expired token rejected (TTL 5 min).
  assert.equal(
    verifyExecutionToken({
      token: issued.token,
      pkgHash: hash,
      storedHash: issued.tokenHash,
      expiresAt: issued.expiresAt,
      usedAt: null,
      now: new Date(NOW.getTime() + 6 * 60 * 1000),
    }).ok,
    false,
  );
  assert.equal(
    executionTokenHash(issued.token, hash),
    issued.tokenHash,
  );
});

test("GUARDIAN blocks duplicates, done subjects, missing evidence, firewall", () => {
  const base = {
    action: "post-proposal" as const,
    amountMinor: 1000,
    confidence: 0.95,
    evidenceCount: 1,
    evidenceComplete: true,
    duplicateActiveOperation: false,
    subjectAlreadyDone: false,
    grantFirewallViolation: false,
    freeCashMinor: 1_000_000,
    mandateDecision: "auto" as const,
    integrationConfigured: null,
  };
  assert.equal(guardianCheck(base).verdict, "pass");
  assert.equal(
    guardianCheck({ ...base, duplicateActiveOperation: true }).verdict,
    "block",
  );
  assert.equal(
    guardianCheck({ ...base, subjectAlreadyDone: true }).verdict,
    "block",
  );
  assert.equal(guardianCheck({ ...base, evidenceCount: 0 }).verdict, "block");
  assert.equal(
    guardianCheck({ ...base, grantFirewallViolation: true }).verdict,
    "block",
  );
  assert.equal(
    guardianCheck({ ...base, integrationConfigured: false }).verdict,
    "block",
  );
  assert.equal(guardianCheck({ ...base, confidence: 0.3 }).verdict, "warn");
});

test("simulation: booking moves no cash, payment package would", () => {
  const booking = simulateImpact({
    action: "post-proposal",
    amountMinor: 100_000,
    freeCashMinor: 500_000,
    proposalSourceType: "purchase-invoice",
  });
  assert.equal(booking.cashDeltaMinor, 0);
  assert.equal(booking.payablesDeltaMinor, 100_000);
  assert.equal(booking.freeCashAfterMinor, 500_000);

  const payment = simulateImpact({
    action: "prepare-payment-package",
    amountMinor: 100_000,
    freeCashMinor: 500_000,
  });
  assert.equal(payment.cashDeltaMinor, -100_000);
  assert.equal(payment.freeCashAfterMinor, 400_000);
  assert.match(payment.notes.join(" "), /nie wykonuje/);
});

test("payment package IBAN validation and masking", () => {
  assert.equal(isValidIban("PL61 1090 1014 0000 0712 1981 2874"), true);
  assert.equal(isValidIban("PL61 1090 1014 0000 0712 1981 2875"), false);
  assert.match(maskIban("PL61109010140000071219812874"), /^PL61 •••• •••• 2874$/);
  const ok = validatePaymentPackage({
    recipientName: "Dostawca Sp. z o.o.",
    iban: "PL61 1090 1014 0000 0712 1981 2874",
    amountMinor: 12345,
    title: "Zapłata za FV/2026/1",
  });
  assert.equal(ok.ok, true);
  const bad = validatePaymentPackage({
    recipientName: "X",
    iban: "PL00",
    amountMinor: -1,
    title: "",
  });
  assert.equal(bad.ok, false);
});

test("PCAFE state transitions and usage period", () => {
  assert.equal(canTransition("planned", "checked"), true);
  assert.equal(canTransition("awaiting_approval", "approved"), true);
  assert.equal(canTransition("approved", "executing"), true);
  assert.equal(canTransition("executing", "needs_reconciliation"), true);
  assert.equal(canTransition("evaluated", "executing"), false);
  assert.equal(canTransition("rejected", "approved"), false);
  assert.equal(canTransition("blocked", "planned"), true);
  assert.equal(canTransition("blocked", "approved"), false);
  assert.equal(canTransition("blocked", "executing"), false);
  assert.equal(usagePeriod(new Date("2026-12-31T23:30:00Z")), "2027-01");
});

test("operator accepts pcafe-execute, still rejects direct payment", () => {
  assert.ok(OPERATOR_TASK_KINDS.includes("pcafe-execute"));
  assert.equal(validateOperatorTaskKind("pcafe-execute").ok, true);
  const payment = validateOperatorTaskKind("execute-payment");
  assert.equal(payment.ok, false);
  if (!payment.ok) assert.match(payment.error, /PCAFE/);
});

test("permissions: only owner manages autonomy", () => {
  assert.equal(can("owner", "autonomy:manage"), true);
  assert.equal(can("admin", "autonomy:manage"), false);
  assert.equal(can("accountant", "autonomy:manage"), false);
  assert.equal(can("viewer", "autonomy:read"), true);
  assert.equal(can("agent", "autonomy:manage"), false);
});

test("pcafe outcome experience is verified and bounded", () => {
  const exp = pcafeOutcomeExperience({
    operationId: "op1",
    action: "post-proposal",
    status: "evaluated",
    approvalMode: "auto",
    amountMinor: 1000,
    mandateName: "Księgowanie",
    error: null,
  });
  assert.equal(exp.kind, "pcafe_outcome");
  assert.equal(exp.outcome, "confirmed");
  assert.equal(exp.verificationStatus, "verified");
  const failed = pcafeOutcomeExperience({
    operationId: "op2",
    action: "send-invoice-ksef",
    status: "needs_reconciliation",
    approvalMode: "auto",
    amountMinor: 1000,
    mandateName: "KSeF",
    error: "timeout",
  });
  assert.equal(failed.outcome, "partial");
});
