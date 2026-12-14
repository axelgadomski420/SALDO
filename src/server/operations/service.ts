import type { Pool } from "pg";
import {
  activationChecklist,
  breachDeadline,
  breachState,
  monthCloseChecklist,
  type ProfileKind,
} from "@/domain/operations";

/**
 * Services for the operational modules of the production-gaps
 * increment: GDPR breach register, one-click month-close checklist
 * and per-profile activation checklist. All figures come from real
 * organization rows; a failed count query yields `null` (shown as
 * "unknown" in the checklist), never a fabricated zero.
 */

export class OperationsError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const PROFILE_BY_KIND: Record<string, ProfileKind> = {
  personal: "PRIVATE",
  jdg: "JDG",
  company: "COMPANY",
  ngo: "FOUNDATION",
};

export async function requireMembership(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<{ role: string; kind: ProfileKind }> {
  const { rows } = await pool.query(
    `select m.role, o.kind from memberships m
       join organizations o on o.id = m.organization_id
      where m.organization_id = $1 and m.user_id = $2`,
    [organizationId, userId],
  );
  const row = rows[0] as { role: string; kind: string } | undefined;
  if (!row) {
    throw new OperationsError("Brak dostępu do tej organizacji.", 403);
  }
  return { role: row.role, kind: PROFILE_BY_KIND[row.kind] ?? "PRIVATE" };
}

/* ------------------------- breach register ------------------------- */

const BREACH_STATUSES = [
  "detected",
  "assessing",
  "notified",
  "no_notification_needed",
  "closed",
] as const;

export async function createBreachIncident(
  pool: Pool,
  input: {
    organizationId: string;
    userId: string;
    title: unknown;
    description?: unknown;
    dataCategories?: unknown;
    subjectsCount?: unknown;
    detectedAt?: unknown;
  },
) {
  await requireMembership(pool, input.organizationId, input.userId);
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (title.length < 3) {
    throw new OperationsError("Tytuł incydentu musi mieć co najmniej 3 znaki.");
  }
  const detectedAt =
    typeof input.detectedAt === "string" && !Number.isNaN(Date.parse(input.detectedAt))
      ? new Date(input.detectedAt)
      : new Date();
  const deadline = breachDeadline(detectedAt);
  const { rows } = await pool.query(
    `insert into gdpr_breach_incidents
       (organization_id, title, description, detected_at, deadline_at,
        data_categories, subjects_count, reported_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning *`,
    [
      input.organizationId,
      title,
      typeof input.description === "string" ? input.description : "",
      detectedAt.toISOString(),
      deadline.toISOString(),
      typeof input.dataCategories === "string" ? input.dataCategories : "",
      typeof input.subjectsCount === "number" ? input.subjectsCount : null,
      input.userId,
    ],
  );
  return presentBreach(rows[0]);
}

function presentBreach(row: Record<string, unknown>) {
  const deadlineAt = new Date(row.deadline_at as string);
  const state = breachState({
    status: row.status as string,
    deadlineAt,
    now: new Date(),
  });
  const iso = (value: unknown): string | null =>
    value === null || value === undefined
      ? null
      : new Date(value as string).toISOString();
  return {
    id: row.id,
    organizationId: row.organization_id,
    title: row.title,
    description: row.description,
    detectedAt: iso(row.detected_at),
    deadlineAt: iso(row.deadline_at),
    status: row.status,
    riskLevel: row.risk_level,
    dataCategories: row.data_categories,
    subjectsCount: row.subjects_count,
    resolutionNote: row.resolution_note,
    overdue: state.overdue,
    hoursLeft: state.hoursLeft,
    createdAt: iso(row.created_at),
  };
}

export async function listBreachIncidents(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  await requireMembership(pool, organizationId, userId);
  const { rows } = await pool.query(
    `select * from gdpr_breach_incidents
      where organization_id = $1 order by detected_at desc limit 100`,
    [organizationId],
  );
  return rows.map((r) => presentBreach(r as Record<string, unknown>));
}

export async function updateBreachIncident(
  pool: Pool,
  input: {
    organizationId: string;
    userId: string;
    incidentId: string;
    status?: unknown;
    riskLevel?: unknown;
    resolutionNote?: unknown;
  },
) {
  const member = await requireMembership(pool, input.organizationId, input.userId);
  if (member.role !== "owner" && member.role !== "admin") {
    throw new OperationsError("Tylko właściciel lub administrator organizacji może zmieniać rejestr naruszeń.", 403);
  }
  const status =
    typeof input.status === "string" &&
    (BREACH_STATUSES as readonly string[]).includes(input.status)
      ? input.status
      : null;
  const riskLevel =
    typeof input.riskLevel === "string" &&
    ["unknown", "low", "high"].includes(input.riskLevel)
      ? input.riskLevel
      : null;
  // Documented process assumption (owner decision pending): an
  // incident marked `notified` means the owner assessed the risk and
  // filed with UODO outside SALDO; `no_notification_needed` records
  // the assessment outcome. SALDO never sends anything to UODO.
  if (status === "notified" && riskLevel !== "high") {
    throw new OperationsError(
      "Status 'notified' wymaga oceny ryzyka 'high' — zgłoszenie do UODO dotyczy naruszeń o wysokim ryzyku (założenie procesowe, docs/PRODUCTION_GAPS_AUDIT.md).",
    );
  }
  const { rows } = await pool.query(
    `update gdpr_breach_incidents
        set status = coalesce($3, status),
            risk_level = coalesce($4, risk_level),
            resolution_note = coalesce($5, resolution_note),
            updated_at = now()
      where id = $1 and organization_id = $2
      returning *`,
    [
      input.incidentId,
      input.organizationId,
      status,
      riskLevel,
      typeof input.resolutionNote === "string" ? input.resolutionNote : null,
    ],
  );
  if (rows.length === 0) throw new OperationsError("Nie znaleziono incydentu.", 404);
  return presentBreach(rows[0] as Record<string, unknown>);
}

/* --------------------------- month close --------------------------- */

async function countOrNull(
  pool: Pool,
  sql: string,
  params: unknown[],
): Promise<number | null> {
  try {
    const { rows } = await pool.query(sql, params);
    return Number((rows[0] as { n: number }).n);
  } catch {
    return null;
  }
}

export async function getMonthCloseChecklist(
  pool: Pool,
  organizationId: string,
  userId: string,
  period: string,
) {
  await requireMembership(pool, organizationId, userId);
  if (!/^\d{4}-\d{2}$/.test(period)) {
    throw new OperationsError("Okres musi mieć format YYYY-MM.");
  }
  const [
    unpostedProposals,
    unconfirmedExtractions,
    unmatchedBankTransactions,
    overdueObligations,
    openCases,
    periodClosed,
  ] = await Promise.all([
    countOrNull(
      pool,
      `select count(*)::int as n from posting_proposals
        where organization_id = $1 and period = $2 and status in ('proposed', 'approved')`,
      [organizationId, period],
    ),
    countOrNull(
      pool,
      `select count(*)::int as n from document_extractions
        where organization_id = $1 and status in ('pending', 'needs_review', 'extracted')
          and to_char(created_at, 'YYYY-MM') = $2`,
      [organizationId, period],
    ),
    countOrNull(
      pool,
      `select count(*)::int as n from bank_transactions
        where organization_id = $1 and match_status in ('unmatched', 'proposed')
          and to_char(booking_date, 'YYYY-MM') = $2`,
      [organizationId, period],
    ),
    countOrNull(
      pool,
      `select count(*)::int as n from tax_obligations
        where organization_id = $1 and period = $2 and status = 'overdue'`,
      [organizationId, period],
    ),
    countOrNull(
      pool,
      `select count(*)::int as n from cases
        where organization_id = $1
          and status not in ('completed', 'rejected')
          and to_char(created_at, 'YYYY-MM') <= $2`,
      [organizationId, period],
    ),
    (async (): Promise<boolean | null> => {
      try {
        const { rows } = await pool.query(
          `select closed_at from accounting_periods
            where organization_id = $1 and period = $2`,
          [organizationId, period],
        );
        const row = rows[0] as { closed_at: string | null } | undefined;
        return row ? row.closed_at !== null : false;
      } catch {
        return null;
      }
    })(),
  ]);
  return monthCloseChecklist({
    periodLabel: period,
    unpostedProposals,
    unconfirmedExtractions,
    unmatchedBankTransactions,
    overdueObligations,
    openCases,
    periodClosed,
  });
}

/* ------------------------- activation ------------------------- */

export async function getActivationChecklist(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  const member = await requireMembership(pool, organizationId, userId);
  const has = async (sql: string): Promise<boolean> => {
    const n = await countOrNull(pool, sql, [organizationId]);
    return (n ?? 0) > 0;
  };
  const [
    hasCounterparty,
    hasDocument,
    hasBankConnection,
    billingActive,
    hasTeamMember,
    hasContract,
    hasGrantProject,
  ] = await Promise.all([
    has(`select count(*)::int as n from counterparties where organization_id = $1`),
    has(`select count(*)::int as n from documents where organization_id = $1`),
    has(`select count(*)::int as n from bank_accounts where organization_id = $1`),
    has(
      `select count(*)::int as n from subscriptions
        where organization_id = $1 and status in ('active', 'trialing', 'past_due')`,
    ),
    (async () => {
      const n = await countOrNull(
        pool,
        `select count(*)::int as n from memberships where organization_id = $1`,
        [organizationId],
      );
      return (n ?? 0) > 1;
    })(),
    has(`select count(*)::int as n from contracts where organization_id = $1`),
    has(`select count(*)::int as n from grant_projects where organization_id = $1`),
  ]);
  return activationChecklist(member.kind, {
    hasCounterparty,
    hasDocument,
    hasBankConnection,
    billingActive,
    hasTeamMember,
    hasContract,
    hasGrantProject,
  });
}
