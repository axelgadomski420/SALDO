import type { Pool, PoolClient } from "pg";
import {
  PROJECT_STATUSES,
  groupBillableEntries,
  projectBudgetUsage,
  projectProfitability,
  resolveRates,
  timeAmountMinor,
  timerMinutes,
  workRegisterDay,
  workingDays,
  type MilestoneStatus,
  type ProjectStatus,
  type TaskStatus,
  type TimeEntryStatus,
} from "@/domain/projects";
import { computeInvoice, type LineVatRate } from "@/domain/invoices";
import { createInvoice, InvoiceError } from "@/server/invoices";
import { appendAudit } from "@/server/audit";

/**
 * SALDO PROJECTS & TIME: projekty z klientem/kontrahentem, budżetem
 * godzin i kosztów, kamieniami milowymi i zadaniami; czas pracy
 * (timer i wpisy ręczne) ze stawkami per osoba/projekt, zatwierdzaniem
 * i fakturowaniem zatwierdzonego czasu istniejącym createInvoice;
 * rentowność projektu i ewidencja czasu pracy (KP) z nieobecnościami
 * HR. Powiązania bez dublowania: centrum kosztów kontrolingu
 * (cost_centers) i projekt grantowy NGO (grant_projects) to linki.
 * Kwoty w groszach, czas w minutach. Wszystko tenant-scoped,
 * mutacje audytowane.
 */

export class ProjectsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Row = Record<string, unknown>;
type Db = Pool | PoolClient;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function dateOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && value) return value.slice(0, 10);
  return null;
}

function num(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

function numOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

async function inTransaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function audit(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId, actor: actorUserId,
    occurredAt: new Date().toISOString(), action, subject, details,
  });
}

function assertDate(value: string, label: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new ProjectsError(422, `${label} musi być datą YYYY-MM-DD.`);
  }
  return value;
}

function assertMinor(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new ProjectsError(422, `${label} musi być nieujemną liczbą całkowitą groszy.`);
  }
  return value;
}

function assertMinutes(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new ProjectsError(422, `${label} musi być nieujemną liczbą całkowitą minut.`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Mapowanie wierszy
// ---------------------------------------------------------------------------

function mapProject(row: Row) {
  return {
    id: row.id as string,
    name: row.name as string,
    code: (row.code as string | null) ?? null,
    counterpartyId: (row.counterparty_id as string | null) ?? null,
    counterpartyName: (row.counterparty_name as string | null) ?? null,
    costCenterId: (row.cost_center_id as string | null) ?? null,
    costCenterName: (row.cost_center_name as string | null) ?? null,
    grantProjectId: (row.grant_project_id as string | null) ?? null,
    grantProjectName: (row.grant_project_name as string | null) ?? null,
    status: row.status as ProjectStatus,
    startDate: dateOrNull(row.start_date),
    endDate: dateOrNull(row.end_date),
    budgetMinutes: numOrNull(row.budget_minutes),
    budgetCostMinor: numOrNull(row.budget_cost_minor),
    defaultBillableRateMinor: numOrNull(row.default_billable_rate_minor),
    defaultCostRateMinor: numOrNull(row.default_cost_rate_minor),
    alertThresholdBps: num(row.alert_threshold_bps),
    description: (row.description as string | null) ?? null,
    createdAt: (row.created_at as Date).toISOString(),
  };
}

function mapMilestone(row: Row) {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    name: row.name as string,
    dueDate: dateOrNull(row.due_date),
    status: row.status as MilestoneStatus,
    completedAt: row.completed_at ? (row.completed_at as Date).toISOString() : null,
  };
}

function mapTask(row: Row) {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    milestoneId: (row.milestone_id as string | null) ?? null,
    title: row.title as string,
    status: row.status as TaskStatus,
    assigneeEmployeeId: (row.assignee_employee_id as string | null) ?? null,
    assigneeName: (row.assignee_name as string | null) ?? null,
    assigneeUserId: (row.assignee_user_id as string | null) ?? null,
    dueDate: dateOrNull(row.due_date),
    estimateMinutes: numOrNull(row.estimate_minutes),
  };
}

function mapTimeEntry(row: Row) {
  const minutes = num(row.minutes);
  const rate = numOrNull(row.hourly_rate_minor);
  const costRate = numOrNull(row.cost_rate_minor);
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    taskId: (row.task_id as string | null) ?? null,
    employeeId: (row.employee_id as string | null) ?? null,
    employeeName: (row.employee_name as string | null) ?? null,
    userId: (row.user_id as string | null) ?? null,
    entryDate: dateOrNull(row.entry_date) as string,
    minutes,
    timerStartedAt: row.timer_started_at
      ? (row.timer_started_at as Date).toISOString() : null,
    billable: Boolean(row.billable),
    hourlyRateMinor: rate,
    costRateMinor: costRate,
    amountMinor: rate !== null ? timeAmountMinor(minutes, rate) : null,
    costMinor: costRate !== null ? timeAmountMinor(minutes, costRate) : null,
    status: row.status as TimeEntryStatus,
    invoiceId: (row.invoice_id as string | null) ?? null,
    note: (row.note as string | null) ?? null,
  };
}

const PROJECT_COLUMNS = `p.*, cp.name as counterparty_name,
  cc.name as cost_center_name, gp.name as grant_project_name`;
const PROJECT_JOINS = `
  left join counterparties cp
    on cp.id = p.counterparty_id and cp.organization_id = p.organization_id
  left join cost_centers cc
    on cc.id = p.cost_center_id and cc.organization_id = p.organization_id
  left join grant_projects gp
    on gp.id = p.grant_project_id and gp.organization_id = p.organization_id`;

