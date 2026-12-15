import assert from "node:assert/strict";
import { register } from "node:module";
import { after, before, test } from "node:test";

import { Pool } from "pg";

/**
 * TEST-01 (MASTER_EXCELLENCE_AUDIT): service-layer integration tests.
 *
 * Before TEST-01 the DB-backed services in src/server were covered only
 * by the monolithic HTTP e2e (tests/integration/e2e.mjs) — no test called
 * a service function directly. This suite calls the services against a
 * real, migrated PostgreSQL database and asserts grosz-exact results,
 * validation errors, tenant isolation, duplicates and idempotency at the
 * service boundary (the layer routes delegate to).
 *
 * The suite is SKIPPED unless SALDO_SERVICE_TEST_DATABASE_URL points to
 * a migrated test database, so the default `npm test` run (no database)
 * stays green and honest about what it did not run:
 *
 *   DATABASE_URL=... npm run db:migrate   # or any migrated Postgres
 *   SALDO_SERVICE_TEST_DATABASE_URL=postgres://... \
 *     node --experimental-transform-types --test tests/services-db.test.ts
 *
 * (see docs/TEST_COVERAGE.md). The alias loader below is required
 * because services import through the "@/..." tsconfig alias.
 */
register("./helpers/ts-path-alias.mjs", import.meta.url);

const DB_URL = process.env.SALDO_SERVICE_TEST_DATABASE_URL;
const skipReason = DB_URL
  ? false
  : "SALDO_SERVICE_TEST_DATABASE_URL unset — service DB tests skipped (see docs/TEST_COVERAGE.md)";
const opts = { skip: skipReason as string | false };

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyService = Record<string, any>;

let pool: Pool;
let household: AnyService;
let projects: AnyService;
let controlling: AnyService;
let governance: AnyService;
let operator: AnyService;
let billing: AnyService;
let privacy: AnyService;
let payroll: AnyService;
let taxService: AnyService;
let signSms: AnyService;
let scheduler: AnyService;
let accounting: AnyService;
let banking: AnyService;
let ksefSync: AnyService;
let casesService: AnyService;
let crm: AnyService;
let pfron: AnyService;
let mainstream: AnyService;
let lifecycle: AnyService;
let commandSvc: AnyService;
let notificationsSvc: AnyService;
let teamSvc: AnyService;
let officePackageSvc: AnyService;

const runId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
let userId: string;
let personalOrg: string;
let companyOrg: string;
let otherOrg: string;

async function makeOrg(
  kind: string,
  taxRegime: string,
  legalName: string,
  nip: string | null = null,
): Promise<string> {
  const { rows } = await pool.query(
    `insert into organizations (kind, tax_regime, legal_name, nip, address_line1)
     values ($1::organization_kind, $2::tax_regime, $3, $4, 'ul. Testowa 1')
     returning id`,
    [kind, taxRegime, legalName, nip],
  );
  return rows[0].id as string;
}

before(async () => {
  if (!DB_URL) return;
  pool = new Pool({ connectionString: DB_URL });
  household = (await import("../src/server/household/service.ts")) as AnyService;
  projects = (await import("../src/server/projects/service.ts")) as AnyService;
  controlling = (await import("../src/server/controlling/service.ts")) as AnyService;
  governance = (await import("../src/server/governance/service.ts")) as AnyService;
  operator = (await import("../src/server/operator/service.ts")) as AnyService;
  billing = (await import("../src/server/billing/service.ts")) as AnyService;
  privacy = (await import("../src/server/privacy/service.ts")) as AnyService;
  payroll = (await import("../src/server/payroll/service.ts")) as AnyService;
  taxService = (await import("../src/server/tax/service.ts")) as AnyService;
  signSms = (await import("../src/server/sign-sms/service.ts")) as AnyService;
  scheduler = (await import("../src/server/scheduler/service.ts")) as AnyService;
  accounting = (await import("../src/server/accounting/service.ts")) as AnyService;
  banking = (await import("../src/server/banking/service.ts")) as AnyService;
  ksefSync = (await import("../src/server/ksef/sync.ts")) as AnyService;
  casesService = (await import("../src/server/cases/service.ts")) as AnyService;
  crm = (await import("../src/server/crm/service.ts")) as AnyService;
  pfron = (await import("../src/server/pfron/service.ts")) as AnyService;
  mainstream = (await import("../src/server/mainstream/service.ts")) as AnyService;
  lifecycle = (await import("../src/server/lifecycle/service.ts")) as AnyService;
  commandSvc = (await import("../src/server/command/service.ts")) as AnyService;
  notificationsSvc = (await import("../src/server/notifications/service.ts")) as AnyService;
  teamSvc = (await import("../src/server/team/service.ts")) as AnyService;
  officePackageSvc = (await import("../src/server/officePackage/service.ts")) as AnyService;

  const { rows } = await pool.query(
    `insert into users (email, display_name, password_hash, email_verified_at)
     values ($1, 'TEST-01 Service Tester', 'scrypt$test-only', now())
     returning id`,
    [`test01-${runId}@example.invalid`],
  );
  userId = rows[0].id as string;
  personalOrg = await makeOrg("personal", "kpir", "TEST-01 Osoba Prywatna");
  companyOrg = await makeOrg("company", "full-accounting", "TEST-01 Sp. z o.o.", "5261040828");
  otherOrg = await makeOrg("company", "full-accounting", "TEST-01 Inna Sp. z o.o.", "5252642433");
  for (const orgId of [personalOrg, companyOrg, otherOrg]) {
    await pool.query(
      `insert into memberships (organization_id, user_id, role)
       values ($1, $2, 'owner')`,
      [orgId, userId],
    );
  }
});

after(async () => {
  if (pool) await pool.end();
});

async function rejectsWithStatus(
  promise: Promise<unknown>,
  status: number,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    const actual = (error as { status?: number }).status;
    assert.equal(actual, status, `expected status ${status}, got ${actual}: ${String(error)}`);
    return true;
  });
}

/* ------------------------------ HOUSEHOLD ------------------------------ */

test("services/household: plan vs wykonanie co do grosza + walidacje", opts, async () => {
  const month = "2026-12";
  await household.setBudgetPlan(pool, {
    organizationId: personalOrg, actorUserId: userId, month,
    category: "food", plannedMinor: 200_000,
  });
  await household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "income",
    category: "income", amountMinor: 850_000, entryDate: "2026-12-05",
    title: "Wynagrodzenie", documentId: null,
  });
  await household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "expense",
    category: "food", amountMinor: 123_456, entryDate: "2026-12-06",
    title: "Zakupy spożywcze", documentId: null,
  });
  const view = await household.getHousehold(pool, personalOrg, month, "2026-12-14");
  const food = view.summary.categories.find((r: AnyService) => r.category === "food");
  assert.equal(food.plannedMinor, 200_000);
  assert.equal(food.actualMinor, 123_456);
  assert.equal(view.summary.incomeActualMinor, 850_000);

  // Błędne dane: nieznana kategoria, ujemna kwota, wydatek jako dochód.
  await rejectsWithStatus(household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "expense",
    category: "nie-ma-takiej", amountMinor: 100, entryDate: "2026-12-06",
    title: "X", documentId: null,
  }), 400);
  await rejectsWithStatus(household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "expense",
    category: "food", amountMinor: -5, entryDate: "2026-12-06",
    title: "X", documentId: null,
  }), 400);
  await rejectsWithStatus(household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "expense",
    category: "income", amountMinor: 100, entryDate: "2026-12-06",
    title: "X", documentId: null,
  }), 400);
  // Dokument dowodowy innej organizacji nie istnieje dla tego tenanta.
  await rejectsWithStatus(household.addHouseholdEntry(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "expense",
    category: "food", amountMinor: 100, entryDate: "2026-12-06",
    title: "X", documentId: "00000000-0000-0000-0000-000000000000",
  }), 404);
});

test("services/household: duplikat rachunku 409, opłacenie tworzy wydatek i przesuwa termin, tenant 404", opts, async () => {
  const bill = await household.addBill(pool, {
    organizationId: personalOrg, actorUserId: userId, title: "Energia",
    payee: "TEST Dystrybucja", category: "utilities", amountMinor: 31_000,
    nextDueDate: "2026-12-20", recurrence: "monthly",
  });
  await rejectsWithStatus(household.addBill(pool, {
    organizationId: personalOrg, actorUserId: userId, title: "Energia",
    payee: "TEST Dystrybucja", category: "utilities", amountMinor: 31_000,
    nextDueDate: "2026-12-20", recurrence: "monthly",
  }), 409);
  // Tenant isolation: cudza organizacja nie widzi rachunku.
  await rejectsWithStatus(household.payBill(pool, {
    organizationId: otherOrg, actorUserId: userId, billId: bill.id,
    paidDate: "2026-12-19",
  }), 404);
  const paid = await household.payBill(pool, {
    organizationId: personalOrg, actorUserId: userId, billId: bill.id,
    paidDate: "2026-12-19",
  });
  assert.equal(paid.bill.nextDueDate, "2027-01-20");
  assert.equal(paid.entry.amountMinor, 31_000);
  const { rows } = await pool.query(
    `select count(*)::int as n from household_entries
      where organization_id = $1 and title = 'Energia' and amount_minor = 31000`,
    [personalOrg],
  );
  assert.equal(rows[0].n, 1);
});

test("services/household: subskrypcja koszt roczny i cel oszczędnościowy", opts, async () => {
  const sub = await household.addSubscription(pool, {
    organizationId: personalOrg, actorUserId: userId, name: "TEST Streaming",
    amountMinor: 4_999, period: "monthly", nextRenewalDate: "2026-12-28",
  });
  assert.equal(sub.yearlyCostMinor, 4_999 * 12);
  const goal = await household.addGoal(pool, {
    organizationId: personalOrg, actorUserId: userId, name: "Fundusz awaryjny",
    kind: "emergency", targetMinor: 1_200_000, currentMinor: 0,
    deadline: "2027-06-30",
  });
  const afterContribution = await household.contributeGoal(pool, {
    organizationId: personalOrg, actorUserId: userId, goalId: goal.id,
    amountMinor: 300_000,
  });
  assert.equal(afterContribution.currentMinor, 300_000);
});

/* ------------------------------ PROJECTS ------------------------------- */

test("services/projects: walidacje projektu i czasu, tenant 404", opts, async () => {
  await rejectsWithStatus(projects.createProject(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "X",
    code: null, counterpartyId: null, costCenterId: null, grantProjectId: null,
    status: "active", startDate: null, endDate: null, budgetMinutes: null,
    budgetCostMinor: null, defaultBillableRateMinor: null,
    defaultCostRateMinor: null, alertThresholdBps: null, description: null,
  }), 422);
  await rejectsWithStatus(projects.createProject(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "Projekt zakres",
    code: null, counterpartyId: null, costCenterId: null, grantProjectId: null,
    status: "nieznany", startDate: null, endDate: null, budgetMinutes: null,
    budgetCostMinor: null, defaultBillableRateMinor: null,
    defaultCostRateMinor: null, alertThresholdBps: null, description: null,
  }), 422);
  await rejectsWithStatus(projects.createProject(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "Projekt daty",
    code: null, counterpartyId: null, costCenterId: null, grantProjectId: null,
    status: "active", startDate: "2026-12-10", endDate: "2026-12-01",
    budgetMinutes: null, budgetCostMinor: null, defaultBillableRateMinor: null,
    defaultCostRateMinor: null, alertThresholdBps: null, description: null,
  }), 422);
  const project = await projects.createProject(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "Projekt TEST-01",
    code: "T01", counterpartyId: null, costCenterId: null, grantProjectId: null,
    status: "active", startDate: "2026-12-01", endDate: null,
    budgetMinutes: 600, budgetCostMinor: 100_000,
    defaultBillableRateMinor: 15_000, defaultCostRateMinor: 8_000,
    alertThresholdBps: null, description: null,
  });
  // Czas w cudzej organizacji: projekt nie istnieje dla tego tenanta.
  await rejectsWithStatus(projects.addTimeEntry(pool, {
    organizationId: otherOrg, actorUserId: userId, projectId: project.id,
    taskId: null, employeeId: null, entryDate: "2026-12-10", minutes: 60,
    billable: true, note: null,
  }), 404);
  await rejectsWithStatus(projects.addTimeEntry(pool, {
    organizationId: companyOrg, actorUserId: userId, projectId: project.id,
    taskId: null, employeeId: null, entryDate: "2026-12-10", minutes: 0,
    billable: true, note: null,
  }), 422);
  return project;
});

test("services/projects: cykl czasu submit→approve→billTime dokładnie raz", opts, async () => {
  const counterparty = await crm.createCounterparty(pool, companyOrg, userId, {
    kind: "customer", name: "TEST Klient Sp. z o.o.", nip: "5252642433",
    vatEu: null, regon: null, krs: null, legalForm: null, country: "PL",
    addressLine1: "ul. Klienta 2", addressLine2: null, postalCode: "00-001",
    city: "Warszawa", email: null, phone: null, website: null, tags: [],
    segment: null, paymentTermsDays: 14, creditLimitMinor: null,
    creditLimitMode: "warn", notes: null,
  });
  const project = await projects.createProject(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "Projekt fakturowalny",
    code: "T02", counterpartyId: counterparty.id, costCenterId: null,
    grantProjectId: null, status: "active", startDate: "2026-12-01",
    endDate: null, budgetMinutes: null, budgetCostMinor: null,
    defaultBillableRateMinor: 15_000, defaultCostRateMinor: 8_000,
    alertThresholdBps: null, description: null,
  });
  const entry = await projects.addTimeEntry(pool, {
    organizationId: companyOrg, actorUserId: userId, projectId: project.id,
    taskId: null, employeeId: null, entryDate: "2026-12-10", minutes: 120,
    billable: true, note: "Praca TEST-01",
  });
  // Zatwierdzenie przed zgłoszeniem jest odrzucane.
  await rejectsWithStatus(
    Promise.resolve(projects.approveTimeEntry(pool, {
      organizationId: companyOrg, actorUserId: userId, entryId: entry.id,
    })),
    422,
  );
  await projects.submitTimeEntry(pool, {
    organizationId: companyOrg, actorUserId: userId, entryId: entry.id,
  });
  await projects.approveTimeEntry(pool, {
    organizationId: companyOrg, actorUserId: userId, entryId: entry.id,
  });
  const billed = await projects.billTime(pool, {
    organizationId: companyOrg, actorUserId: userId, projectId: project.id,
    entryIds: null, issueDate: "2026-12-14", vatRate: "23",
    paymentDueDate: "2026-12-28",
  });
  assert.equal(billed.invoice.netMinor, 30_000); // 120 min * 150 zł/h
  assert.equal(billed.invoice.vatMinor, 6_900);
  // Ponowne zafakturowanie tego samego czasu jest niemożliwe.
  await rejectsWithStatus(projects.billTime(pool, {
    organizationId: companyOrg, actorUserId: userId, projectId: project.id,
    entryIds: null, issueDate: "2026-12-14", vatRate: "23",
    paymentDueDate: "2026-12-28",
  }), 422);
  const view = await projects.getProjects(pool, companyOrg, {});
  const found = view.projects.find((p: AnyService) => p.id === project.id);
  assert.equal(found.profitability.revenueMinor, 30_000);
  assert.equal(found.profitability.totalCostMinor, 16_000); // 120 min * 80 zł/h kosztu
  assert.equal(found.profitability.marginMinor, 14_000);
});

