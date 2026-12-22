import assert from "node:assert/strict";
import test from "node:test";

import {
  AI_RESERVATION_TTL_MS,
  ContractTimeoutError,
  avUploadDecision,
  checkWithReservations,
  decideReap,
  parseClamAvResponse,
  runWithContract,
} from "../src/domain/runtime-guards.ts";
import {
  activationChecklist,
  breachDeadline,
  breachState,
  isoWeekStart,
  monthCloseChecklist,
  weeklyValueReport,
} from "../src/domain/operations.ts";
import { buildAgentContracts } from "../src/domain/brain.ts";
import { AGENTS } from "../src/domain/agents.ts";
import { payrollParams, payrollYears } from "../src/domain/payroll.ts";
import { PERSONAL_PIT_PARAMS } from "../src/domain/personal-tax.ts";
import {
  ANNOUNCED_2027,
  healthMinimumMinor,
  taxYearRules,
} from "../src/domain/tax/rules.ts";
import { securityHeaders } from "../src/server/security/headers.ts";

/* ------------------------------- F-03 ------------------------------- */

test("F-03: rezerwacja budżetu AI blokuje przekroczenie przy współbieżności", () => {
  const base = {
    monthlyLimitMicroUsd: 5_000_000,
    monthSpentMicroUsd: 4_000_000,
  };
  // Without the reservation the second call would still pass the old
  // post-hoc gate (4.0M + 0.8M <= 5.0M) — with 0.8M reserved it must not.
  const first = checkWithReservations({
    ...base,
    activeReservedMicroUsd: 0,
    estimateMicroUsd: 800_000,
  });
  assert.equal(first.ok, true);
  const second = checkWithReservations({
    ...base,
    activeReservedMicroUsd: 800_000,
    estimateMicroUsd: 800_000,
  });
  assert.equal(second.ok, false);
  assert.equal(second.projectedMicroUsd, 5_600_000);
  assert.ok(AI_RESERVATION_TTL_MS > 0);
  // Unlimited budget never blocks.
  assert.equal(
    checkWithReservations({
      monthlyLimitMicroUsd: null,
      monthSpentMicroUsd: 10 ** 12,
      activeReservedMicroUsd: 10 ** 12,
      estimateMicroUsd: 10 ** 12,
    }).ok,
    true,
  );
});

/* ------------------------------- F-05 ------------------------------- */

function contractWith(timeoutMs: number, maxAttempts: number) {
  const contract = buildAgentContracts(AGENTS).find((c) => c.agentId === "tax")!;
  return { ...contract, timeoutMs, retry: { maxAttempts, backoffMs: 1 } };
}

test("F-05: kontrakt egzekwuje timeout — jawny błąd po próbach, nie wiszenie", async () => {
  const contract = contractWith(20, 2);
  await assert.rejects(
    runWithContract(contract, () => new Promise(() => undefined)),
    (error: unknown) =>
      error instanceof ContractTimeoutError && error.attempts === 2,
  );
});

test("F-05: retry kontraktu ponawia po błędzie i zwraca wynik", async () => {
  const contract = contractWith(1_000, 3);
  let calls = 0;
  const outcome = await runWithContract(contract, () => {
    calls += 1;
    if (calls < 3) throw new Error("chwilowy błąd");
    return "ok";
  });
  assert.equal(outcome.value, "ok");
  assert.equal(outcome.attempts, 3);
});

/* ------------------------------- F-18 ------------------------------- */

test("F-18: reaper — requeue przy próbach, dead-letter po wyczerpaniu", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const claimedAt = "2026-12-14T11:00:00Z"; // 60 min > 15 min lease
  assert.equal(
    decideReap({ status: "running", claimedAt, attempts: 1, maxAttempts: 3, now }).action,
    "requeue",
  );
  assert.equal(
    decideReap({ status: "running", claimedAt, attempts: 3, maxAttempts: 3, now }).action,
    "dead-letter",
  );
  assert.equal(
    decideReap({
      status: "running",
      claimedAt: "2026-12-14T11:59:00Z",
      attempts: 1,
      maxAttempts: 3,
      now,
    }).action,
    "leave",
  );
  assert.equal(
    decideReap({ status: "queued", claimedAt, attempts: 1, maxAttempts: 3, now }).action,
    "leave",
  );
});