async function loadProjectRow(db: Db, organizationId: string, projectId: string): Promise<Row> {
  const { rows } = await db.query(
    `select ${PROJECT_COLUMNS} from projects p ${PROJECT_JOINS}
      where p.id = $1 and p.organization_id = $2`,
    [projectId, organizationId]);
  if (!rows[0]) throw new ProjectsError(404, "Projekt nie istnieje w tej organizacji.");
  return rows[0] as Row;
}

async function assertLinked(
  db: Db, organizationId: string, table: string, id: string | null, label: string,
): Promise<void> {
  if (!id) return;
  const { rows } = await db.query(
    `select id from ${table} where id = $1 and organization_id = $2`,
    [id, organizationId]);
  if (!rows[0]) throw new ProjectsError(404, `${label} nie istnieje w tej organizacji.`);
}

// ---------------------------------------------------------------------------
// Projekty / kamienie milowe / zadania / stawki
// ---------------------------------------------------------------------------

export async function createProject(pool: Pool, input: {
  organizationId: string; actorUserId: string; name: string;
  code: string | null; counterpartyId: string | null;
  costCenterId: string | null; grantProjectId: string | null;
  status: string; startDate: string | null; endDate: string | null;
  budgetMinutes: number | null; budgetCostMinor: number | null;
  defaultBillableRateMinor: number | null; defaultCostRateMinor: number | null;
  alertThresholdBps: number | null; description: string | null;
}) {
  const name = input.name.trim();
  if (name.length < 2) throw new ProjectsError(422, "Podaj nazwę projektu.");
  if (!(PROJECT_STATUSES as readonly string[]).includes(input.status)) {
    throw new ProjectsError(422, "Nieznany status projektu.");
  }
  if (input.startDate) assertDate(input.startDate, "Data startu");
  if (input.endDate) assertDate(input.endDate, "Data końca");
  if (input.startDate && input.endDate && input.endDate < input.startDate) {
    throw new ProjectsError(422, "Data końca nie może poprzedzać daty startu.");
  }
  if (input.budgetMinutes !== null) assertMinutes(input.budgetMinutes, "Budżet godzin");
  if (input.budgetCostMinor !== null) assertMinor(input.budgetCostMinor, "Budżet kosztów");
  if (input.defaultBillableRateMinor !== null) assertMinor(input.defaultBillableRateMinor, "Stawka fakturowalna");
  if (input.defaultCostRateMinor !== null) assertMinor(input.defaultCostRateMinor, "Stawka kosztowa");
  return inTransaction(pool, async (client) => {
    await assertLinked(client, input.organizationId, "counterparties", input.counterpartyId, "Kontrahent");
    await assertLinked(client, input.organizationId, "cost_centers", input.costCenterId, "Centrum kosztów");
    await assertLinked(client, input.organizationId, "grant_projects", input.grantProjectId, "Projekt grantowy");
    const { rows } = await client.query(
      `insert into projects
         (organization_id, name, code, counterparty_id, cost_center_id,
          grant_project_id, status, start_date, end_date, budget_minutes,
          budget_cost_minor, default_billable_rate_minor,
          default_cost_rate_minor, alert_threshold_bps, description, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       returning id`,
      [input.organizationId, name, input.code, input.counterpartyId,
       input.costCenterId, input.grantProjectId, input.status,
       input.startDate, input.endDate, input.budgetMinutes,
       input.budgetCostMinor, input.defaultBillableRateMinor,
       input.defaultCostRateMinor, input.alertThresholdBps ?? 9000,
       input.description, input.actorUserId]);
    const id = (rows[0] as Row).id as string;
    await audit(client, input.organizationId, input.actorUserId,
      "project.created", id, { name });
    return mapProject(await loadProjectRow(client, input.organizationId, id));
  });
}

export async function setProjectStatus(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string; status: string;
}) {
  if (!(PROJECT_STATUSES as readonly string[]).includes(input.status)) {
    throw new ProjectsError(422, "Nieznany status projektu.");
  }
  return inTransaction(pool, async (client) => {
    await loadProjectRow(client, input.organizationId, input.projectId);
    await client.query(
      `update projects set status = $3, updated_at = now()
        where id = $1 and organization_id = $2`,
      [input.projectId, input.organizationId, input.status]);
    await audit(client, input.organizationId, input.actorUserId,
      "project.status", input.projectId, { status: input.status });
    return mapProject(await loadProjectRow(client, input.organizationId, input.projectId));
  });
}

export async function addMilestone(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string;
  name: string; dueDate: string | null;
}) {
  const name = input.name.trim();
  if (name.length < 2) throw new ProjectsError(422, "Podaj nazwę kamienia milowego.");
  if (input.dueDate) assertDate(input.dueDate, "Termin kamienia milowego");
  return inTransaction(pool, async (client) => {
    await loadProjectRow(client, input.organizationId, input.projectId);
    const { rows } = await client.query(
      `insert into project_milestones
         (organization_id, project_id, name, due_date, created_by)
       values ($1,$2,$3,$4,$5) returning *`,
      [input.organizationId, input.projectId, name, input.dueDate, input.actorUserId]);
    await audit(client, input.organizationId, input.actorUserId,
      "project.milestone.created", (rows[0] as Row).id as string, { name });
    return mapMilestone(rows[0] as Row);
  });
}