test("services/projects: timer — jeden aktywny, stop liczy minuty", opts, async () => {
  const project = await projects.createProject(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "Projekt timer",
    code: "T03", counterpartyId: null, costCenterId: null, grantProjectId: null,
    status: "active", startDate: null, endDate: null, budgetMinutes: null,
    budgetCostMinor: null, defaultBillableRateMinor: 10_000,
    defaultCostRateMinor: null, alertThresholdBps: null, description: null,
  });
  const started = await projects.startTimer(pool, {
    organizationId: companyOrg, actorUserId: userId, projectId: project.id,
    taskId: null, employeeId: null, billable: true, note: null,
  });
  await rejectsWithStatus(projects.startTimer(pool, {
    organizationId: companyOrg, actorUserId: userId, projectId: project.id,
    taskId: null, employeeId: null, billable: true, note: null,
  }), 409);
  const stopped = await projects.stopTimer(pool, {
    organizationId: companyOrg, actorUserId: userId, entryId: started.id,
  });
  assert.ok(stopped.minutes >= 1);
});

/* ----------------------------- CONTROLLING ----------------------------- */

test("services/controlling: budżet draft→approved, blokady i miękka blokada wydatku", opts, async () => {
  const center = await controlling.addCostCenter(pool, {
    organizationId: companyOrg, actorUserId: userId, code: "CC-T01",
    name: "Centrum TEST-01", kind: "cost", managerName: null,
  });
  const budget = await controlling.createBudget(pool, {
    organizationId: companyOrg, actorUserId: userId, fiscalYear: 2026,
    name: "Budżet TEST-01",
  });
  // Zatwierdzenie budżetu bez linii jest odrzucane.
  await rejectsWithStatus(controlling.approveBudget(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
  }), 422);
  await controlling.addBudgetLine(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
    costCenterId: center.id, category: "operating_cost", accountCode: null, month: 12,
    plannedMinor: 100_000, costBehavior: "fixed",
  });
  await controlling.approveBudget(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
  });
  // Linie zatwierdzonego budżetu są zamrożone; ponowna akceptacja też.
  await rejectsWithStatus(controlling.addBudgetLine(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
    costCenterId: center.id, category: "operating_cost", accountCode: null, month: 12,
    plannedMinor: 1_000, costBehavior: "fixed",
  }), 422);
  await rejectsWithStatus(controlling.approveBudget(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
  }), 422);
  // Wydatek ponad plan bez uzasadnienia: miękka blokada 422; z uzasadnieniem przechodzi.
  const within = await controlling.checkExpense(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
    costCenterId: center.id, category: "operating_cost", month: 12,
    amountMinor: 50_000, justification: null,
  });
  assert.equal(within.status, "within_budget");
  await rejectsWithStatus(controlling.checkExpense(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
    costCenterId: center.id, category: "operating_cost", month: 12,
    amountMinor: 150_000, justification: null,
  }), 422);
  const justified = await controlling.checkExpense(pool, {
    organizationId: companyOrg, actorUserId: userId, budgetId: budget.id,
    costCenterId: center.id, category: "operating_cost", month: 12,
    amountMinor: 150_000, justification: "Pilna naprawa serwera produkcyjnego",
  });
  assert.equal(justified.status, "soft_block_justified");
  // Centrum cudzej organizacji nie istnieje dla tego tenanta.
  await rejectsWithStatus(controlling.checkExpense(pool, {
    organizationId: otherOrg, actorUserId: userId, budgetId: budget.id,
    costCenterId: center.id, category: "operating_cost", month: 12,
    amountMinor: 1_000, justification: null,
  }), 404);
});

/* ----------------------------- GOVERNANCE ------------------------------ */

test("services/governance: uchwała z kworum przyjęta, bez kworum odrzucona; profil PRIVATE odrzucony", opts, async () => {
  await governance.addBody(pool, {
    organizationId: companyOrg, actorUserId: userId, kind: "shareholders",
    name: "Zgromadzenie Wspólników", termYears: null,
  });
  await governance.addShareholder(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "Wspólnik A",
    sharesCount: 60, votesPerShare: 1, shareValueMinor: 5_000,
    acquiredDate: null,
  });
  await governance.addShareholder(pool, {
    organizationId: companyOrg, actorUserId: userId, name: "Wspólnik B",
    sharesCount: 40, votesPerShare: 1, shareValueMinor: 5_000,
    acquiredDate: null,
  });
  await governance.updateGovernanceProfile(pool, {
    organizationId: companyOrg, actorUserId: userId,
    meetingQuorumBps: 5000, majorityBps: 5000,
  });
  const adopted = await governance.addResolution(pool, {
    organizationId: companyOrg, actorUserId: userId, meetingId: null,
    bodyKind: "shareholders", number: "1/2026", title: "Zatwierdzenie sprawozdania",
    subjectKind: "financial_statement", fiscalYear: 2025,
    adoptedDate: "2026-06-15", votesFor: 60, votesAgainst: 0, votesAbstain: 0,
    documentId: null,
  });
  assert.equal(adopted.status, "adopted");
  const rejected = await governance.addResolution(pool, {
    organizationId: companyOrg, actorUserId: userId, meetingId: null,
    bodyKind: "shareholders", number: "2/2026", title: "Zmiana umowy spółki",
    subjectKind: "statute_change", fiscalYear: null,
    adoptedDate: "2026-06-15", votesFor: 10, votesAgainst: 0, votesAbstain: 0,
    documentId: null,
  });
  assert.equal(rejected.status, "rejected");
  // Governance nie dotyczy profilu PRIVATE.
  await rejectsWithStatus(governance.addBody(pool, {
    organizationId: personalOrg, actorUserId: userId, kind: "board",
    name: "Zarząd", termYears: null,
  }), 422);
});

/* ------------------------------ OPERATOR ------------------------------- */

test("services/operator: kolejka — walidacja rodzaju, idempotencja, tenant", opts, async () => {
  await rejectsWithStatus(operator.enqueueOperatorTask(pool, {
    organizationId: companyOrg, kind: "execute-payment",
  }), 422);
  await rejectsWithStatus(operator.enqueueOperatorTask(pool, {
    organizationId: companyOrg, kind: "nie-istnieje",
  }), 422);
  const first = await operator.enqueueOperatorTask(pool, {
    organizationId: companyOrg, kind: "internal-reminders",
    idempotencyKey: `test01-${runId}`, actorUserId: userId,
  });
  assert.equal(first.created, true);
  const again = await operator.enqueueOperatorTask(pool, {
    organizationId: companyOrg, kind: "internal-reminders",
    idempotencyKey: `test01-${runId}`, actorUserId: userId,
  });
  assert.equal(again.created, false);
  assert.equal(again.task.id, first.task.id);
  const mine = await operator.listOperatorTasks(pool, companyOrg);
  assert.ok(mine.some((t: AnyService) => t.id === first.task.id));
  const theirs = await operator.listOperatorTasks(pool, otherOrg);
  assert.ok(!theirs.some((t: AnyService) => t.id === first.task.id));
  const cancelled = await operator.cancelOperatorTask(pool, {
    organizationId: companyOrg, taskId: first.task.id, actorUserId: userId,
  });
  assert.equal(cancelled.status, "cancelled");
});

/* ------------------------------- BILLING ------------------------------- */

test("services/billing: status planu z cennika, nieznana organizacja 404, duplikat webhooka", opts, async () => {
  const status = await billing.getBillingStatus(pool, personalOrg);
  assert.equal(status.plan.grossMinor, 9_900); // PRIVATE 99 zł brutto
  const companyStatus = await billing.getBillingStatus(pool, companyOrg);
  assert.equal(companyStatus.plan.grossMinor, 49_900); // COMPANY 499 zł brutto
  await rejectsWithStatus(
    billing.getBillingStatus(pool, "00000000-0000-0000-0000-000000000000"),
    404,
  );
  const event = {
    id: `evt_test01_${runId}`,
    type: "saldo.unknown_test_event",
    created: Math.floor(Date.now() / 1000),
    data: { object: { metadata: {} } },
  };
  const applied = await billing.applyStripeWebhookEvent(pool, event);
  assert.equal(applied.duplicate, false);
  const duplicate = await billing.applyStripeWebhookEvent(pool, event);
  assert.equal(duplicate.duplicate, true);
  await rejectsWithStatus(
    billing.applyStripeWebhookEvent(pool, { type: "x", data: { object: {} } }),
    400,
  );
});

test("services/billing BILL-02 refined: opóźniony payment_failed, kolejność zdarzeń, duplikaty", opts, async () => {
  const orgId = await makeOrg("jdg", "kpir", `TEST-01 Watermark ${runId}`);
  const now = Math.floor(Date.now() / 1000);
  const tSub = now - 86_400; // subscription snapshot applied "yesterday"
  const tFailed = tSub - 8 * 86_400; // payment failed 8 days before that
  const customer = `cus_wm_${runId}`;
  const subId = `sub_wm_${runId}`;
  const inv1 = `in_wm1_${runId}`;
  const inv2 = `in_wm2_${runId}`;
  let seq = 0;
  const evt = (type: string, object: unknown, created: number) => ({
    id: `evt_wm_${runId}_${seq++}`,
    type,
    created,
    data: { object },
  });
  const subObject = (status: string) => ({
    id: subId,
    customer,
    status,
    current_period_start: tSub,
    current_period_end: tSub + 30 * 86_400,
    metadata: { saldo_organization_id: orgId },
  });
  const invoiceObject = (id: string, status: string) => ({
    id,
    customer,
    subscription: subId,
    status,
    currency: "pln",
    subtotal: 14_900,
    subtotal_excluding_tax: 12_114,
    tax: 2_786,
    total: 14_900,
    amount_paid: status === "paid" ? 14_900 : 0,
    created: tFailed,
  });
  const subStatus = async () => {
    const { rows } = await pool.query(
      "select status, past_due_since from subscriptions where organization_id = $1",
      [orgId],
    );
    return rows[0] as { status: string; past_due_since: Date | null };
  };

  await billing.applyStripeWebhookEvent(pool, evt("checkout.session.completed", {
    customer,
    subscription: subId,
    client_reference_id: orgId,
    metadata: { saldo_organization_id: orgId },
  }, tSub));
  await billing.applyStripeWebhookEvent(pool, evt(
    "customer.subscription.created", subObject("active"), tSub,
  ));
  assert.equal((await subStatus()).status, "active");
  await billing.applyStripeWebhookEvent(pool, evt(
    "invoice.paid", invoiceObject(inv1, "paid"), tSub,
  ));
  assert.equal((await subStatus()).status, "active");

  // Regression: payment_failed created 8 days BEFORE the subscription
  // watermark must still move the subscription to past_due, with
  // past_due_since at the failure time (grace runs from the failure).
  const failedEvent = evt(
    "invoice.payment_failed", invoiceObject(inv2, "open"), tFailed,
  );
  await billing.applyStripeWebhookEvent(pool, failedEvent);
  const afterFail = await subStatus();
  assert.equal(afterFail.status, "past_due");
  assert.equal(
    new Date(afterFail.past_due_since as Date).getTime(),
    tFailed * 1000,
  );
  // Duplicate delivery of the same event id changes nothing.
  const dup = await billing.applyStripeWebhookEvent(pool, failedEvent);
  assert.equal(dup.duplicate, true);
  assert.equal((await subStatus()).status, "past_due");

  // Paying the failed invoice restores active.
  await billing.applyStripeWebhookEvent(pool, evt(
    "invoice.paid", invoiceObject(inv2, "paid"), tSub + 3_600,
  ));
  assert.equal((await subStatus()).status, "active");

  // A second, late copy of the old failure (new event id, same old
  // timestamp) is stale for the now-paid invoice: no regression.
  await billing.applyStripeWebhookEvent(pool, evt(
    "invoice.payment_failed", invoiceObject(inv2, "open"), tFailed,
  ));
  assert.equal((await subStatus()).status, "active");

  // Out-of-order subscription snapshots: a newer cancellation applies,
  // an older "active" snapshot must not resurrect it.
  await billing.applyStripeWebhookEvent(pool, evt(
    "customer.subscription.updated", subObject("canceled"), tSub + 7_200,
  ));
  assert.equal((await subStatus()).status, "canceled");
  await billing.applyStripeWebhookEvent(pool, evt(
    "customer.subscription.updated", subObject("active"), tSub,
  ));
  assert.equal((await subStatus()).status, "canceled");
  // And a stale paid event never resurrects a canceled subscription.
  await billing.applyStripeWebhookEvent(pool, evt(
    "invoice.paid", invoiceObject(inv1, "paid"), tSub,
  ));
  assert.equal((await subStatus()).status, "canceled");
});

/* ------------------------------- PRIVACY ------------------------------- */

test("services/privacy: zgody, eksport organizacji end-to-end, błędny token 404", opts, async () => {
  await privacy.recordConsents(pool, {
    userId,
    entries: [
      { kind: "terms", granted: true },
      { kind: "privacy", granted: true },
    ],
    source: "settings",
    metadata: {},
  });
  const consentStatus = await privacy.loadConsentStatus(pool, userId);
  assert.ok(JSON.stringify(consentStatus).includes("terms"));
  const requested = await privacy.requestExport(pool, {
    userId, scope: "organization", organizationId: personalOrg, metadata: {},
  });
  assert.ok(requested.jobId);
  const processed = await privacy.processExportJob(pool, requested.jobId);
  assert.equal(processed.status, "ready");
  assert.ok((processed.sizeBytes ?? 0) > 0);
  const downloaded = await privacy.downloadExport(pool, {
    userId, token: requested.downloadToken, metadata: {},
  });
  assert.ok(downloaded.zip.length > 0);
  assert.equal(downloaded.zip.subarray(0, 2).toString("latin1"), "PK");
  await rejectsWithStatus(privacy.downloadExport(pool, {
    userId, token: "zly-token-test01", metadata: {},
  }), 404);
  await rejectsWithStatus(privacy.requestExport(pool, {
    userId, scope: "wszystko", organizationId: personalOrg, metadata: {},
  }), 400);
});

/* ------------------------------- PAYROLL ------------------------------- */

test("services/payroll: PESEL walidacja, duplikat pracownika odrzucony", opts, async () => {
  await rejectsWithStatus(payroll.createEmployee(pool, companyOrg, userId, {
    firstName: "Jan", lastName: "Testowy", pesel: "12345678901",
    iban: null, email: null, phone: null, position: null,
    employmentStartDate: "2026-01-01",
  }), 422);
  await rejectsWithStatus(payroll.createEmployee(pool, companyOrg, userId, {
    firstName: "Jan", lastName: "Testowy", pesel: "44051401359",
    iban: "PL6110901014000007121981287", email: null, phone: null,
    position: null, employmentStartDate: "2026-01-01",
  }), 422);
  const employee = await payroll.createEmployee(pool, companyOrg, userId, {
    firstName: "Jan", lastName: "Testowy", pesel: "44051401359",
    iban: "PL61109010140000071219812874", email: null, phone: null,
    position: "Specjalista", employmentStartDate: "2026-01-01",
  });
  assert.equal(employee.peselMasked.includes("*"), true);
  await rejectsWithStatus(payroll.createEmployee(pool, companyOrg, userId, {
    firstName: "Jan", lastName: "Testowy", pesel: "44051401359",
    iban: null, email: null, phone: null, position: null,
    employmentStartDate: "2026-01-01",
  }), 409);
});

/* --------------------------------- TAX --------------------------------- */

test("services/tax: walidacja ustawień i kontekst organizacji", opts, async () => {
  const context = await taxService.organizationContext(pool, companyOrg);
  assert.equal(context.kind, "company");
  const bad = taxService.validateTaxSettings(context, { vatPeriod: "dziennie" });
  assert.equal(bad.ok, false);
  const good = taxService.validateTaxSettings(context, {});
  assert.equal(good.ok, true);
  const settings = await taxService.getTaxSettings(pool, companyOrg);
  assert.ok(settings !== null && typeof settings === "object");
});

/* ------------------------------- SIGN/SMS ------------------------------ */