/* ------------------------------ SEC-06 ------------------------------ */

test("SEC-06: parser ClamAV i polityka uploadu", () => {
  assert.equal(parseClamAvResponse("stream: OK").status, "clean");
  const infected = parseClamAvResponse("stream: Eicar-Test-Signature FOUND");
  assert.equal(infected.status, "infected");
  assert.equal(infected.detail, "Eicar-Test-Signature");
  assert.equal(parseClamAvResponse("garbage").status, "error");

  // Infected is always quarantined, whatever the policy.
  assert.equal(
    avUploadDecision({ scanStatus: "infected", unscannedPolicy: "accept_flagged" }).store,
    false,
  );
  // No scanner + block policy = reject; accept_flagged stores flagged.
  assert.equal(
    avUploadDecision({ scanStatus: "not_configured", unscannedPolicy: "block" }).store,
    false,
  );
  const flagged = avUploadDecision({
    scanStatus: "not_configured",
    unscannedPolicy: "accept_flagged",
  });
  assert.equal(flagged.store, true);
  assert.equal(flagged.documentAvStatus, "accepted_unscanned");
  assert.equal(
    avUploadDecision({ scanStatus: "clean", unscannedPolicy: "block" }).documentAvStatus,
    "clean",
  );
});

/* --------------------------- breach register --------------------------- */

test("RODO: termin 72 h i przekroczenie dla otwartych incydentów", () => {
  const detected = new Date("2026-12-10T10:00:00Z");
  assert.equal(
    breachDeadline(detected).toISOString(),
    "2026-12-13T10:00:00.000Z",
  );
  const open = breachState({
    status: "assessing",
    deadlineAt: breachDeadline(detected),
    now: new Date("2026-12-14T10:00:00Z"),
  });
  assert.equal(open.overdue, true);
  const closed = breachState({
    status: "notified",
    deadlineAt: breachDeadline(detected),
    now: new Date("2026-12-14T10:00:00Z"),
  });
  assert.equal(closed.overdue, false);
});

/* ----------------------------- month close ----------------------------- */

test("month-close: gotowość tylko przy wszystkich punktach spełnionych; null = nieznane", () => {
  const ready = monthCloseChecklist({
    periodLabel: "2026-11",
    unpostedProposals: 0,
    unconfirmedExtractions: 0,
    unmatchedBankTransactions: 0,
    overdueObligations: 0,
    openCases: 0,
    periodClosed: true,
  });
  assert.equal(ready.readyToClose, true);
  const unknown = monthCloseChecklist({
    periodLabel: "2026-11",
    unpostedProposals: null,
    unconfirmedExtractions: 0,
    unmatchedBankTransactions: 0,
    overdueObligations: 0,
    openCases: 0,
    periodClosed: false,
  });
  assert.equal(unknown.readyToClose, false);
  assert.equal(unknown.items[0].done, null);
});

/* ------------------------- weekly report / activation ------------------------- */

test("raport tygodniowy: nagłówek z prawdziwych liczb, bez wymyślonych terminów", () => {
  const report = weeklyValueReport({
    weekStart: "2026-12-07",
    tasksCompleted: 3,
    findingsNew: 2,
    findingsResolved: 1,
    documentsProcessed: 5,
    deadlinesMet: null,
    deadlinesMissed: null,
    aiCalls: 0,
    aiCostMicroUsd: 0,
  });
  assert.ok(report.headlinePl.includes("3 zadań"));
  assert.ok(!report.headlinePl.includes("terminy:"));
  assert.equal(isoWeekStart(new Date("2026-12-14T09:00:00Z")), "2026-12-14");
  assert.equal(isoWeekStart(new Date("2026-12-20T09:00:00Z")), "2026-12-14");
});