export async function setMilestoneStatus(pool: Pool, input: {
  organizationId: string; actorUserId: string; milestoneId: string; status: string;
}) {
  if (!["pending", "done", "cancelled"].includes(input.status)) {
    throw new ProjectsError(422, "Nieznany status kamienia milowego.");
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update project_milestones
          set status = $3,
              completed_at = case when $3 = 'done' then now() else null end,
              updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [input.milestoneId, input.organizationId, input.status]);
    if (!rows[0]) throw new ProjectsError(404, "Kamień milowy nie istnieje w tej organizacji.");
    await audit(client, input.organizationId, input.actorUserId,
      "project.milestone.status", input.milestoneId, { status: input.status });
    return mapMilestone(rows[0] as Row);
  });
}

export async function addTask(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string;
  milestoneId: string | null; title: string;
  assigneeEmployeeId: string | null; assigneeUserId: string | null;
  dueDate: string | null; estimateMinutes: number | null;
}) {
  const title = input.title.trim();
  if (title.length < 2) throw new ProjectsError(422, "Podaj tytuł zadania.");
  if (input.dueDate) assertDate(input.dueDate, "Termin zadania");
  if (input.estimateMinutes !== null) assertMinutes(input.estimateMinutes, "Szacunek czasu zadania");
  return inTransaction(pool, async (client) => {
    await loadProjectRow(client, input.organizationId, input.projectId);
    if (input.milestoneId) {
      const { rows } = await client.query(
        `select id from project_milestones
          where id = $1 and organization_id = $2 and project_id = $3`,
        [input.milestoneId, input.organizationId, input.projectId]);
      if (!rows[0]) throw new ProjectsError(404, "Kamień milowy nie istnieje w tym projekcie.");
    }
    await assertLinked(client, input.organizationId, "employees", input.assigneeEmployeeId, "Pracownik");
    if (input.assigneeUserId) {
      const { rows } = await client.query(
        `select user_id from organization_members
          where organization_id = $1 and user_id = $2`,
        [input.organizationId, input.assigneeUserId]);
      if (!rows[0]) throw new ProjectsError(422, "Przypisany użytkownik nie jest członkiem organizacji.");
    }
    const { rows } = await client.query(
      `insert into project_tasks
         (organization_id, project_id, milestone_id, title,
          assignee_employee_id, assignee_user_id, due_date,
          estimate_minutes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [input.organizationId, input.projectId, input.milestoneId, title,
       input.assigneeEmployeeId, input.assigneeUserId, input.dueDate,
       input.estimateMinutes, input.actorUserId]);
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "project.task.created", row.id as string, { title });
    return mapTask({ ...row, assignee_name: null });
  });
}

export async function setTaskStatus(pool: Pool, input: {
  organizationId: string; actorUserId: string; taskId: string; status: string;
}) {
  if (!["todo", "in_progress", "done", "cancelled"].includes(input.status)) {
    throw new ProjectsError(422, "Nieznany status zadania.");
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update project_tasks set status = $3, updated_at = now()
        where id = $1 and organization_id = $2 returning *`,
      [input.taskId, input.organizationId, input.status]);
    if (!rows[0]) throw new ProjectsError(404, "Zadanie nie istnieje w tej organizacji.");
    await audit(client, input.organizationId, input.actorUserId,
      "project.task.status", input.taskId, { status: input.status });
    return mapTask({ ...(rows[0] as Row), assignee_name: null });
  });
}

export async function setRate(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string;
  employeeId: string | null; billableRateMinor: number; costRateMinor: number;
}) {
  assertMinor(input.billableRateMinor, "Stawka fakturowalna");
  assertMinor(input.costRateMinor, "Stawka kosztowa");
  return inTransaction(pool, async (client) => {
    await loadProjectRow(client, input.organizationId, input.projectId);
    await assertLinked(client, input.organizationId, "employees", input.employeeId, "Pracownik");
    const { rows } = await client.query(
      `insert into project_rates
         (organization_id, project_id, employee_id, billable_rate_minor,
          cost_rate_minor, created_by)
       values ($1,$2,$3,$4,$5,$6)
       on conflict (project_id, employee_id)
       do update set billable_rate_minor = excluded.billable_rate_minor,
                     cost_rate_minor = excluded.cost_rate_minor,
                     updated_at = now()
       returning *`,
      [input.organizationId, input.projectId, input.employeeId,
       input.billableRateMinor, input.costRateMinor, input.actorUserId]);
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "project.rate.set", row.id as string, {
        billableRateMinor: String(input.billableRateMinor),
        costRateMinor: String(input.costRateMinor),
      });
    return {
      id: row.id as string,
      projectId: row.project_id as string,
      employeeId: (row.employee_id as string | null) ?? null,
      billableRateMinor: num(row.billable_rate_minor),
      costRateMinor: num(row.cost_rate_minor),
    };
  });
}

// ---------------------------------------------------------------------------
// Czas pracy
// ---------------------------------------------------------------------------

async function resolveEntryRates(
  db: Db, organizationId: string, project: Row, employeeId: string | null,
): Promise<{ billableRateMinor: number | null; costRateMinor: number | null }> {
  let employeeRate: { billableRateMinor: number; costRateMinor: number } | null = null;
  let projectRate: { billableRateMinor: number; costRateMinor: number } | null = null;
  const { rows } = await db.query(
    `select employee_id, billable_rate_minor, cost_rate_minor
       from project_rates where organization_id = $1 and project_id = $2`,
    [organizationId, project.id as string]);
  for (const row of rows as Row[]) {
    const entry = {
      billableRateMinor: num(row.billable_rate_minor),
      costRateMinor: num(row.cost_rate_minor),
    };
    if (employeeId && row.employee_id === employeeId) employeeRate = entry;
    if (row.employee_id === null) projectRate = entry;
  }
  const resolved = resolveRates({
    employeeRate, projectRate,
    defaultBillableRateMinor: numOrNull(project.default_billable_rate_minor),
    defaultCostRateMinor: numOrNull(project.default_cost_rate_minor),
  });
  return { billableRateMinor: resolved.billableRateMinor, costRateMinor: resolved.costRateMinor };
}