test("services/sign-sms: nieznana umowa 404, zgoda SMS i wysyłka bez zgody pominięta", opts, async () => {
  await rejectsWithStatus(signSms.sendContractForSigning(
    pool, companyOrg, userId, "00000000-0000-0000-0000-000000000000",
    { level: "SES", signers: [{ name: "A B", email: "a@example.invalid" }] },
  ), 404);
  await rejectsWithStatus(signSms.sendContractForSigning(
    pool, companyOrg, userId, "nie-uuid",
    { level: "SES", signers: [{ name: "A B", email: "a@example.invalid" }] },
  ), 404);
  const beforeConsent = await signSms.getSmsConsent(pool, companyOrg, userId);
  assert.equal(beforeConsent.consented, false);
  await signSms.setSmsConsent(pool, companyOrg, userId, "+48600100200");
  const afterConsent = await signSms.getSmsConsent(pool, companyOrg, userId);
  assert.equal(afterConsent.consented, true);
  assert.ok(String(afterConsent.phoneMasked).includes("*"));
  await signSms.revokeSmsConsent(pool, companyOrg, userId);
  const revoked = await signSms.getSmsConsent(pool, companyOrg, userId);
  assert.equal(revoked.consented, false);
});

/* ------------------------------ SCHEDULER ------------------------------ */

test("services/scheduler: jobConfigured i status z bazy", opts, async () => {
  const jobs = (await import("../src/domain/scheduler.ts")) as AnyService;
  const aiJob = jobs.SYSTEM_JOBS.find((j: AnyService) => j.id === "ai-catalog-refresh");
  const saved = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  assert.equal(scheduler.jobConfigured(aiJob), false);
  process.env.OPENROUTER_API_KEY = "test-only-key";
  assert.equal(scheduler.jobConfigured(aiJob), true);
  if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = saved;
  const status = await scheduler.schedulerStatus(pool);
  assert.ok(Array.isArray(status.jobs) && status.jobs.length > 0);
});

/* ----------------------------- ACCOUNTING ------------------------------ */

test("services/accounting: seed kont idempotentny, duplikat konta odrzucony", opts, async () => {
  const insertedFirst = await accounting.seedAccounts(pool, companyOrg);
  assert.ok(insertedFirst > 0);
  const countAfterFirst = (await accounting.listAccounts(pool, companyOrg)).length;
  assert.ok(countAfterFirst > 0);
  const insertedSecond = await accounting.seedAccounts(pool, companyOrg);
  assert.equal(insertedSecond, 0);
  const countAfterSecond = (await accounting.listAccounts(pool, companyOrg)).length;
  assert.equal(countAfterSecond, countAfterFirst);
  const accounts = await accounting.listAccounts(pool, companyOrg);
  const existingCode = accounts[0].code;
  await assert.rejects(accounting.createAccount(pool, {
    organizationId: companyOrg, actorUserId: userId, code: existingCode,
    name: "Duplikat TEST-01", kind: accounts[0].kind,
  }));
  const proposals = await accounting.generateProposals(pool, {
    organizationId: companyOrg, actorUserId: userId,
  });
  assert.ok(Array.isArray(proposals) || typeof proposals === "object");
});

/* ------------------------------- BANKING ------------------------------- */

test("services/banking: IBAN walidacja, puste listy tenanta, nieparsowalny wyciąg 400", opts, async () => {
  assert.equal(banking.isValidAccountIban("PL61109010140000071219812874"), true);
  assert.equal(banking.isValidAccountIban("PL61109010140000071219812875"), false);
  assert.equal(banking.isValidAccountIban("nie-iban"), false);
  assert.deepEqual(await banking.listConnections(pool, otherOrg), []);
  assert.deepEqual(await banking.listTransactions(pool, otherOrg), []);
  await rejectsWithStatus(banking.importStatement(pool, {
    organizationId: otherOrg, actorUserId: userId, filename: "wyciag.csv",
    bytes: new TextEncoder().encode("to;nie;jest;wyciag\n1;2;3"),
  }), 400);
});

/* -------------------------------- KSEF --------------------------------- */

test("services/ksef: synchronizacja bez połączenia 409 (uczciwy brak integracji)", opts, async () => {
  await rejectsWithStatus(ksefSync.syncKsefPurchases(pool, {
    organizationId: otherOrg, actorUserId: userId, days: 7,
  }), 409);
});

/* -------------------------------- CASES -------------------------------- */

test("services/cases: sprawa — walidacja tytułu, numeracja, tenant", opts, async () => {
  await rejectsWithStatus(casesService.createCase(pool, otherOrg, userId, {
    title: "Za",
  }), 400);
  const created = await casesService.createCase(pool, otherOrg, userId, {
    title: "TEST-01 odwołanie od decyzji", category: "administrative",
    institution: "TEST Urząd", institutionKind: "tax-office",
    summary: "Sprawa testowa TEST-01", priority: "high",
  });
  assert.ok(created.number);
  const list = await casesService.getCases(pool, otherOrg);
  assert.ok(list.cases.some((c: AnyService) => c.id === created.id));
  const foreign = await casesService.getCases(pool, companyOrg);
  assert.ok(!foreign.cases.some((c: AnyService) => c.id === created.id));
  const detail = await casesService.getCaseDetail(pool, otherOrg, created.id);
  assert.equal(detail.case.id, created.id);
  await rejectsWithStatus(
    casesService.getCaseDetail(pool, companyOrg, created.id),
    404,
  );
});

/* ------------------------- NIP / GUS REGON ---------------------------- */

const escXml = (inner: string): string =>
  inner.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const soapFixture = (tag: string, inner: string): string =>
  `<s:Envelope><s:Body><${tag}Response><${tag}Result>${escXml(inner)}` +
  `</${tag}Result></${tag}Response></s:Body></s:Envelope>`;

const GUS_SEARCH_FIXTURE = soapFixture(
  "DaneSzukajPodmioty",
  "<root><dane><Regon>000331501</Regon><Nip>5261040828</Nip>" +
    "<Nazwa>GŁÓWNY URZĄD STATYSTYCZNY</Nazwa>" +
    "<Miejscowosc>Warszawa</Miejscowosc><KodPocztowy>00-925</KodPocztowy>" +
    "<Ulica>ul. Test-Krucza</Ulica><NrNieruchomosci>208</NrNieruchomosci>" +
    "<Typ>P</Typ><SilosID>6</SilosID></dane></root>",
);
const GUS_REPORT_FIXTURE = soapFixture(
  "DanePobierzPelnyRaport",
  "<root><dane><praw_regon9>000331501</praw_regon9>" +
    "<praw_nip>5261040828</praw_nip>" +
    "<praw_nazwa>GŁÓWNY URZĄD STATYSTYCZNY</praw_nazwa>" +
    "<praw_dataWpisuDoRejestruEwidencji>1975-12-15</praw_dataWpisuDoRejestruEwidencji>" +
    "<praw_adSiedzKodPocztowy>00925</praw_adSiedzKodPocztowy>" +
    "<praw_adSiedzMiejscowosc_Nazwa>Warszawa</praw_adSiedzMiejscowosc_Nazwa>" +
    "<praw_adSiedzUlica_Nazwa>ul. Test-Krucza</praw_adSiedzUlica_Nazwa>" +
    "<praw_adSiedzNumerNieruchomosci>208</praw_adSiedzNumerNieruchomosci>" +
    "<praw_podstawowaFormaPrawna_Nazwa>JEDNOSTKA ORGANIZACYJNA NIEMAJĄCA OSOBOWOŚCI PRAWNEJ</praw_podstawowaFormaPrawna_Nazwa>" +
    "</dane></root>",
);
const GUS_PKD_FIXTURE = soapFixture(
  "DanePobierzPelnyRaport",
  "<root><dane><praw_pkdKod>8411Z</praw_pkdKod>" +
    "<praw_pkdNazwa>KIEROWANIE PODSTAWOWYMI RODZAJAMI DZIAŁALNOŚCI PUBLICZNEJ</praw_pkdNazwa>" +
    "<praw_pkdPrzewazajace>1</praw_pkdPrzewazajace></dane></root>",
);

async function withCrmFixture<T>(
  fixture: Record<string, unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  const { writeFile, unlink } = await import("node:fs/promises");
  const path = `/tmp/saldo-crm-fixture-${runId}-${Math.random().toString(36).slice(2)}.json`;
  await writeFile(path, JSON.stringify(fixture), "utf8");
  const previous = process.env.SALDO_CRM_FIXTURE_FILE;
  process.env.SALDO_CRM_FIXTURE_FILE = path;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.SALDO_CRM_FIXTURE_FILE;
    else process.env.SALDO_CRM_FIXTURE_FILE = previous;
    await unlink(path).catch(() => undefined);
  }
}

const gusFixtureBase = {
  gusSearch: GUS_SEARCH_FIXTURE,
  gusReport: GUS_REPORT_FIXTURE,
  gusPkd: GUS_PKD_FIXTURE,
};

test("services/crm-gus: pobranie po NIP daje podgląd różnic, zapis dopiero po akceptacji", opts, async () => {
  const card = await crm.createCounterparty(pool, companyOrg, userId, {
    kind: "customer", name: "Stara Nazwa Sp. z o.o.", nip: "5261040828",
  });
  const fetched = await withCrmFixture(gusFixtureBase, () =>
    crm.fetchRegistryByNip(pool, companyOrg, userId, {
      nip: "5261040828", counterpartyId: card.id,
    }));
  assert.equal(fetched.status, "found");
  assert.equal(fetched.profile.regon, "000331501");
  assert.equal(fetched.profile.pkdPrimary.code, "8411Z");
  assert.equal(fetched.existingCounterpartyId, card.id);
  const nameDiff = fetched.diff.find((d: AnyService) => d.field === "name");
  assert.equal(nameDiff.changed, true);
  // Historia pobrania zapisana, karta jeszcze bez zmian.
  const { rows: fetchRows } = await pool.query(
    `select status, environment from counterparty_registry_fetches
      where organization_id = $1 and id = $2`,
    [companyOrg, fetched.fetchId],
  );
  assert.equal(fetchRows[0].status, "found");
  let view = await crm.getCounterparty360(pool, companyOrg, card.id);
  assert.equal(view.counterparty.name, "Stara Nazwa Sp. z o.o.");
  assert.equal(view.counterparty.registrySource, null);
  // Akceptacja podglądu zapisuje dane z rejestru wraz ze źródłem.
  await withCrmFixture(gusFixtureBase, () =>
    crm.applyRegistryFetch(pool, companyOrg, userId, {
      fetchId: fetched.fetchId, counterpartyId: card.id,
    }));
  view = await crm.getCounterparty360(pool, companyOrg, card.id);
  assert.equal(view.counterparty.name, "GŁÓWNY URZĄD STATYSTYCZNY");
  assert.equal(view.counterparty.regon, "000331501");
  assert.equal(view.counterparty.pkdCode, "8411Z");
  assert.equal(view.counterparty.registrationDate, "1975-12-15");
  assert.equal(view.counterparty.activityStatus, "active");
  assert.equal(view.counterparty.registrySource, "gus-bir");
  assert.ok(view.counterparty.registryFetchedAt);
  assert.equal(view.registryFetches.length >= 1, true);
});

test("services/crm-gus: błędny NIP odrzucany, brak podmiotu jawny w historii", opts, async () => {
  await rejectsWithStatus(
    crm.fetchRegistryByNip(pool, companyOrg, userId, { nip: "1234567890" }),
    400,
  );
  const notFound = await withCrmFixture(
    {
      gusSearch: soapFixture(
        "DaneSzukajPodmioty",
        "<root><dane><ErrorCode>4</ErrorCode>" +
          "<ErrorMessagePl>Nie znaleziono podmiotu dla podanych kryteriów wyszukiwania.</ErrorMessagePl>" +
          "</dane></root>",
      ),
    },
    () => crm.fetchRegistryByNip(pool, companyOrg, userId, { nip: "5261040828" }),
  );
  assert.equal(notFound.status, "not_found");
  assert.match(notFound.error, /Nie znaleziono/);
});

test("services/crm-gus: weryfikacja łączona — rozbieżność nazwy i rachunku, alert GUARDIAN", opts, async () => {
  const card = await crm.createCounterparty(pool, otherOrg, userId, {
    kind: "supplier", name: "Inna Nazwa Sp. z o.o.", nip: "5261040828",
  });
  await crm.addBankAccount(pool, otherOrg, card.id, {
    iban: "PL50102055581111148812345678",
  });
  const combined = await withCrmFixture(
    {
      ...gusFixtureBase,
      whiteList: {
        result: {
          subject: {
            name: "GŁÓWNY URZĄD STATYSTYCZNY", nip: "5261040828",
            regon: "000331501", statusVat: "Czynny",
            workingAddress: "ul. Test-Krucza 208, 00-925 Warszawa",
            accountNumbers: ["61109010140000071219812874"],
          },
          requestId: "svc-test-wl-1", requestDateTime: "2026-12-14T10:00:00",
        },
      },
    },
    () => crm.verifyCounterpartyCombined(pool, otherOrg, userId, card.id, { force: true }),
  );
  const bySource = new Map(
    combined.results.map((r: AnyService) => [r.source, r.status]),
  );
  assert.equal(bySource.get("gus-bir"), "found");
  assert.equal(bySource.get("mf-white-list"), "active");
  assert.equal(bySource.get("krs"), "skipped");
  assert.ok(combined.discrepancies.some((d: AnyService) => d.field === "name"));
  assert.ok(combined.discrepancies.some((d: AnyService) => d.field === "bankAccount"));
  assert.ok(combined.guardianAlerts.includes("bank-account-mismatch"));
  assert.equal(combined.completenessPct, 40);
  const { rows: findings } = await pool.query(
    `select type, severity from agent_findings
      where organization_id = $1 and dedupe_key = $2`,
    [otherOrg, `guardian:crm-account-mismatch:${card.id}`],
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].type, "counterparty-account-mismatch");
  const view = await crm.getCounterparty360(pool, otherOrg, card.id);
  assert.ok(view.combinedVerification, "combined evidence on the 360 card");
  assert.equal(view.combinedVerification.detail.completenessPct, 40);
});

test("services/crm-gus: wykreślenie z VAT w weryfikacji łączonej budzi GUARDIAN (critical)", opts, async () => {
  const card = await crm.createCounterparty(pool, personalOrg, userId, {
    kind: "customer", name: "GŁÓWNY URZĄD STATYSTYCZNY", nip: "5261040828",
  });
  const combined = await withCrmFixture(
    {
      ...gusFixtureBase,
      whiteList: {
        result: {
          subject: {
            name: "GŁÓWNY URZĄD STATYSTYCZNY", nip: "5261040828",
            regon: "000331501", statusVat: "Czynny",
            removalDate: "2026-11-30", removalBasis: "art. 96 ust. 9 pkt 5",
            accountNumbers: [],
          },
          requestId: "svc-test-wl-2", requestDateTime: "2026-12-14T10:00:00",
        },
      },
    },
    () => crm.verifyCounterpartyCombined(pool, personalOrg, userId, card.id, { force: true }),
  );
  assert.ok(combined.guardianAlerts.includes("vat-removed"));
  const { rows: findings } = await pool.query(
    `select severity from agent_findings
      where organization_id = $1 and dedupe_key = $2`,
    [personalOrg, `guardian:crm-vat-removed:${card.id}`],
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "critical");
});

test("services/crm-gus: bez klucza BIR i bez fixture status jawnie nieskonfigurowany", opts, async () => {
  const card = await crm.createCounterparty(pool, otherOrg, userId, {
    kind: "customer", name: "TEST Brak Klucza", nip: "9511012345",
  });
  const previousKey = process.env.GUS_BIR_KEY;
  const previousEnv = process.env.GUS_BIR_ENV;
  delete process.env.GUS_BIR_KEY;
  delete process.env.GUS_BIR_ENV;
  try {
    const outcome = await crm.verifyCounterparty(
      pool, otherOrg, userId, card.id, "gus-bir", { force: true },
    );
    assert.equal(outcome.verification.status, "not_configured");
    assert.match(outcome.verification.detail.error, /regon_bir@stat\.gov\.pl/);
  } finally {
    if (previousKey !== undefined) process.env.GUS_BIR_KEY = previousKey;
    if (previousEnv !== undefined) process.env.GUS_BIR_ENV = previousEnv;
  }
});

