import type { Pool, PoolClient } from "pg";
import type { NgoAgentContext } from "@/domain/agents";
import {
  buildGrantReport,
  checkAllocation,
  grantFirewall,
  renderGrantReportCsv,
  renderGrantReportHtml,
  summarizeProject,
  validateBudgetLineInput,
  validateDonationInput,
  validateProjectInput,
  validateTrancheInput,
  type AllocationSourceType,
  type BudgetLine,
  type DonationInput,
  type FundingSource,
  type GrantFirewall,
  type GrantProject,
  type GrantProjectInput,
  type GrantReport,
  type ProjectSummary,
  type TrancheInput,
} from "@/domain/ngo";
import { appendAudit } from "@/server/audit";

/**
 * SALDO FOUNDATION service: grant projects, budget lines, tranches, cost
 * allocations with deterministic eligibility, donations and reporting
 * deadlines. Available only to kind=ngo organizations — other kinds get
 * an explicit message, never a fake empty module. Every mutation is
 * audited inside its transaction.
 */

export class NgoError extends Error {
  readonly status: number;
  readonly errors?: Record<string, string>;
  constructor(status: number, message: string, errors?: Record<string, string>) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

export async function requireNgoOrganization(
  pool: Pool,
  organizationId: string,
): Promise<{ id: string; legalName: string }> {
  const { rows } = await pool.query(
    `select id, kind, legal_name from organizations where id = $1`,
    [organizationId],
  );
  const row = rows[0] as
    | { id: string; kind: string; legal_name: string }
    | undefined;
  if (!row) throw new NgoError(404, "Nie znaleziono organizacji.");
  if (row.kind !== "ngo") {
    throw new NgoError(
      422,
      "Funkcje SALDO FOUNDATION (projekty grantowe, Grant Firewall, darowizny) są dostępne dla organizacji NGO (fundacje i stowarzyszenia). Ta organizacja ma inny rodzaj — załóż organizację NGO, aby korzystać z profilu SALDO FOUNDATION 499 zł brutto/mies.",
    );
  }
  return { id: row.id, legalName: row.legal_name };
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
    organizationId,
    actor: actorUserId,
    action,
    subject,
    occurredAt: new Date().toISOString(),
    details,
  });
}

async function inTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- Projects ------------------------------ */

interface ProjectRow {
  id: string;
  organization_id: string;
  name: string;
  grantor: string;
  contract_number: string | null;
  period_start: string;
  period_end: string;
  grant_amount_minor: string;
  own_contribution_required_minor: string;
  own_contribution_required_bps: number | null;
  indirect_cost_limit_bps: number | null;
  status: GrantProject["status"];
  created_at: string | Date;
  updated_at: string | Date;
}

const PROJECT_COLUMNS = `id, organization_id, name, grantor, contract_number,
  period_start::text as period_start, period_end::text as period_end,
  grant_amount_minor, own_contribution_required_minor,
  own_contribution_required_bps, indirect_cost_limit_bps, status,
  created_at, updated_at`;