const TIME_ENTRY_SELECT = `t.*,
  trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')) as employee_name`;
const TIME_ENTRY_JOINS = `left join employees e
  on e.id = t.employee_id and e.organization_id = t.organization_id`;

async function loadTimeEntry(db: Db, organizationId: string, entryId: string) {
  const { rows } = await db.query(
    `select ${TIME_ENTRY_SELECT} from time_entries t ${TIME_ENTRY_JOINS}
      where t.id = $1 and t.organization_id = $2`,
    [entryId, organizationId]);
  if (!rows[0]) throw new ProjectsError(404, "Wpis czasu nie istnieje w tej organizacji.");
  return mapTimeEntry(rows[0] as Row);
}

export async function addTimeEntry(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string;
  taskId: string | null; employeeId: string | null;
  entryDate: string; minutes: number; billable: boolean; note: string | null;
}) {
  assertDate(input.entryDate, "Data wpisu czasu");
  assertMinutes(input.minutes, "Czas pracy");
  if (input.minutes === 0) {
    throw new ProjectsError(422, "Wpis ręczny wymaga czasu większego od zera (timer ma osobną akcję).");
  }
  return inTransaction(pool, async (client) => {
    const project = await loadProjectRow(client, input.organizationId, input.projectId);
    await assertLinked(client, input.organizationId, "employees", input.employeeId, "Pracownik");
    if (input.taskId) {
      const { rows } = await client.query(
        `select id from project_tasks
          where id = $1 and organization_id = $2 and project_id = $3`,
        [input.taskId, input.organizationId, input.projectId]);
      if (!rows[0]) throw new ProjectsError(404, "Zadanie nie istnieje w tym projekcie.");
    }
    const rates = await resolveEntryRates(client, input.organizationId, project, input.employeeId);
    const { rows } = await client.query(
      `insert into time_entries
         (organization_id, project_id, task_id, employee_id, user_id,
          entry_date, minutes, billable, hourly_rate_minor,
          cost_rate_minor, note, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$5) returning id`,
      [input.organizationId, input.projectId, input.taskId, input.employeeId,
       input.actorUserId, input.entryDate, input.minutes, input.billable,
       rates.billableRateMinor, rates.costRateMinor, input.note]);
    const id = (rows[0] as Row).id as string;
    await audit(client, input.organizationId, input.actorUserId,
      "project.time.created", id, { minutes: String(input.minutes) });
    return loadTimeEntry(client, input.organizationId, id);
  });
}

export async function startTimer(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string;
  taskId: string | null; employeeId: string | null;
  billable: boolean; note: string | null;
}) {
  return inTransaction(pool, async (client) => {
    const project = await loadProjectRow(client, input.organizationId, input.projectId);
    await assertLinked(client, input.organizationId, "employees", input.employeeId, "Pracownik");
    if (input.taskId) {
      const { rows } = await client.query(
        `select id from project_tasks
          where id = $1 and organization_id = $2 and project_id = $3`,
        [input.taskId, input.organizationId, input.projectId]);
      if (!rows[0]) throw new ProjectsError(404, "Zadanie nie istnieje w tym projekcie.");
    }
    const { rows: running } = await client.query(
      `select id from time_entries
        where organization_id = $1 and user_id = $2 and timer_started_at is not null`,
      [input.organizationId, input.actorUserId]);
    if (running[0]) {
      throw new ProjectsError(409, "Masz już uruchomiony timer; zatrzymaj go przed startem kolejnego.");
    }
    const rates = await resolveEntryRates(client, input.organizationId, project, input.employeeId);
    const { rows } = await client.query(
      `insert into time_entries
         (organization_id, project_id, task_id, employee_id, user_id,
          entry_date, minutes, timer_started_at, billable,
          hourly_rate_minor, cost_rate_minor, note, created_by)
       values ($1,$2,$3,$4,$5, current_date, 0, now(), $6, $7, $8, $9, $5)
       returning id`,
      [input.organizationId, input.projectId, input.taskId, input.employeeId,
       input.actorUserId, input.billable, rates.billableRateMinor,
       rates.costRateMinor, input.note]);
    const id = (rows[0] as Row).id as string;
    await audit(client, input.organizationId, input.actorUserId,
      "project.time.timer_started", id, {});
    return loadTimeEntry(client, input.organizationId, id);
  });
}

export async function stopTimer(pool: Pool, input: {
  organizationId: string; actorUserId: string; entryId: string;
}) {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `select * from time_entries where id = $1 and organization_id = $2 for update`,
      [input.entryId, input.organizationId]);
    const row = rows[0] as Row | undefined;
    if (!row) throw new ProjectsError(404, "Wpis czasu nie istnieje w tej organizacji.");
    if (!row.timer_started_at) {
      throw new ProjectsError(422, "Wpis nie ma uruchomionego timera.");
    }
    const minutes = Math.max(1,
      timerMinutes((row.timer_started_at as Date).toISOString(), new Date().toISOString()));
    await client.query(
      `update time_entries
          set minutes = $3, timer_started_at = null, updated_at = now()
        where id = $1 and organization_id = $2`,
      [input.entryId, input.organizationId, minutes]);
    await audit(client, input.organizationId, input.actorUserId,
      "project.time.timer_stopped", input.entryId, { minutes: String(minutes) });
    return loadTimeEntry(client, input.organizationId, input.entryId);
  });
}