/* --------------------- PRODUCTION GAPS (0047) --------------------- */

let aiService: AnyService;
let reaperService: AnyService;
let retentionService: AnyService;
let operationsService: AnyService;

before(async () => {
  if (!DB_URL) return;
  aiService = (await import("../src/server/ai/service.ts")) as AnyService;
  reaperService = (await import("../src/server/operator/reaper.ts")) as AnyService;
  retentionService = (await import("../src/server/privacy/retention.ts")) as AnyService;
  operationsService = (await import("../src/server/operations/service.ts")) as AnyService;
});

test("services/F-03: rezerwacja budżetu AI blokuje równoległe przekroczenie, settle zwalnia", opts, async () => {
  const budget = {
    monthlyLimitMicroUsd: 1_000_000,
    perTaskLimitMicroUsd: null,
    monthSpentMicroUsd: 0,
  };
  const first = await aiService.reserveAiBudget(pool, companyOrg, budget, 700_000);
  assert.ok(first);
  await rejectsWithStatus(
    aiService.reserveAiBudget(pool, companyOrg, budget, 700_000),
    402,
  );
  await aiService.settleAiBudgetReservation(pool, first, 650_000, true);
  const second = await aiService.reserveAiBudget(pool, companyOrg, budget, 700_000);
  assert.ok(second);
  await aiService.settleAiBudgetReservation(pool, second, null, false);
});

test("services/F-18: reaper przejmuje zawieszone zadanie — requeue i dead-letter", opts, async () => {
  const mk = async (key: string, attempts: number, maxAttempts: number) => {
    const { rows } = await pool.query(
      `insert into operator_tasks
         (organization_id, kind, status, attempts, max_attempts,
          idempotency_key, claimed_at)
       values ($1, 'refresh-findings', 'running', $2, $3, $4, now() - interval '1 hour')
       returning id`,
      [companyOrg, attempts, maxAttempts, key],
    );
    return rows[0].id as string;
  };
  const requeueId = await mk(`reaper-${runId}-a`, 0, 3);
  const deadId = await mk(`reaper-${runId}-b`, 3, 3);
  const result = await reaperService.reapStuckOperatorTasks(pool, new Date());
  assert.ok(result.requeued >= 1);
  assert.ok(result.deadLettered >= 1);
  const { rows } = await pool.query(
    `select id, status from operator_tasks where id = any($1::uuid[])`,
    [[requeueId, deadId]],
  );
  const byId = Object.fromEntries(rows.map((r: any) => [r.id, r.status]));
  assert.equal(byId[requeueId], "queued");
  assert.equal(byId[deadId], "failed");
});

test("services/retention: dry-run nie usuwa, execute usuwa wygasłe sesje, legal hold chroni zadania operatora", opts, async () => {
  await pool.query(
    `insert into sessions (user_id, token_hash, expires_at)
     values ($1, $2, now() - interval '2 days')`,
    [userId, `expired-${runId}`.padEnd(64, "0").slice(0, 64)],
  );
  const dry = await retentionService.runRetentionCleanup(pool, {
    mode: "dry_run", initiatedBy: userId, trigger: "manual",
  });
  const sessionsCat = dry.results.find((r: any) => r.categoryId === "sessions-expired");
  assert.ok(sessionsCat.eligible >= 1);
  assert.equal(sessionsCat.deleted, 0);
  const exec = await retentionService.runRetentionCleanup(pool, {
    mode: "execute", initiatedBy: userId, trigger: "manual",
  });
  const execCat = exec.results.find((r: any) => r.categoryId === "sessions-expired");
  assert.ok(execCat.deleted >= 1);
  const { rows } = await pool.query(
    `select count(*)::int as n from retention_runs where id = $1`, [exec.runId],
  );
  assert.equal(rows[0].n, 1);
});

test("services/breaches: rejestr naruszeń z terminem 72 h i regułą zgłoszenia", opts, async () => {
  const incident = await operationsService.createBreachIncident(pool, {
    organizationId: companyOrg,
    userId,
    title: `TEST wyciek ${runId}`,
    detectedAt: "2026-12-10T10:00:00Z",
  });
  assert.equal(incident.deadlineAt.slice(0, 10), "2026-12-13");
  assert.equal(incident.status, "detected");
  // 'notified' bez oceny ryzyka high jest odrzucane (założenie procesowe).
  await rejectsWithStatus(
    operationsService.updateBreachIncident(pool, {
      organizationId: companyOrg, userId, incidentId: incident.id,
      status: "notified", riskLevel: "low",
    }),
    400,
  );
  const updated = await operationsService.updateBreachIncident(pool, {
    organizationId: companyOrg, userId, incidentId: incident.id,
    status: "notified", riskLevel: "high",
  });
  assert.equal(updated.status, "notified");
  assert.equal(updated.overdue, false);
  const list = await operationsService.listBreachIncidents(pool, companyOrg, userId);
  assert.ok(list.some((i: any) => i.id === incident.id));
  await rejectsWithStatus(
    operationsService.listBreachIncidents(pool, companyOrg, "00000000-0000-0000-0000-000000000000"),
    403,
  );
});

test("services/operations: month-close i aktywacja z rzeczywistych danych", opts, async () => {
  const checklist = await operationsService.getMonthCloseChecklist(
    pool, companyOrg, userId, "2026-11",
  );
  assert.equal(checklist.periodLabel, "2026-11");
  assert.equal(checklist.items.length, 6);
  const activation = await operationsService.getActivationChecklist(
    pool, companyOrg, userId,
  );
  assert.equal(activation.profile, "COMPANY");
  assert.ok(activation.items.some((i: any) => i.id === "team"));
});

/* -------------------------------- PFRON -------------------------------- */

test("services/pfron: orzeczenie szyfrowane, kalkulator z listy płac, pakiet Wn-D i złożenie jako sprawa", opts, async () => {
  const employee = await payroll.createEmployee(pool, companyOrg, userId, {
    firstName: "Anna", lastName: "Pfronowa", pesel: "90010112349",
    iban: "PL61109010140000071219812874", email: null,
  });
  await payroll.createContract(pool, companyOrg, userId, {
    employeeId: employee.id, kind: "employment", grossMinor: 800_000,
    startDate: "2026-01-01", fteBps: 10_000,
  });
  const today = new Date().toISOString().slice(0, 10);
  const cert = await pfron.createCertificate(pool, companyOrg, userId, {
    employeeId: employee.id, degree: "significant", specialCondition: true,
    causeSymbol: "02-P", certificateNumber: "TEST/2026/1",
    validFrom: "2026-01-01", validTo: "2026-12-31",
    issuingAuthority: "Powiatowy Zespół ds. Orzekania",
  }, today);
  assert.equal(cert.degree, "significant");
  assert.equal(cert.hasCauseSymbol, true);
  // Symbol przyczyny nie występuje w widoku listy; odsłonięcie audytowane.
  assert.equal("causeSymbol" in cert, false);
  const revealed = await pfron.revealCauseSymbol(pool, companyOrg, userId, cert.id);
  assert.equal(revealed, "02-P");
  const { rows: rawCert } = await pool.query(
    "select cause_symbol_encrypted from employee_disability_certificates where id = $1",
    [cert.id],
  );
  assert.ok(!String(rawCert[0].cause_symbol_encrypted).includes("02-P"));

  await payroll.generatePayrollRun(pool, companyOrg, userId, "2026-11");
  await payroll.approvePayrollRun(pool, companyOrg, userId, "2026-11");
  // Lista tylko zatwierdzona (niewypłacona): warunek wypłaty blokuje.
  const blockedCalcs = await pfron.calculateSubsidyForPeriod(
    pool, companyOrg, userId, "2026-11", {},
  );
  assert.equal(blockedCalcs.length, 1);
  assert.equal(blockedCalcs[0].subsidyMinor, 0);
  assert.equal(blockedCalcs[0].result.eligible, false);
  await payroll.markPayrollPaid(pool, companyOrg, userId, "2026-11");
  const calcs = await pfron.calculateSubsidyForPeriod(
    pool, companyOrg, userId, "2026-11", {},
  );
  assert.equal(calcs.length, 1);
  // Znaczny + schorzenie specjalne: 2760 + 1380 = 4140 zł; koszty płacy
  // z brutto 8000 zł dają limit 75% powyżej stawki.
  assert.equal(calcs[0].subsidyMinor, 414_000);
  assert.equal(calcs[0].result.ruleVersion, "PFRON-26A-2026.1");

  const pkg = await pfron.buildPackage(pool, companyOrg, userId, "2026-11");
  assert.equal(pkg.status, "prepared");
  assert.equal(pkg.totalSubsidyMinor, 414_000);
  assert.equal(pkg.filingDeadline, "2026-12-25");
  assert.equal(pkg.wnD.kind, "preparatory-data");
  const submitted = await pfron.markPackageSubmitted(
    pool, companyOrg, userId, pkg.id, "UPO SODiR test-123",
  );
  assert.equal(submitted.status, "submitted_manually");
  assert.ok(submitted.caseId);
  assert.ok(submitted.caseNumber?.startsWith("SPRAWA/"));
  const paid = await pfron.markPackagePaid(pool, companyOrg, userId, pkg.id);
  assert.equal(paid.status, "paid_confirmed");

  // Korekta = nowa wersja pakietu, historia zostaje.
  const pkg2 = await pfron.buildPackage(pool, companyOrg, userId, "2026-11");
  assert.equal(pkg2.version, 2);

  const wnug = await pfron.createWnugCalculation(pool, companyOrg, userId, {
    period: "2026-11", degree: "moderate",
    pensionContributionsMinor: 100_000, paidInFullAndOnTime: true,
  });
  assert.equal(wnug.refundMinor, 60_000);

  // Izolacja tenanta: inna organizacja nie widzi orzeczeń.
  const foreign = await pfron.listCertificates(pool, otherOrg, userId, today);
  assert.equal(foreign.length, 0);
  assert.equal(await pfron.organizationHasPfronCertificates(pool, companyOrg), true);
  assert.equal(await pfron.organizationHasPfronCertificates(pool, otherOrg), false);
});


/* --------------------- MAINSTREAM AUTOMATION (0053) ------------------- */

const KRS_FIXTURE_V1 = {
  odpis: {
    naglowekA: { stanZDnia: "2026-12-14", dataOstatniegoWpisu: "2026-11-20", numerKRS: "0000123456" },
    dane: {
      dzial1: {
        danePodmiotu: {
          nazwa: "PRZEJĘTA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
          formaPrawna: "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
          identyfikatory: { nip: "5261040828", regon: "012345678" },
        },
        siedzibaIAdres: {
          adres: { ulica: "ul. Testowa", nrDomu: "5", kodPocztowy: "00-001", miejscowosc: "Warszawa" },
        },
        kapital: { wysokoscKapitaluZakladowego: { wartosc: "50000", waluta: "PLN" } },
      },
      dzial2: {
        reprezentacja: {
          nazwaOrganu: "ZARZĄD",
          sposobReprezentacji: "PREZES ZARZĄDU SAMODZIELNIE",
          sklad: [
            { imiona: { imie: "J**" }, nazwisko: { nazwiskoICzlonPierwszy: "K*****" }, funkcjaWOrganie: "PREZES ZARZĄDU" },
          ],
        },
        prokurenci: [],
      },
      dzial3: {
        przedmiotDzialalnosci: {
          przedmiotDzialalnosci: [
            { opis: "SPRZEDAŻ HURTOWA", kodDzial: "46", kodKlasa: "90", kodPodklasa: "Z", przewazajaca: true },
          ],
        },
      },
    },
  },
};

const WL_FIXTURE_ACTIVE = {
  result: {
    subject: {
      name: "PRZEJĘTA SP. Z O.O.", nip: "5261040828", regon: "012345678",
      krs: "0000123456", statusVat: "Czynny",
      workingAddress: "ul. Testowa 5, 00-001 Warszawa",
      accountNumbers: ["61109010140000071219812874"],
    },
    requestId: "svc-auto-wl-1", requestDateTime: "2026-12-14T10:00:00",
  },
};

test("services/automation: przejęcie po NIP — propozycja z rejestrów, akceptacja tworzy organizację", opts, async () => {
  const proposal = await withCrmFixture(
    { ...gusFixtureBase, krs: KRS_FIXTURE_V1, whiteList: WL_FIXTURE_ACTIVE },
    () => mainstream.fetchTakeover(pool, userId, { lookupKind: "nip", value: "1234567883" }),
  );
  assert.equal(proposal.status, "draft");
  assert.equal(proposal.proposed.legalName, "PRZEJĘTA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ");
  assert.equal(proposal.proposed.kind, "company");
  assert.equal(proposal.proposed.capitalMinor, 5_000_000);
  assert.equal(proposal.proposed.vatStatus, "active");
  assert.ok(proposal.sources.some((s: AnyService) => s.source === "krs" && s.status === "found"));
  assert.ok(proposal.missing.some((m: string) => m.includes("Salda otwarcia")));

  const accepted = await withCrmFixture(
    { krs: KRS_FIXTURE_V1 },
    () => mainstream.acceptTakeover(pool, userId, { proposalId: proposal.id }),
  );
  assert.ok(accepted.organizationId);
  assert.equal(accepted.representationStored, true);
  const { rows: orgRows } = await pool.query(
    `select kind, legal_name, nip from organizations where id = $1`,
    [accepted.organizationId],
  );
  assert.equal(orgRows[0].kind, "company");
  assert.equal(orgRows[0].legal_name, "PRZEJĘTA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ");
  const { rows: snapRows } = await pool.query(
    `select count(*)::int as n from representation_snapshots where organization_id = $1`,
    [accepted.organizationId],
  );
  assert.equal(snapRows[0].n, 1);
  const { rows: caseRows } = await pool.query(
    `select count(*)::int as n from cases where organization_id = $1`,
    [accepted.organizationId],
  );
  assert.equal(caseRows[0].n, 1);
  // Ponowna akceptacja tej samej propozycji jest odrzucana.
  await rejectsWithStatus(
    mainstream.acceptTakeover(pool, userId, { proposalId: proposal.id }),
    409,
  );
});

test("services/automation: brak potwierdzenia w rejestrach = jawna porażka, zero organizacji z powietrza", opts, async () => {
  const failed = await withCrmFixture(
    {
      krs: { odpis: { dane: {} } },
      whiteList: { result: { requestId: "svc-auto-wl-x" } },
      gusSearch: soapFixture(
        "DaneSzukajPodmioty",
        "<root><dane><ErrorCode>4</ErrorCode>" +
          "<ErrorMessagePl>Nie znaleziono podmiotu.</ErrorMessagePl></dane></root>",
      ),
    },
    () => mainstream.fetchTakeover(pool, userId, { lookupKind: "nip", value: "5252642433" }),
  );
  assert.equal(failed.status, "failed");
  assert.equal(failed.proposed, null);
  assert.match(failed.error, /Żaden rejestr nie potwierdził/);
});