function toProject(row: ProjectRow): GrantProject & {
  createdAt: string;
  updatedAt: string;
} {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    grantor: row.grantor,
    contractNumber: row.contract_number,
    periodStart: String(row.period_start).slice(0, 10),
    periodEnd: String(row.period_end).slice(0, 10),
    grantAmountMinor: Number(row.grant_amount_minor),
    ownContributionRequiredMinor: Number(row.own_contribution_required_minor),
    ownContributionRequiredBps: row.own_contribution_required_bps,
    indirectCostLimitBps: row.indirect_cost_limit_bps,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

interface BudgetLineRow {
  id: string;
  project_id: string;
  category: string;
  name: string;
  limit_minor: string;
  is_indirect: boolean;
}

function toBudgetLine(row: BudgetLineRow): BudgetLine {
  return {
    id: row.id,
    projectId: row.project_id,
    category: row.category,
    name: row.name,
    limitMinor: Number(row.limit_minor),
    isIndirect: row.is_indirect,
  };
}

interface TrancheRow {
  id: string;
  project_id: string;
  label: string;
  planned_date: string;
  planned_amount_minor: string;
  received_date: string | null;
  received_amount_minor: string | null;
  transaction_id: string | null;
}

export interface Tranche extends TrancheInput {
  readonly id: string;
  readonly projectId: string;
  readonly transactionId: string | null;
}

function toTranche(row: TrancheRow): Tranche {
  return {
    id: row.id,
    projectId: row.project_id,
    label: row.label,
    plannedDate: String(row.planned_date).slice(0, 10),
    plannedAmountMinor: Number(row.planned_amount_minor),
    receivedDate: row.received_date
      ? String(row.received_date).slice(0, 10)
      : null,
    receivedAmountMinor:
      row.received_amount_minor === null
        ? null
        : Number(row.received_amount_minor),
    transactionId: row.transaction_id,
  };
}

export interface AllocationRecord {
  readonly id: string;
  readonly projectId: string;
  readonly budgetLineId: string;
  readonly sourceType: AllocationSourceType;
  readonly documentId: string | null;
  readonly evidenceId: string | null;
  readonly journalEntryId: string | null;
  readonly transactionId: string | null;
  readonly allocatedMinor: number;
  readonly fundingSource: FundingSource;
  readonly costDate: string;
  readonly description: string;
  readonly eligibilityStatus: "eligible" | "rejected";
  readonly eligibilityReasons: readonly string[];
  readonly eligibilityWarnings: readonly string[];
  readonly createdAt: string;
}

interface AllocationRow {
  id: string;
  project_id: string;
  budget_line_id: string;
  source_type: AllocationSourceType;
  document_id: string | null;
  evidence_id: string | null;
  journal_entry_id: string | null;
  transaction_id: string | null;
  allocated_minor: string;
  funding_source: FundingSource;
  cost_date: string;
  description: string;
  eligibility_status: "eligible" | "rejected";
  eligibility_reasons: string[];
  eligibility_warnings: string[];
  created_at: string | Date;
}

function toAllocation(row: AllocationRow): AllocationRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    budgetLineId: row.budget_line_id,
    sourceType: row.source_type,
    documentId: row.document_id,
    evidenceId: row.evidence_id,
    journalEntryId: row.journal_entry_id,
    transactionId: row.transaction_id,
    allocatedMinor: Number(row.allocated_minor),
    fundingSource: row.funding_source,
    costDate: String(row.cost_date).slice(0, 10),
    description: row.description,
    eligibilityStatus: row.eligibility_status,
    eligibilityReasons: row.eligibility_reasons ?? [],
    eligibilityWarnings: row.eligibility_warnings ?? [],
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const ALLOCATION_COLUMNS = `a.id, a.project_id, a.budget_line_id, a.source_type,
  a.document_id, d.evidence_id, a.journal_entry_id, a.transaction_id,
  a.allocated_minor, a.funding_source, a.cost_date::text as cost_date,
  a.description, a.eligibility_status, a.eligibility_reasons,
  a.eligibility_warnings, a.created_at`;

async function loadProjectRows(
  pool: Pool,
  organizationId: string,
): Promise<ReturnType<typeof toProject>[]> {
  const { rows } = await pool.query(
    `select ${PROJECT_COLUMNS} from grant_projects
      where organization_id = $1 order by period_end, created_at`,
    [organizationId],
  );
  return (rows as ProjectRow[]).map(toProject);
}

async function loadLines(
  pool: Pool,
  organizationId: string,
): Promise<BudgetLine[]> {
  const { rows } = await pool.query(
    `select id, project_id, category, name, limit_minor, is_indirect
       from grant_budget_lines where organization_id = $1
      order by ordinal, created_at`,
    [organizationId],
  );
  return (rows as BudgetLineRow[]).map(toBudgetLine);
}

async function loadTranches(pool: Pool, organizationId: string): Promise<Tranche[]> {
  const { rows } = await pool.query(
    `select id, project_id, label, planned_date::text as planned_date,
            planned_amount_minor, received_date::text as received_date,
            received_amount_minor, transaction_id
       from grant_tranches where organization_id = $1
      order by planned_date`,
    [organizationId],
  );
  return (rows as TrancheRow[]).map(toTranche);
}

async function loadAllocations(
  pool: Pool,
  organizationId: string,
): Promise<AllocationRecord[]> {
  const { rows } = await pool.query(
    `select ${ALLOCATION_COLUMNS}
       from project_cost_allocations a
       left join documents d on d.id = a.document_id
      where a.organization_id = $1
      order by a.cost_date, a.created_at`,
    [organizationId],
  );
  return (rows as AllocationRow[]).map(toAllocation);
}

export interface ProjectWithSummary {
  readonly project: ReturnType<typeof toProject>;
  readonly budgetLines: readonly BudgetLine[];
  readonly tranches: readonly Tranche[];
  readonly summary: ProjectSummary;
}

function withSummary(
  project: ReturnType<typeof toProject>,
  lines: readonly BudgetLine[],
  tranches: readonly Tranche[],
  allocations: readonly AllocationRecord[],
): ProjectWithSummary {
  const projectLines = lines.filter((l) => l.projectId === project.id);
  const projectTranches = tranches.filter((t) => t.projectId === project.id);
  return {
    project,
    budgetLines: projectLines,
    tranches: projectTranches,
    summary: summarizeProject({
      project,
      budgetLines: projectLines,
      tranches: projectTranches,
      allocations: allocations
        .filter((a) => a.projectId === project.id)
        .map((a) => ({
          budgetLineId: a.budgetLineId,
          allocatedMinor: a.allocatedMinor,
          fundingSource: a.fundingSource,
          eligible: a.eligibilityStatus === "eligible",
        })),
    }),
  };
}

export async function listProjects(
  pool: Pool,
  organizationId: string,
): Promise<ProjectWithSummary[]> {
  await requireNgoOrganization(pool, organizationId);
  const [projects, lines, tranches, allocations] = await Promise.all([
    loadProjectRows(pool, organizationId),
    loadLines(pool, organizationId),
    loadTranches(pool, organizationId),
    loadAllocations(pool, organizationId),
  ]);
  return projects.map((p) => withSummary(p, lines, tranches, allocations));
}

export async function getProject(
  pool: Pool,
  organizationId: string,
  projectId: string,
): Promise<
  | (ProjectWithSummary & { allocations: readonly AllocationRecord[] })
  | null
> {
  await requireNgoOrganization(pool, organizationId);
  const projects = await listProjects(pool, organizationId);
  const found = projects.find((p) => p.project.id === projectId);
  if (!found) return null;
  const allocations = (await loadAllocations(pool, organizationId)).filter(
    (a) => a.projectId === projectId,
  );
  return { ...found, allocations };
}

export async function createProject(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<ProjectWithSummary> {
  await requireNgoOrganization(pool, organizationId);
  const validated = validateProjectInput(input);
  if (!validated.ok) {
    throw new NgoError(400, "Popraw dane projektu grantowego.", validated.errors);
  }
  const value: GrantProjectInput = validated.value;
  const project = await inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `insert into grant_projects
         (organization_id, name, grantor, contract_number, period_start,
          period_end, grant_amount_minor, own_contribution_required_minor,
          own_contribution_required_bps, indirect_cost_limit_bps, status,
          created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       returning ${PROJECT_COLUMNS}`,
      [
        organizationId,
        value.name,
        value.grantor,
        value.contractNumber,
        value.periodStart,
        value.periodEnd,
        value.grantAmountMinor,
        value.ownContributionRequiredMinor,
        value.ownContributionRequiredBps,
        value.indirectCostLimitBps,
        value.status,
        actorUserId,
      ],
    );
    const created = toProject(rows[0] as ProjectRow);
    await audit(client, organizationId, actorUserId, "ngo.project_created", created.id, {
      name: created.name,
      grantor: created.grantor,
      grantAmountMinor: String(created.grantAmountMinor),
    });
    return created;
  });
  return withSummary(project, [], [], []);
}