async function transitionTimeEntry(pool: Pool, input: {
  organizationId: string; actorUserId: string; entryId: string;
  from: readonly TimeEntryStatus[]; to: TimeEntryStatus; action: string;
}) {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `select * from time_entries where id = $1 and organization_id = $2 for update`,
      [input.entryId, input.organizationId]);
    const row = rows[0] as Row | undefined;
    if (!row) throw new ProjectsError(404, "Wpis czasu nie istnieje w tej organizacji.");
    if (row.timer_started_at) {
      throw new ProjectsError(422, "Najpierw zatrzymaj timer tego wpisu.");
    }
    if (row.invoice_id) {
      throw new ProjectsError(422, "Wpis jest już na fakturze i nie zmienia statusu.");
    }
    if (!input.from.includes(row.status as TimeEntryStatus)) {
      throw new ProjectsError(422,
        `Nie można zmienić statusu wpisu z ${String(row.status)} na ${input.to}.`);
    }
    await client.query(
      `update time_entries
          set status = $3,
              approved_by = case when $3 = 'approved' then $4 else approved_by end,
              approved_at = case when $3 = 'approved' then now()
                                 when $3 = 'rejected' then null
                                 else approved_at end,
              updated_at = now()
        where id = $1 and organization_id = $2`,
      [input.entryId, input.organizationId, input.to, input.actorUserId]);
    await audit(client, input.organizationId, input.actorUserId,
      input.action, input.entryId, { status: input.to });
    return loadTimeEntry(client, input.organizationId, input.entryId);
  });
}

export function submitTimeEntry(pool: Pool, input: {
  organizationId: string; actorUserId: string; entryId: string;
}) {
  return transitionTimeEntry(pool, {
    ...input, from: ["draft", "rejected"], to: "submitted",
    action: "project.time.submitted",
  });
}

export function approveTimeEntry(pool: Pool, input: {
  organizationId: string; actorUserId: string; entryId: string;
}) {
  return transitionTimeEntry(pool, {
    ...input, from: ["submitted"], to: "approved",
    action: "project.time.approved",
  });
}

export function rejectTimeEntry(pool: Pool, input: {
  organizationId: string; actorUserId: string; entryId: string;
}) {
  return transitionTimeEntry(pool, {
    ...input, from: ["submitted"], to: "rejected",
    action: "project.time.rejected",
  });
}