test("services/automation: salda otwarcia — Wn=Ma księguje wpis dziennika, brak bilansu odrzuca", opts, async () => {
  const obOrg = await makeOrg("company", "full-accounting", "TEST-01 Salda Sp. z o.o.");
  await pool.query(
    `insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')`,
    [obOrg, userId],
  );
  const set = await mainstream.createOpeningBalance(pool, obOrg, userId, {
    asOfDate: "2026-09-30",
    lines: [
      { accountCode: "130", side: "debit", amountMinor: 250_000, label: "Rachunek bankowy" },
      { accountCode: "800", side: "credit", amountMinor: 250_000, label: "Kapitał podstawowy" },
    ],
  });
  assert.equal(set.status, "draft");
  const posted = await mainstream.postOpeningBalance(pool, obOrg, userId, set.id);
  assert.equal(posted.status, "posted");
  assert.ok(posted.journalEntryId);
  const { rows: lineRows } = await pool.query(
    `select coalesce(sum(debit_minor),0)::bigint as d, coalesce(sum(credit_minor),0)::bigint as c
       from journal_lines where entry_id = $1`,
    [posted.journalEntryId],
  );
  assert.equal(Number(lineRows[0].d), 250_000);
  assert.equal(Number(lineRows[0].c), 250_000);
  await rejectsWithStatus(
    mainstream.createOpeningBalance(pool, obOrg, userId, {
      asOfDate: "2026-09-30",
      lines: [
        { accountCode: "130", side: "debit", amountMinor: 100_000 },
        { accountCode: "800", side: "credit", amountMinor: 99_999 },
      ],
    }),
    422,
  );
  await rejectsWithStatus(
    mainstream.postOpeningBalance(pool, obOrg, userId, set.id),
    409,
  );
});

test("services/automation: monitoring KRS — alert tylko z prawdziwego diffu odpisów", opts, async () => {
  const watchOrg = await makeOrg("company", "full-accounting", "TEST-01 Monitoring Sp. z o.o.");
  await pool.query(
    `insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')`,
    [watchOrg, userId],
  );
  const card = await crm.createCounterparty(pool, watchOrg, userId, {
    kind: "customer", name: "Obserwowany Sp. z o.o.", nip: "5261040828", krs: "0000123456",
  });
  await withCrmFixture({ krs: KRS_FIXTURE_V1 }, () =>
    mainstream.addWatch(pool, watchOrg, userId, card.id));
  // Ten sam odpis ponownie: brak zmian, brak alertu.
  const sameRun = await withCrmFixture({ krs: KRS_FIXTURE_V1 }, () =>
    mainstream.runWatchChecks(pool, watchOrg));
  assert.equal(sameRun.changed, 0);
  let alerts = await mainstream.listChangeAlerts(pool, watchOrg);
  assert.equal(alerts.filter((a: AnyService) => a.counterpartyId === card.id).length, 0);
  // Zmieniony adres w kolejnym odpisie: dokładnie jeden alert z diffem.
  const v2 = JSON.parse(JSON.stringify(KRS_FIXTURE_V1)) as typeof KRS_FIXTURE_V1;
  v2.odpis.dane.dzial1.siedzibaIAdres.adres.ulica = "ul. Zmieniona";
  const changedRun = await withCrmFixture({ krs: v2 }, () =>
    mainstream.runWatchChecks(pool, watchOrg));
  assert.equal(changedRun.changed, 1);
  alerts = await mainstream.listChangeAlerts(pool, watchOrg);
  const mine = alerts.filter((a: AnyService) => a.counterpartyId === card.id);
  assert.equal(mine.length, 1);
  assert.ok(mine[0].changes.some((c: AnyService) => c.field === "address"));
});

test("services/automation: kreator S24-ready — pakiet dopiero przy komplecie, złożenie tylko z dowodem", opts, async () => {
  const formation = await mainstream.createFormation(pool, companyOrg, userId, {
    name: "Nowa Svc Sp. z o.o.",
  });
  assert.equal(formation.complete, false);
  await rejectsWithStatus(
    mainstream.generateFormationPackage(pool, companyOrg, userId, formation.id),
    422,
  );
  const updated = await mainstream.updateFormation(pool, companyOrg, userId, formation.id, {
    name: "NOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
    address: "ul. Startowa 1", postalCode: "00-001", city: "Warszawa",
    capitalMinor: 500_000,
    partners: [{ name: "Jan Testowy", sharesCount: 100, shareValueMinor: 5_000 }],
    pkd: ["62.01.Z"],
    representationMethod: "Prezes zarządu samodzielnie",
    boardMembers: ["Jan Testowy"],
  });
  assert.equal(updated.complete, true);
  const ready = await mainstream.generateFormationPackage(pool, companyOrg, userId, formation.id);
  assert.equal(ready.status, "ready");
  assert.match(ready.articlesDraft, /DOKUMENT PRZYGOTOWAWCZY/);
  assert.ok(ready.caseId);
  await rejectsWithStatus(
    mainstream.markFormationFiled(pool, companyOrg, formation.id, ""),
    400,
  );
  const filed = await mainstream.markFormationFiled(
    pool, companyOrg, formation.id, "Wniosek S24 nr TEST/2026/1 z 2026-12-14",
  );
  assert.equal(filed.status, "filed_manually");
});

test("services/automation: paczka zamknięcia miesiąca — zatwierdzenie zamyka okres, bez niego okres otwarty", opts, async () => {
  const mcOrg = await makeOrg("company", "full-accounting", "TEST-01 Zamknięcie Sp. z o.o.");
  await pool.query(
    `insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')`,
    [mcOrg, userId],
  );
  const pack = await mainstream.prepareMonthClosePackage(pool, mcOrg, userId, "2026-10");
  assert.equal(pack.status, "prepared");
  const { rows: beforeRows } = await pool.query(
    `select closed_at from accounting_periods where organization_id = $1 and period = '2026-10'`,
    [mcOrg],
  );
  assert.equal(beforeRows.length, 0);
  const approved = await mainstream.approveMonthClosePackage(pool, mcOrg, userId, pack.id);
  assert.equal(approved.status, "approved");
  const { rows: afterRows } = await pool.query(
    `select closed_at from accounting_periods where organization_id = $1 and period = '2026-10'`,
    [mcOrg],
  );
  assert.ok(afterRows[0].closed_at !== null);
});

test("services/automation: obieg HR tworzy sprawę z ustawowymi terminami ZUS", opts, async () => {
  const flow = await mainstream.createHrFlow(pool, companyOrg, userId, {
    kind: "onboarding", employeeName: "Anna Testowa", startDate: "2026-12-01",
  });
  assert.ok(flow.caseId);
  const { rows: stepRows } = await pool.query(
    `select count(*)::int as n from case_steps where case_id = $1`,
    [flow.caseId],
  );
  assert.ok(stepRows[0].n >= 6);
  const { rows: deadlineRows } = await pool.query(
    `select kind, due_date::text as due_date from case_deadlines
      where case_id = $1 order by due_date`,
    [flow.caseId],
  );
  // Termin ZUS ZUA/ZZA: ustawowy, start + 7 dni (art. 36 ust. 2 u.s.u.s.).
  assert.ok(
    deadlineRows.some(
      (d: AnyService) => d.kind === "statutory" && d.due_date === "2026-12-08",
    ),
    `deadlines: ${JSON.stringify(deadlineRows)}`,
  );
});

test("services/automation: re-weryfikacja — bez zmiany statusu brak alertu, wykreślenie z VAT alertuje", opts, async () => {
  const reverifyOrg = await makeOrg("company", "full-accounting", "TEST-01 Reverify Sp. z o.o.");
  await pool.query(
    `insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')`,
    [reverifyOrg, userId],
  );
  const card = await crm.createCounterparty(pool, reverifyOrg, userId, {
    kind: "customer", name: "Reverify Sp. z o.o.", nip: "5261040828",
  });
  const first = await withCrmFixture(
    { ...gusFixtureBase, whiteList: WL_FIXTURE_ACTIVE },
    () => mainstream.runReverification(pool, reverifyOrg, userId, "manual"),
  );
  assert.equal(first.alertsCount, 0);
  const removedWl = {
    result: {
      subject: {
        name: "PRZEJĘTA SP. Z O.O.", nip: "5261040828", regon: "012345678",
        statusVat: "Czynny", removalDate: "2026-12-01",
        removalBasis: "art. 96 ust. 9 pkt 5", accountNumbers: [],
      },
      requestId: "svc-auto-wl-2", requestDateTime: "2026-12-14T11:00:00",
    },
  };
  const second = await withCrmFixture(
    { ...gusFixtureBase, whiteList: removedWl },
    () => mainstream.runReverification(pool, reverifyOrg, userId, "manual"),
  );
  assert.ok(second.alertsCount >= 1, `alerts: ${second.alertsCount}`);
  void card;
});

/* ------------------------------------------------------------------ */
/* CORE BRAIN (migracja 0056): integracja SALDO ↔ CORE Brain API       */
/* na fixture serwera CORE zgodnym z kontraktem z kodu CORE.           */
/* ------------------------------------------------------------------ */

let coreBrain: AnyService;
let commandService: AnyService;
let coreFixture: { kill: () => void } | null = null;
const CORE_FIXTURE_PORT = 3229;
const CORE_FIXTURE_BASE = `http://127.0.0.1:${CORE_FIXTURE_PORT}`;
let brainOrg: string;
let brainCaseId: string;
let brainCase2Id: string;

before(async () => {
  if (!DB_URL) return;
  coreBrain = (await import("../src/server/coreBrain/service.ts")) as AnyService;
  commandService = (await import("../src/server/command/service.ts")) as AnyService;
  const { spawn } = await import("node:child_process");
  const child = spawn(
    "node",
    ["tests/integration/core-fixture.mjs", String(CORE_FIXTURE_PORT)],
    { cwd: process.cwd(), stdio: "ignore" },
  );
  coreFixture = { kill: () => child.kill("SIGKILL") };
  for (let i = 0; i < 50; i += 1) {
    try {
      const r = await fetch(`${CORE_FIXTURE_BASE}/__test__/state`);
      if (r.ok) break;
    } catch { /* fixture jeszcze wstaje */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  brainOrg = await makeOrg("company", "full-accounting", "TEST-01 Brain Sp. z o.o.");
  await pool.query(
    `insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')`,
    [brainOrg, userId],
  );
  const mkCase = async (number: string, title: string) => {
    const { rows } = await pool.query(
      `insert into cases (organization_id, number, title, category, institution_kind, created_by)
       values ($1, $2, $3, 'company', 'other', $4) returning id`,
      [brainOrg, number, title, userId],
    );
    return rows[0].id as string;
  };
  // Tytuł sprawy CELOWO zawiera PESEL — scrubber nie może go wysłać do CORE.
  brainCaseId = await mkCase("BRN-1", "Weryfikacja kontrahenta, kontakt PESEL 44051401359");
  brainCase2Id = await mkCase("BRN-2", "Skan rynku dla nowej usługi");
});

after(async () => {
  coreFixture?.kill();
  delete process.env.SALDO_CORE_URL;
  delete process.env.SALDO_CORE_API_KEY;
});

test("services/CORE-BRAIN: brak konfiguracji = jawny status i zero wysyłek", opts, async () => {
  delete process.env.SALDO_CORE_URL;
  delete process.env.SALDO_CORE_API_KEY;
  const status = await coreBrain.getCoreBrainStatus(pool, brainOrg);
  assert.equal(status.configured, false);
  assert.equal(status.configState, "core_not_configured");
  await rejectsWithStatus(
    coreBrain.sendCaseToBrain(pool, brainOrg, userId, { caseId: brainCaseId, templateKey: "company-research" }),
    409,
  );
  const { rows } = await pool.query(
    `select count(*)::int as n from core_brain_tasks where organization_id = $1`,
    [brainOrg],
  );
  assert.equal(rows[0].n, 0);
});

test("services/CORE-BRAIN: zadanie → propozycja PCAFE, nic samo się nie wykonuje, feedback po decyzji", opts, async () => {
  process.env.SALDO_CORE_URL = CORE_FIXTURE_BASE;
  process.env.SALDO_CORE_API_KEY = "e2e-core-key";

  const statusBefore = await coreBrain.getCoreBrainStatus(pool, brainOrg);
  assert.equal(statusBefore.configured, true);
  assert.equal(statusBefore.health.reachable, true);

  await coreBrain.linkOrganization(pool, brainOrg, userId);
  const task = await coreBrain.sendCaseToBrain(pool, brainOrg, userId, {
    caseId: brainCaseId,
    templateKey: "company-research",
  });
  assert.equal(task.status, "running");
  assert.ok(task.coreTaskId);

  // Scrubber: fixture dostał cel zadania BEZ numeru PESEL.
  const fixtureState = await (await fetch(`${CORE_FIXTURE_BASE}/__test__/state`)).json();
  const fixtureTask = fixtureState.tasks.find((t: { id: string }) => t.id === task.coreTaskId);
  assert.ok(fixtureTask, "zadanie istnieje w CORE");
  assert.ok(!fixtureTask.goal.includes("44051401359"), "PESEL nie wyszedł do CORE");
  assert.ok(fixtureTask.goal.includes("BRN-1"));

  // Duplikat aktywnego zadania dla tej samej sprawy i szablonu = 409.
  await rejectsWithStatus(
    coreBrain.sendCaseToBrain(pool, brainOrg, userId, { caseId: brainCaseId, templateKey: "company-research" }),
    409,
  );

  // Mapowanie organizacji potwierdzone z provenance koperty.
  const { rows: linkRows } = await pool.query(
    `select core_organization_id from core_brain_links where organization_id = $1`,
    [brainOrg],
  );
  assert.equal(linkRows[0].core_organization_id, "core-org-fixture-0001");

  // CORE kończy zadanie → odświeżenie tworzy PROPOZYCJĘ, nie wykonanie.
  await fetch(`${CORE_FIXTURE_BASE}/__test__/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ taskId: task.coreTaskId }),
  });
  const refreshed = await coreBrain.refreshBrainTasks(pool, brainOrg);
  assert.equal(refreshed.proposalsCreated, 1);
  const data = await coreBrain.listBrainData(pool, brainOrg);
  assert.equal(data.proposals.length, 1);
  assert.equal(data.proposals[0].status, "awaiting_approval");
  const { rows: cmdBefore } = await pool.query(
    `select count(*)::int as n from command_tasks where organization_id = $1 and source = 'core-brain'`,
    [brainOrg],
  );
  assert.equal(cmdBefore[0].n, 0, "mózg niczego nie wykonuje sam");

  // Propozycja jest w kolejce akceptacji Centrum dowodzenia.
  const center = await commandService.getCommandCenter(pool, brainOrg, userId);
  const queueItems = center.approvals.items as { source: string; id: string }[];
  assert.ok(queueItems.some((item) => item.source === "core" && item.id === data.proposals[0].id));

  // Decyzja człowieka: zatwierdzenie tworzy zwykłe zadanie i wysyła feedback.
  const decided = await coreBrain.decideBrainProposal(pool, brainOrg, userId, {
    id: data.proposals[0].id,
    decision: "approve",
  });
  assert.equal(decided.status, "confirmed");
  assert.equal(decided.feedbackStatus, "sent");
  assert.ok(decided.createdTaskId);
  const stateAfter = await (await fetch(`${CORE_FIXTURE_BASE}/__test__/state`)).json();
  const fb = stateAfter.feedback.find((f: { task_id: string }) => f.task_id === task.coreTaskId);
  assert.ok(fb, "feedback dotarł do CORE");
  assert.equal(fb.outcome, "success");
  assert.equal(fb.outcome_code, "human_accepted_result");

  // Trafność prognoz pochodzi z CORE.
  const accuracy = await coreBrain.getForecastAccuracy(pool, brainOrg);
  assert.equal(accuracy.available, true);
  assert.equal(accuracy.accuracy.total_settled, 4);
});

test("services/CORE-BRAIN: odrzucenie wysyła feedback failure; kill switch blokuje wysyłkę", opts, async () => {
  const task2 = await coreBrain.sendCaseToBrain(pool, brainOrg, userId, {
    caseId: brainCase2Id,
    templateKey: "market-scan",
  });
  await fetch(`${CORE_FIXTURE_BASE}/__test__/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ taskId: task2.coreTaskId }),
  });
  await coreBrain.refreshBrainTasks(pool, brainOrg);
  const data = await coreBrain.listBrainData(pool, brainOrg);
  const proposal2 = data.proposals.find((p: { status: string }) => p.status === "awaiting_approval");
  assert.ok(proposal2);
  const rejected = await coreBrain.decideBrainProposal(pool, brainOrg, userId, {
    id: proposal2.id,
    decision: "reject",
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.feedbackStatus, "sent");
  const state = await (await fetch(`${CORE_FIXTURE_BASE}/__test__/state`)).json();
  const fb = state.feedback.find((f: { task_id: string }) => f.task_id === task2.coreTaskId);
  assert.equal(fb.outcome, "failure");
  assert.equal(fb.outcome_code, "human_rejected_result");

  // Kill switch: wysyłka zablokowana, reszta SALDO bez zmian.
  await coreBrain.setCoreBrainEnabled(pool, brainOrg, userId, false);
  await rejectsWithStatus(
    coreBrain.sendCaseToBrain(pool, brainOrg, userId, { caseId: brainCase2Id, templateKey: "company-research" }),
    409,
  );
  const statusOff = await coreBrain.getCoreBrainStatus(pool, brainOrg);
  assert.equal(statusOff.link.enabled, false);
  await coreBrain.setCoreBrainEnabled(pool, brainOrg, userId, true);
});