test("aktywacja: kroki zależne od profilu i procent z rzeczywistego stanu", () => {
  const state = {
    hasCounterparty: true,
    hasDocument: true,
    hasBankConnection: false,
    billingActive: true,
    hasTeamMember: false,
    hasContract: false,
    hasGrantProject: false,
  };
  const jdg = activationChecklist("JDG", state);
  const foundation = activationChecklist("FOUNDATION", state);
  assert.ok(jdg.items.some((i) => i.id === "contract"));
  assert.ok(foundation.items.some((i) => i.id === "grant"));
  assert.ok(!foundation.items.some((i) => i.id === "contract"));
  assert.ok(jdg.percent > 0 && jdg.percent < 100);
});

/* ------------------------------- F-15 / 2027 ------------------------------- */

test("F-15: parametry 2027 tylko z ogłoszonych źródeł; brak ekstrapolacji reguł rocznych", () => {
  const payroll = payrollParams(2027);
  assert.ok(payroll);
  assert.equal(payroll.minimumWageMinor, 495_000);
  assert.equal(payroll.minimumHourlyMinor, 3_230);
  assert.equal(payroll.contributionCapMinor, 30_099_000);
  assert.ok(payrollYears().includes(2027));
  assert.equal(ANNOUNCED_2027.fullSocialBaseMinor, 601_980);
  assert.equal(ANNOUNCED_2027.preferentialSocialBaseMinor, 148_500);
  // Health minimum: Jan 2027 closes the 2026 contribution year
  // (432,54), from Feb 2027 the announced 445,50 applies.
  assert.equal(healthMinimumMinor("2027-01"), 432_54);
  assert.equal(healthMinimumMinor("2027-02"), 445_50);
  assert.equal(healthMinimumMinor("2028-02"), null);
  // Annual rule set for 2027 registered on 2026-12-22, after the EUR
  // limits were verified (NBP 4,3770 zł of 1.10.2026) and the
  // presidential veto of 27.11.2026 kept PIT/CIT/ryczałt rates
  // unchanged. The two parameters still unannounced (ryczałt health
  // amounts; CIT 9% current-year revenue limit) stay explicit nulls
  // — no extrapolation of the 2026 values.
  const rules2027 = taxYearRules(2027);
  assert.ok(rules2027);
  assert.equal(rules2027.zus.fullSocialBaseMinor, 601_980);
  assert.equal(rules2027.cit.smallTaxpayerPreviousYearLimitMinor, 8_754_000_00);
  assert.equal(rules2027.zus.health.ryczaltTierAmountsMinor, null);
  assert.equal(rules2027.cit.reducedRateRevenueLimitMinor, null);
  assert.equal(taxYearRules(2028), null);
  // Personal PIT 2027: IKZE caps derived from the announced projected
  // average wage (1.2x / 1.8x of 10 033 zł).
  assert.equal(PERSONAL_PIT_PARAMS[2027]?.ikzeCapMinor, 1_203_960);
  assert.equal(PERSONAL_PIT_PARAMS[2027]?.ikzeSelfEmployedCapMinor, 1_805_940);
});

/* ------------------------------ retention ------------------------------ */

test("retencja: akcje admina — dry-run bez wymogów, execute tylko z potwierdzeniem i powodem", async () => {
  const { validateAdminAction } = await import("../src/domain/admin.ts");
  assert.equal(validateAdminAction({ action: "retention-dry-run" }).ok, true);
  assert.equal(validateAdminAction({ action: "retention-execute" }).ok, false);
  assert.equal(
    validateAdminAction({
      action: "retention-execute",
      confirm: true,
      reason: "comiesięczne czyszczenie retencyjne",
    }).ok,
    true,
  );
});

/* --------------------------------- CSP --------------------------------- */

test("CSP: nonce usuwa 'unsafe-inline' ze script-src w produkcji", () => {
  const withNonce = securityHeaders({
    isHttps: true,
    isDev: false,
    nonce: "abc123",
  });
  assert.ok(
    withNonce["Content-Security-Policy"].includes(
      "script-src 'self' 'nonce-abc123' 'strict-dynamic'",
    ),
  );
  const without = securityHeaders({ isHttps: false, isDev: false });
  assert.ok(
    without["Content-Security-Policy"].includes("script-src 'self' 'unsafe-inline'"),
  );
});