export async function addProjectCost(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string;
  kind: string; entryDate: string; amountMinor: number;
  title: string; documentId: string | null;
}) {
  if (!["cost", "revenue"].includes(input.kind)) {
    throw new ProjectsError(422, "Rodzaj wpisu musi być cost albo revenue.");
  }
  assertDate(input.entryDate, "Data wpisu");
  assertMinor(input.amountMinor, "Kwota wpisu");
  if (input.amountMinor === 0) throw new ProjectsError(422, "Kwota wpisu musi być dodatnia.");
  const title = input.title.trim();
  if (title.length < 2) throw new ProjectsError(422, "Podaj tytuł wpisu.");
  return inTransaction(pool, async (client) => {
    await loadProjectRow(client, input.organizationId, input.projectId);
    await assertLinked(client, input.organizationId, "documents", input.documentId, "Dokument");
    const { rows } = await client.query(
      `insert into project_costs
         (organization_id, project_id, kind, entry_date, amount_minor,
          title, document_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [input.organizationId, input.projectId, input.kind, input.entryDate,
       input.amountMinor, title, input.documentId, input.actorUserId]);
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "project.cost.created", row.id as string, {
        kind: input.kind, amountMinor: String(input.amountMinor),
      });
    return {
      id: row.id as string,
      projectId: row.project_id as string,
      kind: row.kind as string,
      entryDate: dateOrNull(row.entry_date) as string,
      amountMinor: num(row.amount_minor),
      title: row.title as string,
      documentId: (row.document_id as string | null) ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Fakturowanie zatwierdzonego czasu
// ---------------------------------------------------------------------------

export async function billTime(pool: Pool, input: {
  organizationId: string; actorUserId: string; projectId: string;
  entryIds: readonly string[] | null; issueDate: string;
  vatRate: string; paymentDueDate: string | null;
}) {
  assertDate(input.issueDate, "Data wystawienia faktury");
  if (input.paymentDueDate) assertDate(input.paymentDueDate, "Termin płatności");
  const vatRate = input.vatRate as LineVatRate;
  if (!["23", "8", "5", "0", "zw"].includes(vatRate)) {
    throw new ProjectsError(422, "Nieznana stawka VAT pozycji faktury.");
  }
  const project = await loadProjectRow(pool, input.organizationId, input.projectId);
  const projectView = mapProject(project);
  if (!projectView.counterpartyId) {
    throw new ProjectsError(422,
      "Projekt nie ma klienta (kontrahenta) — nie ma komu wystawić faktury za czas.");
  }
  // Sprzedawca z danych organizacji (jak sellerOf dla faktur
  // zaliczkowych); brak kompletu = jawny 422, nigdy puste pola.
  const { rows: orgRows } = await pool.query(
    `select legal_name, nip, address_line1, address_line2
       from organizations where id = $1`,
    [input.organizationId]);
  const org = orgRows[0] as Row;
  const sellerName = (org.legal_name as string | null) ?? "";
  const sellerNip = ((org.nip as string | null) ?? "").replace(/[\s-]/g, "");
  const sellerAddressLine1 = (org.address_line1 as string | null) ?? "";
  if (sellerName.length < 2 || !sellerNip || !sellerAddressLine1) {
    throw new ProjectsError(422,
      "Brak danych sprzedawcy (nazwa, NIP, adres) — uzupełnij dane organizacji przed fakturowaniem czasu.");
  }
  const { rows: cpRows } = await pool.query(
    `select * from counterparties where id = $1 and organization_id = $2`,
    [projectView.counterpartyId, input.organizationId]);
  const cp = cpRows[0] as Row;

  // Blokada sesyjna per projekt: rownolegle fakturowanie tego samego
  // czasu jest niemozliwe (drugi przebieg zobaczy invoice_id i 422).
  const lockClient = await pool.connect();
  try {
    await lockClient.query("select pg_advisory_lock(hashtext($1))", [
      `bill-time:${input.organizationId}:${input.projectId}`,
    ]);
    const { rows: entries } = await lockClient.query(
      `select * from time_entries
        where organization_id = $1 and project_id = $2
          and status = 'approved' and billable = true and invoice_id is null
          and timer_started_at is null
          and ($3::uuid[] is null or id = any($3::uuid[]))
        order by entry_date, created_at`,
      [input.organizationId, input.projectId,
       input.entryIds && input.entryIds.length > 0 ? [...input.entryIds] : null]);
    if (entries.length === 0) {
      throw new ProjectsError(422,
        "Brak zatwierdzonego, niezafakturowanego czasu fakturowalnego w tym projekcie.");
    }
    let drafts;
    try {
      drafts = groupBillableEntries((entries as Row[]).map((row) => ({
        id: row.id as string,
        minutes: num(row.minutes),
        hourlyRateMinor: numOrNull(row.hourly_rate_minor),
      })));
    } catch (error) {
      throw new ProjectsError(422, (error as Error).message);
    }
    const lines = drafts.map((draft) => ({
      name: `Czas pracy — projekt ${projectView.name} (${draft.minutes} min, stawka ${draft.unitNetMinor} gr/h)`,
      unit: "godz.",
      quantityMilli: draft.quantityMilli,
      unitNetMinor: draft.unitNetMinor,
      vatRate,
    }));
    const totals = computeInvoice(lines);
    let invoice;
    try {
      invoice = await createInvoice(pool, {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        invoice: {
          sellerName,
          sellerNip,
          sellerAddressLine1,
          sellerAddressLine2: (org.address_line2 as string | null) ?? null,
          buyerName: cp.name as string,
          buyerNip: (cp.nip as string | null) ?? null,
          buyerAddressLine1: (cp.address_line1 as string | null) ?? null,
          buyerAddressLine2: (cp.address_line2 as string | null) ?? null,
          issueDate: input.issueDate,
          saleDate: input.issueDate,
          paymentDueDate: input.paymentDueDate,
          exemptionBasis: vatRate === "zw"
            ? "Zwolnienie z VAT (podstawa do uzupełnienia w profilu podatnika)"
            : null,
          lines,
        },
        totals,
      });
    } catch (error) {
      if (error instanceof InvoiceError) {
        throw new ProjectsError(error.status, error.message);
      }
      throw error;
    }
    const entryIds = drafts.flatMap((draft) => draft.entryIds);
    await lockClient.query("begin");
    try {
      const { rowCount } = await lockClient.query(
        `update time_entries set invoice_id = $3, updated_at = now()
          where organization_id = $1 and invoice_id is null
            and id = any($2::uuid[])`,
        [input.organizationId, entryIds, invoice.id]);
      if (rowCount !== entryIds.length) {
        throw new ProjectsError(409,
          "Część wpisów czasu została zafakturowana równolegle; sprawdź faktury projektu.");
      }
      await appendAudit(lockClient, {
        organizationId: input.organizationId, actor: input.actorUserId,
        occurredAt: new Date().toISOString(),
        action: "project.time.billed", subject: input.projectId,
        details: {
          invoiceId: invoice.id, invoiceNumber: invoice.number,
          entries: String(entryIds.length), netMinor: String(totals.netMinor),
        },
      });
      await lockClient.query("commit");
    } catch (error) {
      await lockClient.query("rollback").catch(() => undefined);
      throw error;
    }
    return {
      invoice: {
        id: invoice.id, number: invoice.number,
        netMinor: totals.netMinor, vatMinor: totals.vatMinor,
        grossMinor: totals.grossMinor,
      },
      entriesBilled: entryIds.length,
      lines: drafts.map((draft) => ({
        minutes: draft.minutes, unitNetMinor: draft.unitNetMinor,
        netMinor: draft.netMinor,
      })),
    };
  } finally {
    await lockClient.query("select pg_advisory_unlock(hashtext($1))", [
      `bill-time:${input.organizationId}:${input.projectId}`,
    ]).catch(() => undefined);
    lockClient.release();
  }
}

// ---------------------------------------------------------------------------
// Przegląd: rentowność, budżet, ewidencja czasu pracy
// ---------------------------------------------------------------------------

async function projectAggregates(db: Db, organizationId: string, projectId: string) {
  const { rows: entryRows } = await db.query(
    `select minutes, billable, hourly_rate_minor, cost_rate_minor,
            invoice_id is not null as invoiced
       from time_entries
      where organization_id = $1 and project_id = $2
        and status = 'approved' and timer_started_at is null`,
    [organizationId, projectId]);
  const { rows: costRows } = await db.query(
    `select kind, coalesce(sum(amount_minor), 0) as total
       from project_costs where organization_id = $1 and project_id = $2
      group by kind`,
    [organizationId, projectId]);
  const { rows: invoiceRows } = await db.query(
    `select coalesce(sum(si.net_minor), 0) as total
       from sales_invoices si
      where si.organization_id = $1
        and si.id in (select distinct invoice_id from time_entries
                       where organization_id = $1 and project_id = $2
                         and invoice_id is not null)`,
    [organizationId, projectId]);
  const { rows: usedRows } = await db.query(
    `select coalesce(sum(minutes), 0) as minutes
       from time_entries
      where organization_id = $1 and project_id = $2
        and status in ('submitted', 'approved') and timer_started_at is null`,
    [organizationId, projectId]);
  let directCostMinor = 0;
  let otherRevenueMinor = 0;
  for (const row of costRows as Row[]) {
    if (row.kind === "cost") directCostMinor = num(row.total);
    if (row.kind === "revenue") otherRevenueMinor = num(row.total);
  }
  const profitability = projectProfitability({
    entries: (entryRows as Row[]).map((row) => ({
      minutes: num(row.minutes),
      billable: Boolean(row.billable),
      hourlyRateMinor: numOrNull(row.hourly_rate_minor),
      costRateMinor: numOrNull(row.cost_rate_minor),
      invoiced: Boolean(row.invoiced),
    })),
    invoiceRevenueMinor: num((invoiceRows[0] as Row | undefined)?.total),
    otherRevenueMinor,
    directCostMinor,
  });
  return { profitability, usedMinutes: num((usedRows[0] as Row | undefined)?.minutes) };
}

export async function getProjects(pool: Pool, organizationId: string, options: {
  projectId?: string; registerMonth?: string;
} = {}) {
  const { rows: projectRows } = await pool.query(
    `select ${PROJECT_COLUMNS} from projects p ${PROJECT_JOINS}
      where p.organization_id = $1 order by p.created_at desc`,
    [organizationId]);
  const projects = [];
  for (const row of projectRows as Row[]) {
    const view = mapProject(row);
    const { profitability, usedMinutes } = await projectAggregates(
      pool, organizationId, view.id);
    const budget = projectBudgetUsage({
      budgetMinutes: view.budgetMinutes,
      budgetCostMinor: view.budgetCostMinor,
      usedMinutes,
      usedCostMinor: profitability.totalCostMinor,
      thresholdBps: view.alertThresholdBps,
    });
    projects.push({ ...view, profitability, budget });
  }
  const selectedId = options.projectId
    ?? (projects[0]?.id ?? null);
  let detail: unknown = null;
  if (selectedId) {
    const { rows: milestones } = await pool.query(
      `select * from project_milestones
        where organization_id = $1 and project_id = $2
        order by due_date nulls last, created_at`,
      [organizationId, selectedId]);
    const { rows: tasks } = await pool.query(
      `select t.*, trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')) as assignee_name
         from project_tasks t
         left join employees e
           on e.id = t.assignee_employee_id and e.organization_id = t.organization_id
        where t.organization_id = $1 and t.project_id = $2
        order by t.due_date nulls last, t.created_at`,
      [organizationId, selectedId]);
    const { rows: rates } = await pool.query(
      `select r.*, trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')) as employee_name
         from project_rates r
         left join employees e
           on e.id = r.employee_id and e.organization_id = r.organization_id
        where r.organization_id = $1 and r.project_id = $2
        order by r.employee_id nulls first`,
      [organizationId, selectedId]);
    const { rows: entries } = await pool.query(
      `select ${TIME_ENTRY_SELECT} from time_entries t ${TIME_ENTRY_JOINS}
        where t.organization_id = $1 and t.project_id = $2
        order by t.entry_date desc, t.created_at desc limit 200`,
      [organizationId, selectedId]);
    const { rows: costs } = await pool.query(
      `select * from project_costs
        where organization_id = $1 and project_id = $2
        order by entry_date desc, created_at desc limit 200`,
      [organizationId, selectedId]);
    detail = {
      projectId: selectedId,
      milestones: (milestones as Row[]).map(mapMilestone),
      tasks: (tasks as Row[]).map(mapTask),
      rates: (rates as Row[]).map((row) => ({
        id: row.id as string,
        employeeId: (row.employee_id as string | null) ?? null,
        employeeName: (row.employee_name as string | null) ?? null,
        billableRateMinor: num(row.billable_rate_minor),
        costRateMinor: num(row.cost_rate_minor),
      })),
      timeEntries: (entries as Row[]).map(mapTimeEntry),
      costs: (costs as Row[]).map((row) => ({
        id: row.id as string,
        kind: row.kind as string,
        entryDate: dateOrNull(row.entry_date) as string,
        amountMinor: num(row.amount_minor),
        title: row.title as string,
        documentId: (row.document_id as string | null) ?? null,
      })),
    };
  }

  // Ewidencja czasu pracy (KP) za miesiąc: minuty per pracownik/dzień
  // z zatwierdzonego i zgłoszonego czasu + nieobecności HR.
  const month = options.registerMonth ?? today().slice(0, 7);
  const monthStart = `${month}-01`;
  const { rows: registerRows } = await pool.query(
    `select t.employee_id, t.entry_date,
            trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')) as employee_name,
            coalesce(sum(t.minutes), 0) as minutes
       from time_entries t
       left join employees e
         on e.id = t.employee_id and e.organization_id = t.organization_id
      where t.organization_id = $1 and t.employee_id is not null
        and t.status in ('submitted', 'approved')
        and t.timer_started_at is null
        and t.entry_date >= $2::date
        and t.entry_date < ($2::date + interval '1 month')
      group by t.employee_id, t.entry_date, employee_name
      order by employee_name, t.entry_date`,
    [organizationId, monthStart]);
  const { rows: absenceRows } = await pool.query(
    `select employee_id, kind, start_date, end_date from employee_absences
      where organization_id = $1
        and start_date < ($2::date + interval '1 month')
        and end_date >= $2::date`,
    [organizationId, monthStart]);
  const registerByEmployee = new Map<string, {
    employeeId: string; employeeName: string;
    days: ReturnType<typeof workRegisterDay>[]; totalMinutes: number;
    overtimeMinutes: number; absenceDays: number;
  }>();
  const absenceKindByKey = new Map<string, string>();
  for (const row of absenceRows as Row[]) {
    const start = dateOrNull(row.start_date) as string;
    const end = dateOrNull(row.end_date) as string;
    for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86400000) {
      const date = new Date(t).toISOString().slice(0, 10);
      if (date.startsWith(month)) {
        absenceKindByKey.set(`${row.employee_id as string}|${date}`, row.kind as string);
      }
    }
  }
  for (const row of registerRows as Row[]) {
    const employeeId = row.employee_id as string;
    const date = dateOrNull(row.entry_date) as string;
    const day = workRegisterDay(date, num(row.minutes),
      absenceKindByKey.get(`${employeeId}|${date}`) ?? null);
    const bucket = registerByEmployee.get(employeeId) ?? {
      employeeId, employeeName: (row.employee_name as string) || "",
      days: [], totalMinutes: 0, overtimeMinutes: 0, absenceDays: 0,
    };
    bucket.days.push(day);
    bucket.totalMinutes += day.workedMinutes;
    bucket.overtimeMinutes += day.overtimeMinutes;
    registerByEmployee.set(employeeId, bucket);
  }
  for (const bucket of registerByEmployee.values()) {
    bucket.absenceDays = bucket.days.filter((d) => d.absenceKind !== null).length;
  }
  const absenceSummary = (absenceRows as Row[]).map((row) => {
    const start = dateOrNull(row.start_date) as string;
    const end = dateOrNull(row.end_date) as string;
    return {
      employeeId: row.employee_id as string,
      kind: row.kind as string,
      startDate: start, endDate: end,
      workingDays: workingDays(start, end),
    };
  });

  const { rows: employees } = await pool.query(
    `select id, first_name, last_name from employees
      where organization_id = $1 and status = 'active' order by last_name, first_name`,
    [organizationId]);
  const { rows: counterparties } = await pool.query(
    `select id, name from counterparties where organization_id = $1 order by name`,
    [organizationId]);
  const { rows: centers } = await pool.query(
    `select id, code, name from cost_centers
      where organization_id = $1 and is_active = true order by code`,
    [organizationId]);
  const { rows: grantProjects } = await pool.query(
    `select id, name from grant_projects where organization_id = $1 order by created_at desc`,
    [organizationId]);

  const alerts = projects
    .filter((p) => p.budget.alert !== "none")
    .map((p) => ({
      projectId: p.id, projectName: p.name, alert: p.budget.alert,
      usedMinutesPercent: p.budget.usedMinutesPercent,
      usedCostPercent: p.budget.usedCostPercent,
    }));
  const negativeMargin = projects
    .filter((p) => p.profitability.revenueMinor > 0 && p.profitability.marginMinor < 0)
    .map((p) => ({
      projectId: p.id, projectName: p.name,
      marginMinor: p.profitability.marginMinor,
      marginPercent: p.profitability.marginPercent,
    }));

  return {
    projects,
    detail,
    alerts,
    negativeMargin,
    register: {
      month,
      employees: [...registerByEmployee.values()],
      absences: absenceSummary,
    },
    employees: (employees as Row[]).map((row) => ({
      id: row.id as string,
      name: `${row.first_name as string} ${row.last_name as string}`,
    })),
    counterparties: (counterparties as Row[]).map((row) => ({
      id: row.id as string, name: row.name as string,
    })),
    costCenters: (centers as Row[]).map((row) => ({
      id: row.id as string, code: row.code as string, name: row.name as string,
    })),
    grantProjects: (grantProjects as Row[]).map((row) => ({
      id: row.id as string, name: row.name as string,
    })),
    notesPl: [
      "Rentowność liczona z zatwierdzonego czasu (stawki kosztowe), faktur wygenerowanych z czasu i jawnych wpisów kosztów/przychodów.",
      "Ewidencja czasu pracy ma charakter podstawowy (KP): minuty per dzień i nieobecności HR; nie zastępuje rozliczenia płacowego.",
    ],
  };
}

// ---------------------------------------------------------------------------
// Kontekst agentów CFO/STRATEGIST
// ---------------------------------------------------------------------------

export async function loadProjectsAgentContext(
  pool: Pool,
  organizationId: string,
) {
  const data = await getProjects(pool, organizationId);
  if (data.projects.length === 0) return null;
  const unbilled = data.projects
    .filter((p) => p.profitability.unbilledMinor > 0)
    .map((p) => ({
      projectId: p.id, projectName: p.name,
      unbilledMinor: p.profitability.unbilledMinor,
    }));
  const overdueTasks: { projectName: string; title: string; dueDate: string }[] = [];
  const todayStr = today();
  const { rows } = await pool.query(
    `select p.name as project_name, t.title, t.due_date
       from project_tasks t
       join projects p on p.id = t.project_id and p.organization_id = t.organization_id
      where t.organization_id = $1 and t.status in ('todo', 'in_progress')
        and t.due_date is not null and t.due_date < $2::date
      order by t.due_date limit 20`,
    [organizationId, todayStr]);
  for (const row of rows as Row[]) {
    overdueTasks.push({
      projectName: row.project_name as string,
      title: row.title as string,
      dueDate: dateOrNull(row.due_date) as string,
    });
  }
  if (data.alerts.length === 0 && data.negativeMargin.length === 0
    && unbilled.length === 0 && overdueTasks.length === 0) {
    return null;
  }
  return {
    alerts: data.alerts,
    negativeMargin: data.negativeMargin,
    unbilled,
    overdueTasks,
  };
}