test("services/CORE-BRAIN: błąd CORE nie blokuje SALDO (degradacja jawna)", opts, async () => {
  // Świeże zadanie w toku, żeby odświeżanie miało co pobrać z CORE.
  const { rows: caseRows } = await pool.query(
    `insert into cases (organization_id, number, title, category, institution_kind, created_by)
     values ($1, 'BRN-3', 'Zadanie do testu awarii CORE', 'company', 'other', $2) returning id`,
    [brainOrg, userId],
  );
  await coreBrain.sendCaseToBrain(pool, brainOrg, userId, {
    caseId: caseRows[0].id,
    templateKey: "company-research",
  });
  await fetch(`${CORE_FIXTURE_BASE}/__test__/fail`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fail: true }),
  });
  try {
    const status = await coreBrain.getCoreBrainStatus(pool, brainOrg);
    assert.equal(status.health.reachable, false);
    const accuracy = await coreBrain.getForecastAccuracy(pool, brainOrg);
    assert.equal(accuracy.available, false);
    assert.equal(accuracy.reason, "core_unreachable");
    // Odświeżanie nie rzuca — błąd ląduje na wierszu zadania.
    const result = await coreBrain.refreshBrainTasks(pool, brainOrg);
    assert.ok(result.errors >= 1);
    // Księgowość i reszta SALDO działają: zwykłe zapytanie domenowe.
    const { rows } = await pool.query(
      `select legal_name from organizations where id = $1`,
      [brainOrg],
    );
    assert.equal(rows[0].legal_name, "TEST-01 Brain Sp. z o.o.");
  } finally {
    await fetch(`${CORE_FIXTURE_BASE}/__test__/fail`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fail: false }),
    });
  }
});

test("services/CORE-BRAIN: diagnostyka żywego wdrożenia i obserwowalność wywołań", opts, async () => {
  process.env.SALDO_CORE_URL = CORE_FIXTURE_BASE;
  // Bez klucza aplikacji: CORE żyje (healthz/readyz publiczne), ale
  // SALDO nie ma własnego klucza — to osobny, jawny stan diagnostyki,
  // NIE „CORE nieosiągalne”.
  delete process.env.SALDO_CORE_API_KEY;
  let status = await coreBrain.getCoreBrainStatus(pool, brainOrg);
  assert.equal(status.diagnostics.state, "core_alive_key_missing");
  assert.equal(status.diagnostics.readyzReady, true);
  assert.equal(status.diagnostics.readyzDb, true);
  assert.equal(status.diagnostics.readyzSchemaTables, 14);
  assert.ok(status.diagnostics.coreVersion?.includes("cf10"));

  // Zły klucz aplikacji: CORE żyje, ale sonda Brain API dostaje 401.
  process.env.SALDO_CORE_API_KEY = "wrong-key";
  status = await coreBrain.getCoreBrainStatus(pool, brainOrg);
  assert.equal(status.diagnostics.state, "core_key_rejected");
  assert.equal(status.diagnostics.probeHttpStatus, 401);

  // Dobry klucz: pełna gotowość + statystyki wywołań z percentylami
  // liczonymi z core_brain_calls (bez nowej migracji).
  process.env.SALDO_CORE_API_KEY = "e2e-core-key";
  status = await coreBrain.getCoreBrainStatus(pool, brainOrg);
  assert.equal(status.diagnostics.state, "core_ready");
  assert.ok(status.callStats.total > 0);
  const healthStats = status.callStats.byOperation.find(
    (o: { operation: string }) => o.operation === "healthz",
  );
  assert.ok(healthStats && healthStats.total >= 1);
  assert.ok(healthStats.p50Ms !== null && healthStats.p95Ms !== null);
  assert.equal(status.callStats.contractMismatches, 0);
});

/* ------------------------------ LIFECYCLE ------------------------------ */

async function makeLifecycleOrg(
  kind: string,
  taxRegime: string,
  legalName: string,
  nip: string | null = null,
): Promise<string> {
  const orgId = await makeOrg(kind, taxRegime, legalName, nip);
  await pool.query(
    `insert into memberships (organization_id, user_id, role)
     values ($1, $2, 'owner')`,
    [orgId, userId],
  );
  return orgId;
}

test("services/lifecycle: zawieszenie JDG — warunek pracowników, bramka złożenia z dowodem, wznowienie", opts, async () => {
  const jdgOrg = await makeLifecycleOrg("jdg", "kpir", "TEST-01 Zawieszenie JDG");
  // Pracownik na umowę o pracę poza urlopami = blokada już przy tworzeniu.
  await rejectsWithStatus(
    lifecycle.createProcess(pool, {
      organizationId: jdgOrg, userId,
      kind: "jdg_suspension",
      params: {
        startDate: "2026-04-01", endDate: "2026-06-30",
        employeesOnEmploymentContracts: 1, employeesAllOnProtectedLeave: false,
      },
    }),
    422,
  );
  const created = await lifecycle.createProcess(pool, {
    organizationId: jdgOrg, userId,
    kind: "jdg_suspension",
    params: {
      startDate: "2026-04-01", endDate: "2026-06-30",
      employeesOnEmploymentContracts: 0, employeesAllOnProtectedLeave: false,
    },
  });
  // Bramka: etap warunków bez dokumentu jest zablokowany.
  await rejectsWithStatus(
    lifecycle.completeStage(pool, {
      organizationId: jdgOrg, userId, processId: created.id, stageKey: "conditions",
    }),
    422,
  );
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "suspension-conditions",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "conditions",
  });
  // Złożenie bez dowodu (sygnatury) nie istnieje.
  await rejectsWithStatus(
    lifecycle.confirmFiling(pool, {
      organizationId: jdgOrg, userId, processId: created.id,
      filingKind: "ceidg-suspension", submittedOn: "2026-03-20", reference: "",
    }),
    422,
  );
  await lifecycle.confirmFiling(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
    filingKind: "ceidg-suspension", submittedOn: "2026-03-20", reference: "CEIDG/2026/123",
  });
  const { rows: stateRows } = await pool.query(
    `select lifecycle_state from organizations where id = $1`, [jdgOrg],
  );
  assert.equal(stateRows[0].lifecycle_state, "suspended");
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "ceidg-filing",
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "suspension-effects",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "effects",
  });
  await lifecycle.confirmFiling(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
    filingKind: "ceidg-resumption", submittedOn: "2026-06-25", reference: "CEIDG/2026/124",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "resume",
  });
  const done = await lifecycle.completeProcess(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
  });
  assert.equal(done.organizationState, "active");
  // Termin wznowienia trafił do sprawy jako termin URZĘDOWY (nie ustawowy).
  const { rows: dl } = await pool.query(
    `select kind from case_deadlines where case_id = $1`, [created.caseId],
  );
  assert.deepEqual(dl.map((r: { kind: string }) => r.kind), ["official"]);
  // Izolacja tenanta.
  await rejectsWithStatus(lifecycle.getProcess(pool, otherOrg, created.id), 404);
});

test("services/lifecycle: zamknięcie JDG — remanent z magazynu co do grosza, VAT art. 14, organizacja zamrożona po zamknięciu", opts, async () => {
  const jdgOrg = await makeLifecycleOrg("jdg", "kpir", "TEST-01 Zamknięcie JDG");
  const { rows: wh } = await pool.query(
    `insert into warehouses (organization_id, code, name, is_default)
     values ($1, 'M1', 'Magazyn główny', true) returning id`,
    [jdgOrg],
  );
  const warehouseId = wh[0].id as string;
  const { rows: prod } = await pool.query(
    `insert into products (organization_id, sku, name, vat_rate)
     values ($1, 'LC-1', 'Towar likwidacyjny', '23') returning id`,
    [jdgOrg],
  );
  const productId = prod[0].id as string;
  await pool.query(
    `insert into stock_balances (organization_id, warehouse_id, product_id, quantity_milli, value_minor)
     values ($1, $2, $3, 3000, 123456)`,
    [jdgOrg, warehouseId, productId],
  );
  const created = await lifecycle.createProcess(pool, {
    organizationId: jdgOrg, userId,
    kind: "jdg_closure",
    params: { closureDate: "2026-09-30" },
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "stocktake",
  });
  const detail = await lifecycle.getProcess(pool, jdgOrg, created.id);
  const stocktake = detail.artifacts.find(
    (a: { artifactKind: string }) => a.artifactKind === "stocktake",
  );
  assert.equal(stocktake.data.totals.totalValueMinor, 123456);
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "asset-list",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "stocktake-assets",
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "vat-settlement",
  });
  const detail2 = await lifecycle.getProcess(pool, jdgOrg, created.id);
  const vat = detail2.artifacts.find(
    (a: { artifactKind: string }) => a.artifactKind === "vat-settlement",
  );
  // 1234,56 zł × 23% = 283,9488 zł → 28395 gr (half-up od wartości wiersza)
  assert.equal(vat.data.settlement.vatDueMinor, 28395);
  await lifecycle.confirmFiling(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
    filingKind: "vat-z", submittedOn: "2026-10-05", reference: "UPO-VATZ-1",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "vat",
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "zus-deregistration-data",
  });
  await lifecycle.confirmFiling(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
    filingKind: "zus-deregistration", submittedOn: "2026-10-05", reference: "PUE-ZWUA-1",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "zus",
  });
  await lifecycle.confirmFiling(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
    filingKind: "ceidg-closure", submittedOn: "2026-10-05", reference: "CEIDG/2026/999",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "ceidg-closure",
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "final-tax-summary",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "final-tax",
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: jdgOrg, userId, processId: created.id, artifactKind: "archive-plan",
  });
  await lifecycle.completeStage(pool, {
    organizationId: jdgOrg, userId, processId: created.id, stageKey: "archive",
  });
  const done = await lifecycle.completeProcess(pool, {
    organizationId: jdgOrg, userId, processId: created.id,
  });
  assert.equal(done.organizationState, "closed");
  const { rows: orgRows } = await pool.query(
    `select lifecycle_state, lifecycle_retention_until::text as retention
       from organizations where id = $1`,
    [jdgOrg],
  );
  assert.equal(orgRows[0].lifecycle_state, "closed");
  assert.equal(orgRows[0].retention, "2031-12-31");
});

test("services/lifecycle: likwidacja spółki — podział majątku zablokowany przed 6 miesiącami od MSiG", opts, async () => {
  const liqOrg = await makeLifecycleOrg("company", "full-accounting", "TEST-01 Likwidacja Sp. z o.o.", "8567346215");
  const created = await lifecycle.createProcess(pool, {
    organizationId: liqOrg, userId,
    kind: "company_liquidation",
    params: {
      resolutionNumber: "1/2026", resolutionDate: "2026-01-10",
      liquidators: ["Anna Likwidator"],
      registeredOffice: "ul. Testowa 1, 00-001 Warszawa",
      custodian: "Anna Likwidator",
      distributableMinor: 100000,
    },
  });
  // Termin zgłoszenia do KRS: ustawowy, 2026-01-17.
  const { rows: dl } = await pool.query(
    `select due_date::text as due, kind from case_deadlines where case_id = $1`,
    [created.caseId],
  );
  assert.equal(dl[0].kind, "statutory");
  assert.equal(dl[0].due, "2026-01-17");
  await lifecycle.generateArtifact(pool, {
    organizationId: liqOrg, userId, processId: created.id, artifactKind: "resolution-record",
  });
  await lifecycle.completeStage(pool, {
    organizationId: liqOrg, userId, processId: created.id, stageKey: "resolution",
  });
  await lifecycle.confirmFiling(pool, {
    organizationId: liqOrg, userId, processId: created.id,
    filingKind: "krs-liquidation-opening", submittedOn: "2026-01-15", reference: "PRS/KRS/1",
  });
  await lifecycle.completeStage(pool, {
    organizationId: liqOrg, userId, processId: created.id, stageKey: "krs-opening",
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: liqOrg, userId, processId: created.id, artifactKind: "msig-announcement",
  });
  await lifecycle.confirmFiling(pool, {
    organizationId: liqOrg, userId, processId: created.id,
    filingKind: "msig-announcement", submittedOn: "2026-01-20", reference: "MSiG/2026/77",
  });
  await lifecycle.completeStage(pool, {
    organizationId: liqOrg, userId, processId: created.id, stageKey: "msig",
  });
  // Terminy z ogłoszenia: wierzyciele 2026-04-20, podział od 2026-07-20.
  const { rows: dl2 } = await pool.query(
    `select due_date::text as due, kind from case_deadlines
      where case_id = $1 order by due_date`,
    [created.caseId],
  );
  assert.deepEqual(
    dl2.map((r: { due: string; kind: string }) => `${r.due}:${r.kind}`),
    ["2026-01-17:statutory", "2026-04-20:statutory", "2026-07-20:statutory"],
  );
  await lifecycle.generateArtifact(pool, {
    organizationId: liqOrg, userId, processId: created.id, artifactKind: "opening-balance-data",
  });
  await lifecycle.completeStage(pool, {
    organizationId: liqOrg, userId, processId: created.id, stageKey: "opening-balance",
  });
  await lifecycle.generateArtifact(pool, {
    organizationId: liqOrg, userId, processId: created.id, artifactKind: "creditor-register",
    payload: { claims: [{ creditor: "Dostawca X", amountMinor: 5000, status: "satisfied" }] },
  });
  await lifecycle.completeStage(pool, {
    organizationId: liqOrg, userId, processId: created.id, stageKey: "creditors",
  });
  // Plan podziału z datą przed upływem 6 miesięcy = kontrola silnika blocked.
  await lifecycle.generateArtifact(pool, {
    organizationId: liqOrg, userId, processId: created.id, artifactKind: "distribution-plan",
    payload: {
      shares: [{ shareholder: "Wspólnik A", amountMinor: 100000 }],
      plannedDate: "2026-03-01",
    },
  });
  const detail = await lifecycle.getProcess(pool, liqOrg, created.id);
  const plan = detail.artifacts.find(
    (a: { artifactKind: string }) => a.artifactKind === "distribution-plan",
  );
  assert.equal(plan.data.check.status, "blocked");
  await rejectsWithStatus(
    lifecycle.completeStage(pool, {
      organizationId: liqOrg, userId, processId: created.id, stageKey: "distribution",
    }),
    422,
  );
});

/* ----------------------------- LUMEN-PLUS ----------------------------- */