export async function updateProject(
  pool: Pool,
  organizationId: string,
  projectId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<ProjectWithSummary | null> {
  await requireNgoOrganization(pool, organizationId);
  const existing = await getProject(pool, organizationId, projectId);
  if (!existing) return null;
  const merged = { ...existing.project, ...input };
  const validated = validateProjectInput(
    merged as unknown as Record<string, unknown>,
  );
  if (!validated.ok) {
    throw new NgoError(400, "Popraw dane projektu grantowego.", validated.errors);
  }
  const value = validated.value;
  await inTransaction(pool, async (client) => {
    await client.query(
      `update grant_projects set name=$3, grantor=$4, contract_number=$5,
         period_start=$6, period_end=$7, grant_amount_minor=$8,
         own_contribution_required_minor=$9,
         own_contribution_required_bps=$10, indirect_cost_limit_bps=$11,
         status=$12, updated_at=now()
       where organization_id=$1 and id=$2`,
      [
        organizationId,
        projectId,
        value.name,
        value.grantor,
        value.contractNumber,
        value.periodStart,
        value.periodEnd,
        value.grantAmountMinor,
        value.ownContributionRequiredMinor,
        value.ownContributionRequiredBps,
        value.indirectCostLimitBps,
        value.status,
      ],
    );
    await audit(client, organizationId, actorUserId, "ngo.project_updated", projectId, {
      status: value.status,
    });
  });
  return getProject(pool, organizationId, projectId);
}

/* ---------------------------- Budget lines ----------------------------- */

export async function createBudgetLine(
  pool: Pool,
  organizationId: string,
  projectId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<BudgetLine> {
  await requireNgoOrganization(pool, organizationId);
  const validated = validateBudgetLineInput(input);
  if (!validated.ok) {
    throw new NgoError(400, "Popraw linię budżetową.", validated.errors);
  }
  return inTransaction(pool, async (client) => {
    const project = await client.query(
      `select id from grant_projects where organization_id=$1 and id=$2`,
      [organizationId, projectId],
    );
    if (!project.rows[0]) throw new NgoError(404, "Nie znaleziono projektu.");
    const { rows } = await client.query(
      `insert into grant_budget_lines
         (project_id, organization_id, category, name, limit_minor,
          is_indirect, ordinal)
       values ($1,$2,$3,$4,$5,$6,
         (select coalesce(max(ordinal),0)+1 from grant_budget_lines
           where project_id=$1))
       returning id, project_id, category, name, limit_minor, is_indirect`,
      [
        projectId,
        organizationId,
        validated.value.category,
        validated.value.name,
        validated.value.limitMinor,
        validated.value.isIndirect,
      ],
    ).catch((error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        (error as { code?: string }).code === "23505"
      ) {
        throw new NgoError(409, "Linia budżetowa o tej nazwie już istnieje w projekcie.");
      }
      throw error;
    });
    const line = toBudgetLine(rows[0] as BudgetLineRow);
    await audit(client, organizationId, actorUserId, "ngo.budget_line_created", line.id, {
      projectId,
      category: line.category,
      limitMinor: String(line.limitMinor),
    });
    return line;
  });
}

export async function updateBudgetLine(
  pool: Pool,
  organizationId: string,
  projectId: string,
  lineId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<BudgetLine | null> {
  await requireNgoOrganization(pool, organizationId);
  const { rows: existing } = await pool.query(
    `select id, project_id, category, name, limit_minor, is_indirect
       from grant_budget_lines
      where organization_id=$1 and project_id=$2 and id=$3`,
    [organizationId, projectId, lineId],
  );
  if (!existing[0]) return null;
  const current = toBudgetLine(existing[0] as BudgetLineRow);
  const validated = validateBudgetLineInput({ ...current, ...input });
  if (!validated.ok) {
    throw new NgoError(400, "Popraw linię budżetową.", validated.errors);
  }
  const used = await pool.query(
    `select coalesce(sum(allocated_minor),0) as used
       from project_cost_allocations
      where budget_line_id=$1 and eligibility_status='eligible'`,
    [lineId],
  );
  const usedMinor = Number((used.rows[0] as { used: string }).used);
  if (validated.value.limitMinor < usedMinor) {
    throw new NgoError(
      409,
      "Limit linii nie może być niższy niż już zakwalifikowane koszty.",
    );
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update grant_budget_lines set category=$4, name=$5, limit_minor=$6,
         is_indirect=$7, updated_at=now()
       where organization_id=$1 and project_id=$2 and id=$3
       returning id, project_id, category, name, limit_minor, is_indirect`,
      [
        organizationId,
        projectId,
        lineId,
        validated.value.category,
        validated.value.name,
        validated.value.limitMinor,
        validated.value.isIndirect,
      ],
    );
    await audit(client, organizationId, actorUserId, "ngo.budget_line_updated", lineId, {
      projectId,
    });
    return toBudgetLine(rows[0] as BudgetLineRow);
  });
}

export async function deleteBudgetLine(
  pool: Pool,
  organizationId: string,
  projectId: string,
  lineId: string,
  actorUserId: string,
): Promise<boolean> {
  await requireNgoOrganization(pool, organizationId);
  return inTransaction(pool, async (client) => {
    const allocations = await client.query(
      `select count(*)::int as count from project_cost_allocations
        where budget_line_id=$1 and eligibility_status='eligible'`,
      [lineId],
    );
    if (Number((allocations.rows[0] as { count: number }).count) > 0) {
      throw new NgoError(
        409,
        "Nie można usunąć linii z zakwalifikowanymi kosztami.",
      );
    }
    const deleted = await client.query(
      `delete from grant_budget_lines
        where organization_id=$1 and project_id=$2 and id=$3 returning id`,
      [organizationId, projectId, lineId],
    );
    if (!deleted.rows[0]) return false;
    await audit(client, organizationId, actorUserId, "ngo.budget_line_deleted", lineId, {
      projectId,
    });
    return true;
  });
}

/* ------------------------------- Tranches ------------------------------ */

export async function createTranche(
  pool: Pool,
  organizationId: string,
  projectId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<Tranche> {
  await requireNgoOrganization(pool, organizationId);
  const validated = validateTrancheInput(input);
  if (!validated.ok) {
    throw new NgoError(400, "Popraw dane transzy.", validated.errors);
  }
  const transactionId =
    typeof input.transactionId === "string" && input.transactionId
      ? input.transactionId
      : null;
  return inTransaction(pool, async (client) => {
    const project = await client.query(
      `select id from grant_projects where organization_id=$1 and id=$2`,
      [organizationId, projectId],
    );
    if (!project.rows[0]) throw new NgoError(404, "Nie znaleziono projektu.");
    if (transactionId) {
      const tx = await client.query(
        `select id from bank_transactions where organization_id=$1 and id=$2`,
        [organizationId, transactionId],
      );
      if (!tx.rows[0]) throw new NgoError(404, "Nie znaleziono transakcji bankowej.");
    }
    const { rows } = await client.query(
      `insert into grant_tranches
         (project_id, organization_id, label, planned_date,
          planned_amount_minor, received_date, received_amount_minor,
          transaction_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning id, project_id, label, planned_date::text as planned_date,
         planned_amount_minor, received_date::text as received_date,
         received_amount_minor, transaction_id`,
      [
        projectId,
        organizationId,
        validated.value.label,
        validated.value.plannedDate,
        validated.value.plannedAmountMinor,
        validated.value.receivedDate,
        validated.value.receivedAmountMinor,
        transactionId,
      ],
    );
    const tranche = toTranche(rows[0] as TrancheRow);
    await audit(client, organizationId, actorUserId, "ngo.tranche_created", tranche.id, {
      projectId,
      received: String(tranche.receivedAmountMinor !== null),
    });
    return tranche;
  });
}

export async function updateTranche(
  pool: Pool,
  organizationId: string,
  projectId: string,
  trancheId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<Tranche | null> {
  await requireNgoOrganization(pool, organizationId);
  const { rows: existing } = await pool.query(
    `select id, project_id, label, planned_date::text as planned_date,
            planned_amount_minor, received_date::text as received_date,
            received_amount_minor, transaction_id
       from grant_tranches
      where organization_id=$1 and project_id=$2 and id=$3`,
    [organizationId, projectId, trancheId],
  );
  if (!existing[0]) return null;
  const current = toTranche(existing[0] as TrancheRow);
  const validated = validateTrancheInput({ ...current, ...input });
  if (!validated.ok) {
    throw new NgoError(400, "Popraw dane transzy.", validated.errors);
  }
  const transactionId =
    input.transactionId === undefined
      ? current.transactionId
      : typeof input.transactionId === "string" && input.transactionId
        ? input.transactionId
        : null;
  return inTransaction(pool, async (client) => {
    if (transactionId) {
      const tx = await client.query(
        `select id from bank_transactions where organization_id=$1 and id=$2`,
        [organizationId, transactionId],
      );
      if (!tx.rows[0]) throw new NgoError(404, "Nie znaleziono transakcji bankowej.");
    }
    const { rows } = await client.query(
      `update grant_tranches set label=$4, planned_date=$5,
         planned_amount_minor=$6, received_date=$7,
         received_amount_minor=$8, transaction_id=$9, updated_at=now()
       where organization_id=$1 and project_id=$2 and id=$3
       returning id, project_id, label, planned_date::text as planned_date,
         planned_amount_minor, received_date::text as received_date,
         received_amount_minor, transaction_id`,
      [
        organizationId,
        projectId,
        trancheId,
        validated.value.label,
        validated.value.plannedDate,
        validated.value.plannedAmountMinor,
        validated.value.receivedDate,
        validated.value.receivedAmountMinor,
        transactionId,
      ],
    );
    await audit(client, organizationId, actorUserId, "ngo.tranche_updated", trancheId, {
      projectId,
      received: String(validated.value.receivedAmountMinor !== null),
    });
    return toTranche(rows[0] as TrancheRow);
  });
}

/* ------------------------------ Allocations ---------------------------- */

interface ResolvedSource {
  amountMinor: number;
  costDate: string;
  confirmed: boolean;
  description: string;
  documentId: string | null;
  journalEntryId: string | null;
  transactionId: string | null;
}

async function resolveSource(
  client: PoolClient,
  organizationId: string,
  input: Record<string, unknown>,
): Promise<{ sourceType: AllocationSourceType; source: ResolvedSource }> {
  const sourceType = input.sourceType as AllocationSourceType;
  if (sourceType === "document") {
    const documentId = typeof input.documentId === "string" ? input.documentId : "";
    const { rows } = await client.query(
      `select d.id, d.evidence_id, d.status, p.gross_minor, p.issue_date::text as issue_date,
              p.invoice_number, p.seller_name, p.extraction_status
         from documents d
         left join purchase_invoice_data p on p.document_id = d.id
        where d.organization_id=$1 and d.id=$2`,
      [organizationId, documentId],
    );
    const row = rows[0] as
      | {
          id: string;
          evidence_id: string;
          status: string;
          gross_minor: string | null;
          issue_date: string | null;
          invoice_number: string | null;
          seller_name: string | null;
          extraction_status: string | null;
        }
      | undefined;
    if (!row) throw new NgoError(404, "Nie znaleziono dokumentu.");
    const confirmed =
      row.extraction_status === "extracted" &&
      row.gross_minor !== null &&
      row.issue_date !== null;
    return {
      sourceType,
      source: {
        amountMinor: row.gross_minor === null ? 0 : Math.abs(Number(row.gross_minor)),
        costDate: row.issue_date ?? new Date().toISOString().slice(0, 10),
        confirmed,
        description:
          `Faktura zakupowa ${row.invoice_number ?? ""} ${row.seller_name ?? ""} (${row.evidence_id})`.trim(),
        documentId: row.id,
        journalEntryId: null,
        transactionId: null,
      },
    };
  }
  if (sourceType === "journal-entry") {
    const journalEntryId =
      typeof input.journalEntryId === "string" ? input.journalEntryId : "";
    const { rows } = await client.query(
      `select e.id, e.status, e.entry_date::text as entry_date, e.period,
              e.description,
              coalesce(sum(l.debit_minor),0) as debit_total
         from journal_entries e
         left join journal_lines l on l.entry_id = e.id
        where e.organization_id=$1 and e.id=$2
        group by e.id`,
      [organizationId, journalEntryId],
    );
    const row = rows[0] as
      | {
          id: string;
          status: string;
          entry_date: string | null;
          period: string;
          description: string;
          debit_total: string;
        }
      | undefined;
    if (!row) throw new NgoError(404, "Nie znaleziono wpisu księgowego.");
    return {
      sourceType,
      source: {
        amountMinor: Number(row.debit_total),
        costDate: row.entry_date ?? `${row.period}-01`,
        confirmed: row.status === "posted",
        description: row.description,
        documentId: null,
        journalEntryId: row.id,
        transactionId: null,
      },
    };
  }
  if (sourceType === "bank-transaction") {
    const transactionId =
      typeof input.transactionId === "string" ? input.transactionId : "";
    const { rows } = await client.query(
      `select id, booking_date::text as booking_date, amount_minor,
              counterparty_name, title
         from bank_transactions where organization_id=$1 and id=$2`,
      [organizationId, transactionId],
    );
    const row = rows[0] as
      | {
          id: string;
          booking_date: string;
          amount_minor: string;
          counterparty_name: string | null;
          title: string;
        }
      | undefined;
    if (!row) throw new NgoError(404, "Nie znaleziono transakcji bankowej.");
    const amount = Number(row.amount_minor);
    return {
      sourceType,
      source: {
        amountMinor: Math.abs(amount),
        costDate: row.booking_date,
        // Only outflows are costs; an inflow is never an eligible cost.
        confirmed: amount < 0,
        description:
          `Transakcja ${row.booking_date} ${row.counterparty_name ?? ""} ${row.title}`.trim(),
        documentId: null,
        journalEntryId: null,
        transactionId: row.id,
      },
    };
  }
  if (sourceType === "manual") {
    const amountMinor = input.allocatedMinor;
    const costDate = typeof input.costDate === "string" ? input.costDate : "";
    const description =
      typeof input.description === "string" ? input.description.trim() : "";
    if (!description) {
      throw new NgoError(
        400,
        "Wycena wolontariatu wymaga opisu (kto, co, jak wyceniono).",
      );
    }
    return {
      sourceType,
      source: {
        amountMinor:
          typeof amountMinor === "number" && Number.isSafeInteger(amountMinor)
            ? amountMinor
            : 0,
        costDate,
        confirmed: true,
        description,
        documentId: null,
        journalEntryId: null,
        transactionId: null,
      },
    };
  }
  throw new NgoError(
    400,
    "sourceType musi być: document, journal-entry, bank-transaction albo manual.",
  );
}

export async function allocateCost(
  pool: Pool,
  organizationId: string,
  projectId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<AllocationRecord> {
  await requireNgoOrganization(pool, organizationId);
  const budgetLineId =
    typeof input.budgetLineId === "string" ? input.budgetLineId : "";
  const allocatedMinor = input.allocatedMinor;
  const fundingSource = input.fundingSource as FundingSource;
  if (
    !["grant", "own", "donation", "volunteer"].includes(fundingSource)
  ) {
    throw new NgoError(
      400,
      "fundingSource musi być: grant, own, donation albo volunteer.",
    );
  }

  const allocation = await inTransaction(pool, async (client) => {
    // Serialize allocation checks per organization so concurrent requests
    // cannot both pass the source/budget limits.
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `ngo-allocations:${organizationId}`,
    ]);
    const projectRows = await client.query(
      `select ${PROJECT_COLUMNS} from grant_projects
        where organization_id=$1 and id=$2`,
      [organizationId, projectId],
    );
    if (!projectRows.rows[0]) throw new NgoError(404, "Nie znaleziono projektu.");
    const project = toProject(projectRows.rows[0] as ProjectRow);
    const lineRows = await client.query(
      `select id, project_id, category, name, limit_minor, is_indirect
         from grant_budget_lines
        where organization_id=$1 and project_id=$2 and id=$3`,
      [organizationId, projectId, budgetLineId],
    );
    if (!lineRows.rows[0]) {
      throw new NgoError(404, "Nie znaleziono linii budżetowej.");
    }
    const line = toBudgetLine(lineRows.rows[0] as BudgetLineRow);
    const { sourceType, source } = await resolveSource(
      client,
      organizationId,
      input,
    );
    const costDate =
      typeof input.costDate === "string" && input.costDate
        ? input.costDate
        : source.costDate;
    const description =
      typeof input.description === "string" && input.description.trim()
        ? input.description.trim()
        : source.description;

    const sums = await client.query(
      `select
         coalesce(sum(allocated_minor) filter (
           where budget_line_id=$2 and eligibility_status='eligible'),0)
           as line_used,
         coalesce(sum(allocated_minor) filter (
           where eligibility_status='eligible'
             and budget_line_id in (select id from grant_budget_lines
               where project_id=$3 and not is_indirect)),0) as direct_used,
         coalesce(sum(allocated_minor) filter (
           where eligibility_status='eligible'
             and budget_line_id in (select id from grant_budget_lines
               where project_id=$3 and is_indirect)),0) as indirect_used,
         coalesce(sum(allocated_minor) filter (
           where eligibility_status='eligible' and source_type=$4
             and coalesce(document_id::text, journal_entry_id::text,
                          transaction_id::text, '') = $5),0) as source_used
       from project_cost_allocations
      where organization_id=$1`,
      [
        organizationId,
        budgetLineId,
        projectId,
        sourceType,
        source.documentId ?? source.journalEntryId ?? source.transactionId ?? "",
      ],
    );
    const sumRow = sums.rows[0] as {
      line_used: string;
      direct_used: string;
      indirect_used: string;
      source_used: string;
    };

    const check = checkAllocation({
      project,
      budgetLine: line,
      lineUsedMinor: Number(sumRow.line_used),
      directAllocatedMinor: Number(sumRow.direct_used),
      indirectAllocatedMinor: Number(sumRow.indirect_used),
      allocatedMinor:
        typeof allocatedMinor === "number" ? allocatedMinor : Number.NaN,
      sourceAmountMinor: source.amountMinor,
      sourceAlreadyAllocatedMinor:
        sourceType === "manual" ? 0 : Number(sumRow.source_used),
      costDate,
      sourceConfirmed: source.confirmed,
      declaredCategory:
        typeof input.declaredCategory === "string" && input.declaredCategory
          ? input.declaredCategory
          : null,
      fundingSource,
      sourceType,
    });

    const { rows } = await client.query(
      `insert into project_cost_allocations
         (organization_id, project_id, budget_line_id, source_type,
          document_id, journal_entry_id, transaction_id, allocated_minor,
          funding_source, cost_date, description, declared_category,
          eligibility_status, eligibility_reasons, eligibility_warnings,
          created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       returning id`,
      [
        organizationId,
        projectId,
        budgetLineId,
        sourceType,
        source.documentId,
        source.journalEntryId,
        source.transactionId,
        typeof allocatedMinor === "number" &&
        Number.isSafeInteger(allocatedMinor) &&
        allocatedMinor > 0
          ? allocatedMinor
          : 1,
        fundingSource,
        /^\d{4}-\d{2}-\d{2}$/.test(costDate)
          ? costDate
          : new Date().toISOString().slice(0, 10),
        description,
        typeof input.declaredCategory === "string"
          ? input.declaredCategory
          : null,
        check.eligible ? "eligible" : "rejected",
        JSON.stringify(check.reasons),
        JSON.stringify(check.warnings),
        actorUserId,
      ],
    );
    const allocationId = (rows[0] as { id: string }).id;
    await audit(
      client,
      organizationId,
      actorUserId,
      check.eligible ? "ngo.cost_allocated" : "ngo.cost_rejected",
      allocationId,
      {
        projectId,
        budgetLineId,
        fundingSource,
        allocatedMinor: String(allocatedMinor),
      },
    );
    const { rows: full } = await client.query(
      `select ${ALLOCATION_COLUMNS}
         from project_cost_allocations a
         left join documents d on d.id = a.document_id
        where a.id = $1`,
      [allocationId],
    );
    return toAllocation(full[0] as AllocationRow);
  });

  if (allocation.eligibilityStatus === "rejected") {
    throw new NgoError(
      422,
      `Koszt niekwalifikowalny: ${allocation.eligibilityReasons.join(" ")}`,
    );
  }
  return allocation;
}

export async function deleteAllocation(
  pool: Pool,
  organizationId: string,
  projectId: string,
  allocationId: string,
  actorUserId: string,
): Promise<boolean> {
  await requireNgoOrganization(pool, organizationId);
  return inTransaction(pool, async (client) => {
    const deleted = await client.query(
      `delete from project_cost_allocations
        where organization_id=$1 and project_id=$2 and id=$3 returning id`,
      [organizationId, projectId, allocationId],
    );
    if (!deleted.rows[0]) return false;
    await audit(client, organizationId, actorUserId, "ngo.allocation_deleted", allocationId, {
      projectId,
    });
    return true;
  });
}

/* ------------------------------- Donations ----------------------------- */

export interface DonationRecord extends DonationInput {
  readonly id: string;
  readonly transactionId: string | null;
  readonly allocatedMinor: number;
  readonly unusedMinor: number;
  readonly allocations: readonly {
    readonly projectId: string;
    readonly projectName: string;
    readonly amountMinor: number;
  }[];
  readonly createdAt: string;
}

export async function listDonations(
  pool: Pool,
  organizationId: string,
): Promise<DonationRecord[]> {
  await requireNgoOrganization(pool, organizationId);
  const { rows } = await pool.query(
    `select d.id, d.donor_name, d.anonymous, d.amount_minor,
            d.donation_date::text as donation_date, d.purpose, d.restricted,
            d.transaction_id, d.created_at,
            coalesce(sum(a.amount_minor),0) as allocated_minor
       from donations d
       left join donation_allocations a on a.donation_id = d.id
      where d.organization_id = $1
      group by d.id
      order by d.donation_date desc, d.created_at desc`,
    [organizationId],
  );
  const { rows: allocationRows } = await pool.query(
    `select a.donation_id, a.project_id, a.amount_minor, p.name as project_name
       from donation_allocations a
       join grant_projects p on p.id = a.project_id
      where a.organization_id = $1`,
    [organizationId],
  );
  const byDonation = new Map<string, DonationRecord["allocations"][number][]>();
  for (const row of allocationRows as {
    donation_id: string;
    project_id: string;
    amount_minor: string;
    project_name: string;
  }[]) {
    const list = byDonation.get(row.donation_id) ?? [];
    list.push({
      projectId: row.project_id,
      projectName: row.project_name,
      amountMinor: Number(row.amount_minor),
    });
    byDonation.set(row.donation_id, list);
  }
  return (
    rows as {
      id: string;
      donor_name: string | null;
      anonymous: boolean;
      amount_minor: string;
      donation_date: string;
      purpose: string | null;
      restricted: boolean;
      transaction_id: string | null;
      created_at: string | Date;
      allocated_minor: string;
    }[]
  ).map((row) => {
    const amountMinor = Number(row.amount_minor);
    const allocatedMinor = Number(row.allocated_minor);
    return {
      id: row.id,
      donorName: row.donor_name,
      anonymous: row.anonymous,
      amountMinor,
      donationDate: String(row.donation_date).slice(0, 10),
      purpose: row.purpose,
      restricted: row.restricted,
      transactionId: row.transaction_id,
      allocatedMinor,
      unusedMinor: amountMinor - allocatedMinor,
      allocations: byDonation.get(row.id) ?? [],
      createdAt: new Date(row.created_at).toISOString(),
    };
  });
}

export async function createDonation(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<DonationRecord> {
  await requireNgoOrganization(pool, organizationId);
  const validated = validateDonationInput(input);
  if (!validated.ok) {
    throw new NgoError(400, "Popraw dane darowizny.", validated.errors);
  }
  const transactionId =
    typeof input.transactionId === "string" && input.transactionId
      ? input.transactionId
      : null;
  const id = await inTransaction(pool, async (client) => {
    if (transactionId) {
      const tx = await client.query(
        `select id from bank_transactions where organization_id=$1 and id=$2`,
        [organizationId, transactionId],
      );
      if (!tx.rows[0]) throw new NgoError(404, "Nie znaleziono transakcji bankowej.");
    }
    const { rows } = await client.query(
      `insert into donations
         (organization_id, donor_name, anonymous, amount_minor, donation_date,
          purpose, restricted, transaction_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [
        organizationId,
        validated.value.donorName,
        validated.value.anonymous,
        validated.value.amountMinor,
        validated.value.donationDate,
        validated.value.purpose,
        validated.value.restricted,
        transactionId,
        actorUserId,
      ],
    );
    const donationId = (rows[0] as { id: string }).id;
    await audit(client, organizationId, actorUserId, "ngo.donation_created", donationId, {
      amountMinor: String(validated.value.amountMinor),
      restricted: String(validated.value.restricted),
    });
    return donationId;
  });
  const donations = await listDonations(pool, organizationId);
  return donations.find((d) => d.id === id) as DonationRecord;
}

export async function updateDonation(
  pool: Pool,
  organizationId: string,
  donationId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<DonationRecord | null> {
  await requireNgoOrganization(pool, organizationId);
  const donations = await listDonations(pool, organizationId);
  const current = donations.find((d) => d.id === donationId);
  if (!current) return null;
  const validated = validateDonationInput({ ...current, ...input });
  if (!validated.ok) {
    throw new NgoError(400, "Popraw dane darowizny.", validated.errors);
  }
  if (validated.value.amountMinor < current.allocatedMinor) {
    throw new NgoError(
      409,
      "Kwota darowizny nie może być niższa niż już alokowana do projektów.",
    );
  }
  await inTransaction(pool, async (client) => {
    await client.query(
      `update donations set donor_name=$3, anonymous=$4, amount_minor=$5,
         donation_date=$6, purpose=$7, restricted=$8, updated_at=now()
       where organization_id=$1 and id=$2`,
      [
        organizationId,
        donationId,
        validated.value.donorName,
        validated.value.anonymous,
        validated.value.amountMinor,
        validated.value.donationDate,
        validated.value.purpose,
        validated.value.restricted,
      ],
    );
    await audit(client, organizationId, actorUserId, "ngo.donation_updated", donationId);
  });
  const updated = await listDonations(pool, organizationId);
  return updated.find((d) => d.id === donationId) ?? null;
}

export async function allocateDonation(
  pool: Pool,
  organizationId: string,
  donationId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<DonationRecord> {
  await requireNgoOrganization(pool, organizationId);
  const projectId = typeof input.projectId === "string" ? input.projectId : "";
  const amountMinor = input.amountMinor;
  if (
    typeof amountMinor !== "number" ||
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0
  ) {
    throw new NgoError(400, "Kwota alokacji darowizny musi być dodatnia (grosze).");
  }
  await inTransaction(pool, async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `ngo-allocations:${organizationId}`,
    ]);
    const donation = await client.query(
      `select d.amount_minor,
              coalesce(sum(a.amount_minor),0) as allocated
         from donations d
         left join donation_allocations a on a.donation_id = d.id
        where d.organization_id=$1 and d.id=$2
        group by d.id`,
      [organizationId, donationId],
    );
    if (!donation.rows[0]) throw new NgoError(404, "Nie znaleziono darowizny.");
    const project = await client.query(
      `select id from grant_projects where organization_id=$1 and id=$2`,
      [organizationId, projectId],
    );
    if (!project.rows[0]) throw new NgoError(404, "Nie znaleziono projektu.");
    const row = donation.rows[0] as { amount_minor: string; allocated: string };
    if (Number(row.allocated) + amountMinor > Number(row.amount_minor)) {
      throw new NgoError(
        409,
        "Suma alokacji przekracza kwotę darowizny.",
      );
    }
    await client.query(
      `insert into donation_allocations
         (organization_id, donation_id, project_id, amount_minor, created_by)
       values ($1,$2,$3,$4,$5)
       on conflict (donation_id, project_id)
       do update set amount_minor =
         donation_allocations.amount_minor + excluded.amount_minor`,
      [organizationId, donationId, projectId, amountMinor, actorUserId],
    );
    await audit(client, organizationId, actorUserId, "ngo.donation_allocated", donationId, {
      projectId,
      amountMinor: String(amountMinor),
    });
  });
  const donations = await listDonations(pool, organizationId);
  return donations.find((d) => d.id === donationId) as DonationRecord;
}

export async function donationsAnnualSummary(
  pool: Pool,
  organizationId: string,
  year: number,
): Promise<{
  year: number;
  totalMinor: number;
  restrictedMinor: number;
  unrestrictedMinor: number;
  count: number;
  byPurpose: readonly { purpose: string; totalMinor: number; count: number }[];
}> {
  await requireNgoOrganization(pool, organizationId);
  const donations = (await listDonations(pool, organizationId)).filter(
    (d) => d.donationDate.startsWith(`${year}-`),
  );
  const byPurposeMap = new Map<string, { totalMinor: number; count: number }>();
  for (const donation of donations) {
    const key = donation.purpose ?? "(bez przeznaczenia)";
    const entry = byPurposeMap.get(key) ?? { totalMinor: 0, count: 0 };
    entry.totalMinor += donation.amountMinor;
    entry.count += 1;
    byPurposeMap.set(key, entry);
  }
  return {
    year,
    totalMinor: donations.reduce((sum, d) => sum + d.amountMinor, 0),
    restrictedMinor: donations
      .filter((d) => d.restricted)
      .reduce((sum, d) => sum + d.amountMinor, 0),
    unrestrictedMinor: donations
      .filter((d) => !d.restricted)
      .reduce((sum, d) => sum + d.amountMinor, 0),
    count: donations.length,
    byPurpose: [...byPurposeMap.entries()]
      .map(([purpose, value]) => ({ purpose, ...value }))
      .sort((a, b) => b.totalMinor - a.totalMinor),
  };
}

/* ------------------------------- Deadlines ----------------------------- */

export interface DeadlineRecord {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly title: string;
  readonly kind: string;
  readonly dueDate: string;
  readonly status: string;
  readonly completedAt: string | null;
}

export async function listDeadlines(
  pool: Pool,
  organizationId: string,
): Promise<DeadlineRecord[]> {
  await requireNgoOrganization(pool, organizationId);
  const { rows } = await pool.query(
    `select d.id, d.project_id, p.name as project_name, d.title, d.kind,
            d.due_date::text as due_date, d.status, d.completed_at
       from grant_deadlines d
       join grant_projects p on p.id = d.project_id
      where d.organization_id = $1
      order by d.due_date`,
    [organizationId],
  );
  return (
    rows as {
      id: string;
      project_id: string;
      project_name: string;
      title: string;
      kind: string;
      due_date: string;
      status: string;
      completed_at: string | Date | null;
    }[]
  ).map((row) => ({
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    kind: row.kind,
    dueDate: String(row.due_date).slice(0, 10),
    status: row.status,
    completedAt: row.completed_at
      ? new Date(row.completed_at).toISOString()
      : null,
  }));
}

export async function createDeadline(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: Record<string, unknown>,
): Promise<DeadlineRecord> {
  await requireNgoOrganization(pool, organizationId);
  const projectId = typeof input.projectId === "string" ? input.projectId : "";
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const kind =
    typeof input.kind === "string" &&
    ["report", "final-report", "other"].includes(input.kind)
      ? input.kind
      : "report";
  const dueDate = typeof input.dueDate === "string" ? input.dueDate : "";
  if (!title) throw new NgoError(400, "Podaj tytuł terminu sprawozdawczego.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw new NgoError(400, "Podaj termin (RRRR-MM-DD).");
  }
  const id = await inTransaction(pool, async (client) => {
    const project = await client.query(
      `select id from grant_projects where organization_id=$1 and id=$2`,
      [organizationId, projectId],
    );
    if (!project.rows[0]) throw new NgoError(404, "Nie znaleziono projektu.");
    const { rows } = await client.query(
      `insert into grant_deadlines
         (organization_id, project_id, title, kind, due_date)
       values ($1,$2,$3,$4,$5) returning id`,
      [organizationId, projectId, title, kind, dueDate],
    );
    const deadlineId = (rows[0] as { id: string }).id;
    await audit(client, organizationId, actorUserId, "ngo.deadline_created", deadlineId, {
      projectId,
      dueDate,
    });
    return deadlineId;
  });
  const deadlines = await listDeadlines(pool, organizationId);
  return deadlines.find((d) => d.id === id) as DeadlineRecord;
}

export async function setDeadlineDone(
  pool: Pool,
  organizationId: string,
  deadlineId: string,
  actorUserId: string,
  done: boolean,
): Promise<DeadlineRecord | null> {
  await requireNgoOrganization(pool, organizationId);
  const updated = await inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update grant_deadlines
          set status=$3, completed_at=${done ? "now()" : "null"},
              completed_by=$4, updated_at=now()
        where organization_id=$1 and id=$2 returning id`,
      [organizationId, deadlineId, done ? "done" : "upcoming", done ? actorUserId : null],
    );
    if (!rows[0]) return false;
    await audit(
      client,
      organizationId,
      actorUserId,
      done ? "ngo.deadline_completed" : "ngo.deadline_reopened",
      deadlineId,
    );
    return true;
  });
  if (!updated) return null;
  const deadlines = await listDeadlines(pool, organizationId);
  return deadlines.find((d) => d.id === deadlineId) ?? null;
}

/* --------------------------- Report & summary -------------------------- */

export async function projectReport(
  pool: Pool,
  organizationId: string,
  projectId: string,
  range: { from?: string; to?: string },
): Promise<GrantReport | null> {
  const detail = await getProject(pool, organizationId, projectId);
  if (!detail) return null;
  const lineById = new Map(detail.budgetLines.map((l) => [l.id, l]));
  return buildGrantReport({
    project: detail.project,
    budgetLines: detail.budgetLines,
    tranches: detail.tranches,
    allocations: detail.allocations.map((a) => ({
      costDate: a.costDate,
      description: a.description,
      budgetLineId: a.budgetLineId,
      category: lineById.get(a.budgetLineId)?.category ?? "",
      allocatedMinor: a.allocatedMinor,
      fundingSource: a.fundingSource,
      evidenceId: a.evidenceId,
      eligible: a.eligibilityStatus === "eligible",
    })),
    reportFrom: range.from ?? detail.project.periodStart,
    reportTo: range.to ?? detail.project.periodEnd,
  });
}

export { renderGrantReportCsv, renderGrantReportHtml };

export interface NgoSummary {
  readonly firewall: GrantFirewall;
  readonly projects: readonly ProjectWithSummary[];
  readonly donations: readonly DonationRecord[];
  readonly deadlines: readonly DeadlineRecord[];
}

export async function ngoSummary(
  pool: Pool,
  organizationId: string,
  totalCashMinor: number | null,
): Promise<NgoSummary> {
  const [projects, donations, deadlines] = await Promise.all([
    listProjects(pool, organizationId),
    listDonations(pool, organizationId),
    listDeadlines(pool, organizationId),
  ]);
  const unusedRestrictedDonationsMinor = donations
    .filter((d) => d.restricted)
    .reduce((sum, d) => sum + d.unusedMinor, 0);
  return {
    firewall: grantFirewall({
      totalCashMinor,
      projects: projects.map((p) => ({
        projectId: p.project.id,
        name: p.project.name,
        status: p.project.status,
        summary: p.summary,
      })),
      unusedRestrictedDonationsMinor,
    }),
    projects,
    donations,
    deadlines,
  };
}

/**
 * Firewall input for the Digital Twin. Returns undefined for non-NGO
 * organizations so their twin is unchanged.
 */
export async function loadGrantFirewall(
  pool: Pool,
  organizationId: string,
): Promise<
  | {
      restrictedMinor: number;
      restrictedGrantMinor: number;
      restrictedDonationsMinor: number;
      projects: GrantFirewall["projects"];
    }
  | undefined
> {
  const { rows } = await pool.query(
    `select kind from organizations where id = $1`,
    [organizationId],
  );
  if ((rows[0] as { kind: string } | undefined)?.kind !== "ngo") {
    return undefined;
  }
  const summary = await ngoSummary(pool, organizationId, null);
  return {
    restrictedMinor: summary.firewall.restrictedMinor,
    restrictedGrantMinor: summary.firewall.restrictedGrantMinor,
    restrictedDonationsMinor: summary.firewall.restrictedDonationsMinor,
    projects: summary.firewall.projects,
  };
}

/** Context for the NGO agent; undefined for non-NGO organizations. */
export async function loadNgoAgentContext(
  pool: Pool,
  organizationId: string,
): Promise<NgoAgentContext | undefined> {
  const { rows } = await pool.query(
    `select kind from organizations where id = $1`,
    [organizationId],
  );
  if ((rows[0] as { kind: string } | undefined)?.kind !== "ngo") {
    return undefined;
  }
  const [projects, donations, deadlines, allocations] = await Promise.all([
    listProjects(pool, organizationId),
    listDonations(pool, organizationId),
    listDeadlines(pool, organizationId),
    loadAllocations(pool, organizationId),
  ]);
  const projectName = new Map(projects.map((p) => [p.project.id, p.project.name]));
  return {
    projects: projects.map((p) => ({
      id: p.project.id,
      name: p.project.name,
      status: p.project.status,
      periodStart: p.project.periodStart,
      periodEnd: p.project.periodEnd,
      grantAmountMinor: p.project.grantAmountMinor,
      grantAllocatedMinor: p.summary.grantAllocatedMinor,
      ownAllocatedMinor: p.summary.ownAllocatedMinor,
      requiredOwnMinor: p.summary.requiredOwnMinor,
      projectBalanceMinor: p.summary.projectBalanceMinor,
      lines: p.summary.lines.map((line) => ({
        name: line.name,
        category: line.category,
        limitMinor: line.limitMinor,
        usedMinor: line.usedMinor,
        usagePercent: line.usagePercent,
      })),
    })),
    deadlines: deadlines.map((d) => ({
      id: d.id,
      projectId: d.projectId,
      projectName: d.projectName,
      title: d.title,
      dueDate: d.dueDate,
      status: d.status,
    })),
    rejectedAllocations: allocations
      .filter((a) => a.eligibilityStatus === "rejected")
      .slice(-20)
      .map((a) => ({
        id: a.id,
        projectName: projectName.get(a.projectId) ?? a.projectId,
        description: a.description,
        reasons: a.eligibilityReasons,
      })),
    unusedRestrictedDonations: donations
      .filter((d) => d.restricted && d.unusedMinor > 0)
      .map((d) => ({
        id: d.id,
        purpose: d.purpose,
        unusedMinor: d.unusedMinor,
        donationDate: d.donationDate,
      })),
  };
}