async function makeMemberOrg(legalName: string): Promise<string> {
  const orgId = await makeOrg("company", "full-accounting", legalName);
  await pool.query(
    `insert into memberships (organization_id, user_id, role)
     values ($1, $2, 'owner')`,
    [orgId, userId],
  );
  return orgId;
}

test("services/lumen-plus: preferencje powiadomień — roundtrip pól digestu i walidacja kategorii", opts, async () => {
  const orgId = await makeMemberOrg(`LUMEN+ Prefs ${runId}`);
  const before = await commandSvc.getNotificationPreferences(pool, orgId, userId);
  assert.equal(before.digestEnabled, false);
  assert.equal(before.digestHour, 8);
  assert.deepEqual(before.breakQuietCategories, ["security", "statutory_deadline"]);
  await commandSvc.setNotificationPreferences(pool, orgId, userId, {
    digestEnabled: true,
    digestHour: 7,
    breakQuietCategories: ["security", "bogus-category", "approval"],
  });
  const after = await commandSvc.getNotificationPreferences(pool, orgId, userId);
  assert.equal(after.digestEnabled, true);
  assert.equal(after.digestHour, 7);
  assert.deepEqual(after.breakQuietCategories, ["security", "approval"]);
});

test("services/lumen-plus: digest dzienny buduje się z istniejących powiadomień i jest idempotentny per dzień", opts, async () => {
  const orgId = await makeMemberOrg(`LUMEN+ Digest ${runId}`);
  for (const [suffix, priority] of [["a", "normal"], ["b", "high"]] as const) {
    await pool.query(
      `insert into notifications
         (organization_id, user_id, dedupe_key, priority, category, title, body, status, channels)
       values ($1, $2, $3, $4, 'general', $5, '', 'unread', '[]'::jsonb)`,
      [orgId, userId, `lumenplus-${runId}-${suffix}`, priority, `Alert ${suffix}`],
    );
  }
  const first = await notificationsSvc.buildDailyDigest(pool, orgId, userId);
  assert.equal(first.created, true);
  assert.equal(first.digest.itemCount, 2);
  const second = await notificationsSvc.buildDailyDigest(pool, orgId, userId);
  assert.equal(second.created, false);
  assert.equal(second.digest.id, first.digest.id);
  const digests = await notificationsSvc.listDigests(pool, orgId, userId);
  assert.equal(digests.length, 1);
});

test("services/lumen-plus: szablony chase — CRUD własnych, wbudowane tylko do odczytu, przypomnienie podstawia pola sprawy", opts, async () => {
  const created = await mainstream.createChaseTemplate(pool, userId, {
    name: `Szablon ${runId}`,
    language: "pl",
    subject: "Braki {okres}: {pozycja}",
    body: "Dzień dobry, dla {klient} za {okres} brakuje: {pozycja}. — {biuro}",
  });
  const list = await mainstream.listChaseTemplates(pool, userId);
  assert.ok(list.some((t: any) => t.id === created.id && t.builtin === false));
  assert.ok(list.some((t: any) => t.id === "builtin:pl-polite" && t.builtin === true));
  await rejectsWithStatus(
    mainstream.updateChaseTemplate(pool, userId, "builtin:pl-polite", { name: "X" }),
    404,
  );
  await rejectsWithStatus(
    mainstream.deleteChaseTemplate(pool, userId, "builtin:pl-polite"),
    404,
  );

  const { rows: reqRows } = await pool.query(
    `insert into office_document_requests
       (client_organization_id, requested_by, period, item_kind, status)
     values ($1, $2, '2026-11', 'bank-statement', 'missing')
     returning id`,
    [otherOrg, userId],
  );
  const reminded = await mainstream.sendOfficeReminder(
    pool, userId, reqRows[0].id, "manual", created.id,
  );
  assert.equal(reminded.reminderCount, 1);
  assert.ok(reminded.draftText.includes("TEST-01 Inna Sp. z o.o."));
  assert.ok(reminded.draftText.includes("2026-11"));
  assert.ok(!reminded.draftText.includes("{klient}"));

  const updated = await mainstream.updateChaseTemplate(pool, userId, created.id, {
    name: `Szablon ${runId} v2`,
  });
  assert.equal(updated.name, `Szablon ${runId} v2`);
  await mainstream.deleteChaseTemplate(pool, userId, created.id);
  const afterDelete = await mainstream.listChaseTemplates(pool, userId);
  assert.ok(!afterDelete.some((t: any) => t.id === created.id));
});

test("services/lumen-plus: eskalacja bez skonfigurowanego CORE — status voice_not_configured i fallback, zero połączeń", opts, async () => {
  const orgId = await makeMemberOrg(`LUMEN+ Eskalacja ${runId}`);
  // Neutralise the call quiet hours so the test is time-independent.
  await notificationsSvc.setEscalationPolicy(pool, orgId, userId, {
    callQuietFromHour: 0,
    callQuietToHour: 0,
  });
  const policy = await notificationsSvc.getEscalationPolicy(pool, orgId);
  assert.equal(policy.statutoryHours, 24);
  const { rows: caseRows } = await pool.query(
    `insert into cases (organization_id, number, title, category, status)
     values ($1, $2, 'Zaległy podatek', 'taxes', 'in_progress')
     returning id`,
    [orgId, `LP/${runId}`],
  );
  await pool.query(
    `insert into case_deadlines
       (organization_id, case_id, title, due_date, kind, status, created_by)
     values ($1, $2, 'Termin ustawowy dziś', current_date, 'statutory', 'open', $3)`,
    [orgId, caseRows[0].id, userId],
  );
  const result = await notificationsSvc.evaluateEscalations(pool, orgId);
  assert.ok(result.escalated >= 1, `escalated=${result.escalated}`);
  const event = result.events.find((e: any) => e.triggerKind === "statutory_deadline");
  assert.ok(event, "statutory escalation event exists");
  assert.equal(event.status, "voice_not_configured");
  assert.equal(event.voiceStatus, "not_configured");
  const { rows: notifRows } = await pool.query(
    `select count(*)::int as n from notifications
      where organization_id = $1 and user_id = $2
        and title = 'Eskalacja alertu krytycznego'`,
    [orgId, userId],
  );
  assert.ok(notifRows[0].n >= 1, "fallback notification delivered to owner");
});

function readStoredZip(zip: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const size = zip.readUInt32LE(offset + 18);
    const name = zip
      .subarray(offset + 30, offset + 30 + nameLength)
      .toString("utf8");
    const dataStart = offset + 30 + nameLength + extraLength;
    entries.set(name, zip.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  return entries;
}

test("services/lumen-plus: paczka miesiąca — manifest z sumami kontrolnymi, tylko dane organizacji, audyt", opts, async () => {
  const orgId = await makeMemberOrg(`LUMEN+ Paczka ${runId}`);
  const result = await officePackageSvc.buildMonthPackage(pool, {
    organizationId: orgId,
    userId,
    period: "2026-11",
  });
  const files = readStoredZip(result.zip);
  assert.ok(files.has("manifest.json"), "ZIP zawiera manifest.json");
  const manifest = JSON.parse(files.get("manifest.json")!.toString("utf8"));
  assert.equal(manifest.organizationId, orgId);
  assert.equal(manifest.period, "2026-11");
  assert.equal(manifest.fileCount, manifest.files.length);
  const { createHash } = await import("node:crypto");
  for (const entry of manifest.files) {
    const data = files.get(entry.path);
    assert.ok(data, `manifest entry ${entry.path} exists in ZIP`);
    assert.equal(data!.length, entry.sizeBytes);
    assert.equal(
      createHash("sha256").update(data!).digest("hex"),
      entry.sha256,
      `sha256 of ${entry.path}`,
    );
  }
  assert.ok(
    manifest.files.some((f: any) => f.path.endsWith("rejestr-sprzedazy.csv")),
  );
  const { rows: auditRows } = await pool.query(
    `select count(*)::int as n from audit_events
      where organization_id = $1 and action = 'office_package.exported'`,
    [orgId],
  );
  assert.equal(auditRows[0].n, 1);

  const { rows: strangerRows } = await pool.query(
    `insert into users (email, display_name, password_hash, email_verified_at)
     values ($1, 'LUMEN+ Stranger', 'scrypt$test-only', now()) returning id`,
    [`lumenplus-stranger-${runId}@example.invalid`],
  );
  await rejectsWithStatus(
    officePackageSvc.buildMonthPackage(pool, {
      organizationId: orgId,
      userId: strangerRows[0].id,
      period: "2026-11",
    }),
    403,
  );
  await rejectsWithStatus(
    officePackageSvc.buildMonthPackage(pool, {
      organizationId: orgId,
      userId,
      period: "2026/11",
    }),
    400,
  );
});

test("services/lumen-plus: zespół — zerowy stan jawny, maskowanie kwot w trybie pokazu, link tylko do odczytu", opts, async () => {
  const orgId = await makeMemberOrg(`LUMEN+ Zespół ${runId}`);
  const empty = await teamSvc.getTeamShowcase(pool, orgId, "internal");
  assert.equal(empty.agents.length, 21);
  assert.equal(empty.totals.findings, 0);
  assert.equal(empty.totals.runs, 0);
  assert.ok(empty.agents.every((a: any) => a.hasActivity === false));

  await pool.query(
    `insert into agent_findings
       (organization_id, agent_id, type, severity, title, description,
        recommendation, dedupe_key, status)
     values ($1, 'tax', 'deadline-risk', 'warning',
             'Ryzyko: należność 1 234,56 zł po terminie', 'opis', 'zalecenie',
             $2, 'open')`,
    [orgId, `lumenplus-${runId}`],
  );
  const internal = await teamSvc.getTeamShowcase(pool, orgId, "internal");
  const taxInternal = internal.agents.find((a: any) => a.id === "tax");
  assert.equal(taxInternal.weekFindings, 1);
  assert.ok(taxInternal.latestFindings[0].title.includes("1 234,56 zł"));
  const presentation = await teamSvc.getTeamShowcase(pool, orgId, "presentation");
  const taxShown = presentation.agents.find((a: any) => a.id === "tax");
  assert.ok(!taxShown.latestFindings[0].title.includes("1 234,56"));
  assert.ok(taxShown.latestFindings[0].title.includes("•••"));

  const { token, link } = await teamSvc.createTeamShowLink(pool, orgId, userId);
  assert.ok(link.active);
  const resolved = await teamSvc.resolveTeamShowLink(pool, token);
  assert.equal(resolved?.organizationId, orgId);
  await teamSvc.revokeTeamShowLink(pool, orgId, userId, link.id);
  const afterRevoke = await teamSvc.resolveTeamShowLink(pool, token);
  assert.equal(afterRevoke, null);
  await rejectsWithStatus(teamSvc.getTeamShowcase(pool, "00000000-0000-0000-0000-000000000000", "internal"), 404);
});

/* ------------------------------------------------------------------ */
/* PROGRAM PRODUKCYJNY (migracja 0059): spory Stripe, transfer        */
/* własności organizacji, czat sterujący przez CORE i tryb Spokój.    */
/* ------------------------------------------------------------------ */

let chatSvc: AnyService;
let transferSvc: AnyService;
let billingDisputesSvc: AnyService;

before(async () => {
  if (!DB_URL) return;
  chatSvc = (await import("../src/server/chat/service.ts")) as AnyService;
  transferSvc = (await import("../src/server/organizations/transfer.ts")) as AnyService;
  billingDisputesSvc = (await import("../src/server/billing/disputes.ts")) as AnyService;
});

test("services/production-0059: spór z webhooka Stripe trafia do rejestru z krokami i terminem urzędowym", opts, async () => {
  const orgId = await makeMemberOrg(`PROD59 Spór ${runId}`);
  const dueBy = Math.floor(Date.now() / 1000) + 14 * 86_400;
  const event = {
    id: `evt_dispute_${runId}`,
    type: "charge.dispute.created",
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: `dp_test_${runId}`,
        charge: `ch_test_${runId}`,
        payment_intent: `pi_test_${runId}`,
        amount: 9_900,
        currency: "pln",
        reason: "fraudulent",
        status: "needs_response",
        evidence_details: { due_by: dueBy },
        metadata: { saldo_organization_id: orgId },
      },
    },
  };
  const applied = await billing.applyStripeWebhookEvent(pool, event);
  assert.equal(applied.duplicate, false);
  const disputes = await billingDisputesSvc.listBillingDisputes(pool);
  const dispute = disputes.find((d: any) => d.stripeDisputeId === `dp_test_${runId}`);
  assert.ok(dispute, "spór jest w rejestrze operatora");
  assert.equal(dispute.organizationId, orgId);
  assert.equal(dispute.organizationName, `PROD59 Spór ${runId}`);
  assert.equal(dispute.amountMinor, 9_900);
  assert.equal(dispute.internalStatus, "new");
  assert.equal(dispute.outcome, null, "bank jeszcze nie rozstrzygnął");
  assert.equal(dispute.deadlineKind, "official", "termin dowodowy jest urzędowy");
  assert.ok(dispute.evidenceDueBy, "termin dowodowy zapisany");
  assert.equal(dispute.steps.length, 6, "procedura ma 6 kroków");
  assert.ok(dispute.steps.every((s: any) => s.done === false));

  // Duplikat tego samego zdarzenia nie tworzy drugiego sporu ani kroków.
  const duplicate = await billing.applyStripeWebhookEvent(pool, event);
  assert.equal(duplicate.duplicate, true);
  const { rows } = await pool.query(
    `select count(*)::int as n from billing_disputes where stripe_dispute_id = $1`,
    [`dp_test_${runId}`],
  );
  assert.equal(rows[0].n, 1);
});

test("services/production-0059: transfer własności wymaga akceptacji adresata i zostawia jednego właściciela", opts, async () => {
  const orgId = await makeMemberOrg(`PROD59 Transfer ${runId}`);
  const { rows: newOwnerRows } = await pool.query(
    `insert into users (email, display_name, password_hash, email_verified_at)
     values ($1, 'PROD59 Nowy właściciel', 'scrypt$test-only', now()) returning id`,
    [`prod59-owner-${runId}@example.invalid`],
  );
  const newOwnerId = newOwnerRows[0].id as string;

  // Nie-właściciel nie inicjuje; transfer do siebie jest odrzucany.
  const created = await transferSvc.createOwnershipTransfer(pool, orgId, userId, {
    email: `prod59-owner-${runId}@example.invalid`,
  });
  assert.ok(created.transfer.id);
  assert.ok(created.token.length >= 32);
  // Token w bazie wyłącznie jako hash.
  const { rows: stored } = await pool.query(
    `select token_hash from organization_ownership_transfers where id = $1`,
    [created.transfer.id],
  );
  assert.notEqual(stored[0].token_hash, created.token);
  assert.equal(stored[0].token_hash.length, 64);

  // Drugi oczekujący transfer dla tej samej organizacji = 409.
  await rejectsWithStatus(
    transferSvc.createOwnershipTransfer(pool, orgId, userId, {
      email: `prod59-inny-${runId}@example.invalid`,
    }),
    409,
  );
  // Obce konto nie rozstrzyga cudzego transferu.
  const { rows: strangerRows } = await pool.query(
    `insert into users (email, display_name, password_hash, email_verified_at)
     values ($1, 'PROD59 Obcy', 'scrypt$test-only', now()) returning id`,
    [`prod59-obcy-${runId}@example.invalid`],
  );
  await rejectsWithStatus(
    transferSvc.decideOwnershipTransfer(pool, strangerRows[0].id, {
      token: created.token,
      decision: "accept",
    }),
    403,
  );
  // Adresat odrzuca pierwszy transfer — własność bez zmian.
  const rejected = await transferSvc.decideOwnershipTransfer(pool, newOwnerId, {
    token: created.token,
    decision: "reject",
  });
  assert.equal(rejected.status, "rejected");
  const { rows: roleAfterReject } = await pool.query(
    `select role from memberships where organization_id = $1 and user_id = $2`,
    [orgId, userId],
  );
  assert.equal(roleAfterReject[0].role, "owner");

  // Drugi transfer: adresat akceptuje — role zamieniają się atomowo.
  const created2 = await transferSvc.createOwnershipTransfer(pool, orgId, userId, {
    email: `prod59-owner-${runId}@example.invalid`,
  });
  const accepted = await transferSvc.decideOwnershipTransfer(pool, newOwnerId, {
    transferId: created2.transfer.id,
    decision: "accept",
  });
  assert.equal(accepted.status, "accepted");
  const { rows: roles } = await pool.query(
    `select user_id, role from memberships where organization_id = $1
      order by role`,
    [orgId],
  );
  const owners = roles.filter((r: any) => r.role === "owner");
  assert.equal(owners.length, 1, "dokładnie jeden właściciel");
  assert.equal(owners[0].user_id, newOwnerId);
  const previous = roles.find((r: any) => r.user_id === userId);
  assert.equal(previous.role, "admin");
  // Ślad audytu po obu stronach transferu.
  const { rows: auditRows } = await pool.query(
    `select count(*)::int as n from audit_events
      where organization_id = $1
        and action in ('organization.ownership_transfer_created',
                       'organization.ownership_transfer_accepted')`,
    [orgId],
  );
  assert.equal(auditRows[0].n, 3);
});

test("services/production-0059: czat — zapytanie odpowiada liczbami z bazy, polecenie w trybie lokalnym niczego nie tworzy", opts, async () => {
  delete process.env.SALDO_CORE_URL;
  delete process.env.SALDO_CORE_API_KEY;
  const orgId = await makeMemberOrg(`PROD59 Czat ${runId}`);
  // Jedna przeterminowana faktura sprzedaży na 173,00 zł (ten sam
  // agregat zaległości, który liczy Centrum dowodzenia).
  await pool.query(
    `insert into sales_invoices
       (organization_id, number, issue_year, sequence, seller_name,
        seller_nip, seller_address_line1, buyer_name, issue_date,
        payment_due_date, net_minor, vat_minor, gross_minor, status)
     values ($1, 'FV/PROD59/1', 2026, 5901, 'PROD59 Czat Sp. z o.o.',
             '5261040828', 'ul. Testowa 1', 'PROD59 Dłużnik',
             '2026-11-01', '2026-11-15', 14065, 3235, 17300, 'accepted')`,
    [orgId],
  );

  const calm = await chatSvc.getCalmHome(pool, orgId, userId);
  assert.equal(calm.mode.mode, "local");
  assert.equal(calm.mode.reason, "core_not_configured");

  const read = await chatSvc.sendChatMessage(pool, orgId, userId, {
    text: "Pokaż zaległości",
  });
  assert.equal(read.intent, "read");
  assert.equal(read.assistantMessage.kind, "answer");
  assert.ok(
    read.assistantMessage.body.includes("173,00"),
    `odpowiedź niesie liczbę z bazy: ${read.assistantMessage.body}`,
  );

  const action = await chatSvc.sendChatMessage(pool, orgId, userId, {
    text: "wystaw fakturę dla klienta za usługę",
    conversationId: read.conversationId,
  });
  assert.equal(action.intent, "action");
  assert.equal(action.assistantMessage.kind, "status");
  assert.ok(action.assistantMessage.body.includes("Tryb lokalny"));
  // Tryb lokalny: zero zadań mózgu i zero propozycji.
  const { rows: taskRows } = await pool.query(
    `select count(*)::int as n from core_brain_tasks where organization_id = $1`,
    [orgId],
  );
  assert.equal(taskRows[0].n, 0);
  // Historia rozmowy jest zapisana per użytkownik/organizacja.
  const history = await chatSvc.listChat(pool, orgId, userId);
  assert.equal(history.messages.length, 4);
});

test("services/production-0059: czat z CORE — polecenie tworzy zadanie i propozycję, nigdy wykonanie", opts, async () => {
  process.env.SALDO_CORE_URL = CORE_FIXTURE_BASE;
  process.env.SALDO_CORE_API_KEY = "e2e-core-key";
  const orgId = await makeMemberOrg(`PROD59 Czat CORE ${runId}`);
  await coreBrain.linkOrganization(pool, orgId, userId);
  try {
    const sent = await chatSvc.sendChatMessage(pool, orgId, userId, {
      text: "sprawdź firmę ACME i przygotuj analizę",
    });
    assert.equal(sent.intent, "action");
    assert.equal(sent.mode.mode, "core");
    assert.equal(sent.assistantMessage.kind, "proposal");
    assert.ok(sent.assistantMessage.brainTaskId, "wiadomość niesie zadanie mózgu");
    const { rows: taskRows } = await pool.query(
      `select status, case_id from core_brain_tasks where id = $1`,
      [sent.assistantMessage.brainTaskId],
    );
    assert.equal(taskRows.length, 1);
    assert.equal(taskRows[0].case_id, null, "polecenie czatu nie jest przypięte do sprawy");

    // CORE kończy zadanie → odświeżenie czatu tworzy propozycję PCAFE.
    const { rows: coreIdRows } = await pool.query(
      `select core_task_id from core_brain_tasks where id = $1`,
      [sent.assistantMessage.brainTaskId],
    );
    await fetch(`${CORE_FIXTURE_BASE}/__test__/complete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId: coreIdRows[0].core_task_id }),
    });
    await chatSvc.refreshChatBrain(pool, orgId);
    const { rows: proposalRows } = await pool.query(
      `select status from core_brain_proposals
        where brain_task_id = $1`,
      [sent.assistantMessage.brainTaskId],
    );
    assert.equal(proposalRows.length, 1);
    assert.equal(proposalRows[0].status, "awaiting_approval");
    // Nic nie wykonało się samo: brak zadań poleceń z czatu.
    const { rows: cmdRows } = await pool.query(
      `select count(*)::int as n from command_tasks where organization_id = $1`,
      [orgId],
    );
    assert.equal(cmdRows[0].n, 0);
    // Historia pokazuje status zadania i propozycji przy wiadomości.
    const history = await chatSvc.listChat(pool, orgId, userId);
    const proposalMessage = history.messages.find(
      (m: any) => m.brainTaskId === sent.assistantMessage.brainTaskId,
    );
    assert.ok(proposalMessage.payload.proposalId);
    assert.equal(proposalMessage.payload.proposalStatus, "awaiting_approval");
  } finally {
    delete process.env.SALDO_CORE_URL;
    delete process.env.SALDO_CORE_API_KEY;
  }
});

/* ------------------------------------------------------------------ */
/* PRZEGLĄD UPRASZCZAJĄCY (migracja 0060): preferencje widoku          */
/* („Pokaż więcej” zapamiętane per użytkownik) i autofill faktury      */
/* z karty CRM / historii kontrahenta.                                 */
/* ------------------------------------------------------------------ */

let preferencesSvc: AnyService;
let invoiceDefaultsSvc: AnyService;

before(async () => {
  if (!DB_URL) return;
  preferencesSvc = (await import("../src/server/preferences/service.ts")) as AnyService;
  invoiceDefaultsSvc = (await import("../src/server/invoices/defaults.ts")) as AnyService;
});

test("services/simplicity-0060: preferencja widoku zapisuje się, aktualizuje i jest izolowana per organizacja", opts, async () => {
  const orgId = await makeMemberOrg(`SIMPL Prefs ${runId}`);
  const otherOrgId = await makeMemberOrg(`SIMPL Prefs Inna ${runId}`);

  assert.deepEqual(await preferencesSvc.listViewPreferences(pool, orgId, userId), {});

  const saved = await preferencesSvc.setViewPreference(
    pool, orgId, userId, "inventory.settings", true,
  );
  assert.deepEqual(saved, { viewKey: "inventory.settings", expanded: true });
  assert.deepEqual(
    await preferencesSvc.listViewPreferences(pool, orgId, userId),
    { "inventory.settings": true },
  );

  // Aktualizacja tego samego klucza nie tworzy drugiego wiersza.
  await preferencesSvc.setViewPreference(pool, orgId, userId, "inventory.settings", false);
  assert.deepEqual(
    await preferencesSvc.listViewPreferences(pool, orgId, userId),
    { "inventory.settings": false },
  );
  const { rows } = await pool.query(
    `select count(*)::int as n from user_view_preferences
      where organization_id = $1 and user_id = $2`,
    [orgId, userId],
  );
  assert.equal(rows[0].n, 1);

  // Izolacja: inna organizacja tego samego użytkownika nie widzi preferencji.
  assert.deepEqual(await preferencesSvc.listViewPreferences(pool, otherOrgId, userId), {});
});

test("services/simplicity-0060: nieznany klucz widoku i zły typ są odrzucane 400", opts, async () => {
  const orgId = await makeMemberOrg(`SIMPL Prefs Walidacja ${runId}`);
  await rejectsWithStatus(
    preferencesSvc.setViewPreference(pool, orgId, userId, "nieznany.klucz", true),
    400,
  );
  await rejectsWithStatus(
    preferencesSvc.setViewPreference(pool, orgId, userId, "crm.pipeline", "tak"),
    400,
  );
});

test("services/simplicity-0060: autofill faktury — termin z karty CRM, waluta z historii, adres z organizacji", opts, async () => {
  const orgId = await makeMemberOrg(`SIMPL Autofill ${runId}`);
  const nip = "5261040828";
  // Karta CRM z jawnym terminem 30 dni.
  await pool.query(
    `insert into counterparties (organization_id, kind, name, nip, payment_terms_days)
     values ($1, 'customer', 'Klient Testowy', $2, 30)`,
    [orgId, nip],
  );
  // Historia: dwie faktury EUR z terminem 14 dni.
  for (const [number, issue, due] of [
    ["FV/2026/1", "2026-01-05", "2026-01-19"],
    ["FV/2026/2", "2026-02-05", "2026-02-19"],
  ] as const) {
    await pool.query(
      `insert into sales_invoices
         (organization_id, number, issue_year, seller_name, buyer_name, buyer_nip,
          issue_date, payment_due_date, currency, net_minor, vat_minor, gross_minor, status)
       values ($1, $2, 2026, 'Sprzedawca', 'Klient Testowy', $3, $4, $5, 'EUR',
               10000, 2300, 12300, 'accepted')`,
      [orgId, number, nip, issue, due],
    );
  }

  const defaults = await invoiceDefaultsSvc.getInvoiceDefaults(pool, orgId, nip);
  assert.equal(defaults.suggestion.paymentTermDays, 30, "termin z karty CRM wygrywa");
  assert.equal(defaults.suggestion.paymentTermSource, "crm");
  assert.equal(defaults.suggestion.currency, "EUR");
  assert.equal(defaults.suggestion.currencySampleCount, 2);
  // Adres sprzedawcy z danych organizacji (makeOrg wpisuje address_line1).
  assert.equal(defaults.sellerAddress?.line1, "ul. Testowa 1");
  assert.equal(defaults.sellerAddress?.source, "organization");

  // Nabywca bez historii i karty: puste sugestie, bez zgadywania.
  const empty = await invoiceDefaultsSvc.getInvoiceDefaults(pool, orgId, "5252642433");
  assert.equal(empty.suggestion.paymentTermDays, null);
  assert.equal(empty.suggestion.currency, null);
});

/* ------------------------------------------------------------------ */
/* SAMOUK (migracja 0061): postęp wykrywany z prawdziwych danych,      */
/* pominięcia i odłożenie zapisane per (organizacja, użytkownik).      */
/* ------------------------------------------------------------------ */

let tutorialSvc: AnyService;

before(async () => {
  if (!DB_URL) return;
  tutorialSvc = (await import("../src/server/tutorial/service.ts")) as AnyService;
});

test("services/tutorial-0061: świeża organizacja — tylko krok Spokój zrobiony, reszta czeka", opts, async () => {
  const orgId = await makeMemberOrg(`SAMOUK Start ${runId}`);
  const state = await tutorialSvc.getTutorialState(pool, orgId, userId);
  const byId = new Map(state.progress.steps.map((s: any) => [s.id, s.status]));
  assert.equal(byId.get("calm-home"), "done");
  assert.equal(byId.get("organization"), "todo");
  assert.equal(byId.get("bank"), "todo");
  assert.equal(byId.get("first-invoice"), "todo");
  assert.equal(byId.get("first-approval"), "todo");
  assert.equal(byId.get("deadlines"), "todo");
  assert.equal(byId.get("month-package"), "todo");
  assert.equal(state.progress.doneCount, 1);
  assert.equal(state.progress.percent, 14);
  assert.equal(state.progress.nextStep.id, "organization");
  assert.equal(state.dismissed, false);
});

test("services/tutorial-0061: kroki odznaczają się z prawdziwych danych (NIP, faktura, decyzja PCAFE)", opts, async () => {
  const orgId = await makeMemberOrg(`SAMOUK Dane ${runId}`);
  await pool.query(`update organizations set nip = '9999999999' where id = $1`, [orgId]);
  await pool.query(
    `insert into sales_invoices
       (organization_id, number, issue_year, seller_name, buyer_name, buyer_nip,
        issue_date, payment_due_date, currency, net_minor, vat_minor, gross_minor, status)
     values ($1, 'FV/SAMOUK/1', 2026, 'Sprzedawca', 'Klient', '5252642433',
             '2026-12-01', '2026-12-15', 'PLN', 10000, 2300, 12300, 'accepted')`,
    [orgId],
  );
  await pool.query(
    `insert into decision_packages
       (organization_id, topic, problem, ceo_recommendation, recommended_option_id,
        dedupe_key, status, decided_by, decided_at)
     values ($1, 'Temat', 'Problem', 'Rekomendacja', 'a', $2, 'accepted', $3, now())`,
    [orgId, `samouk-${runId}`, userId],
  );
  const state = await tutorialSvc.getTutorialState(pool, orgId, userId);
  const byId = new Map(state.progress.steps.map((s: any) => [s.id, s.status]));
  assert.equal(byId.get("organization"), "done");
  assert.equal(byId.get("first-invoice"), "done");
  assert.equal(byId.get("first-approval"), "done");
  assert.equal(state.progress.doneCount, 4);
});

test("services/tutorial-0061: pominięcie, cofnięcie, odłożenie i izolacja per organizacja", opts, async () => {
  const orgId = await makeMemberOrg(`SAMOUK Pomijanie ${runId}`);
  const otherOrgId = await makeMemberOrg(`SAMOUK Inna ${runId}`);

  let state = await tutorialSvc.setTutorialStepSkipped(pool, orgId, userId, "bank", true);
  assert.equal(state.progress.steps.find((s: any) => s.id === "bank").status, "skipped");
  assert.equal(state.progress.skippedCount, 1);

  state = await tutorialSvc.setTutorialStepSkipped(pool, orgId, userId, "bank", false);
  assert.equal(state.progress.steps.find((s: any) => s.id === "bank").status, "todo");

  state = await tutorialSvc.setTutorialDismissed(pool, orgId, userId, true);
  assert.equal(state.dismissed, true);
  state = await tutorialSvc.setTutorialDismissed(pool, orgId, userId, false);
  assert.equal(state.dismissed, false);

  // Izolacja: inna organizacja tego samego użytkownika nie widzi pominięć.
  await tutorialSvc.setTutorialStepSkipped(pool, orgId, userId, "deadlines", true);
  const other = await tutorialSvc.getTutorialState(pool, otherOrgId, userId);
  assert.equal(other.progress.skippedCount, 0);

  await rejectsWithStatus(
    tutorialSvc.setTutorialStepSkipped(pool, orgId, userId, "nieznany-krok", true),
    400,
  );
  await rejectsWithStatus(
    tutorialSvc.setTutorialDismissed(pool, orgId, userId, "tak"),
    400,
  );
});
