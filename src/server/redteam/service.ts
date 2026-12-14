import type { Pool, PoolClient } from "pg";
import type { RedTeamVerification } from "@/domain/redteam";

/**
 * RED TEAM verification registry (audit F-04). Every critical
 * calculation that passes through production code records its
 * independent recalculation here — result, difference and evidence of
 * both paths. Recording must never break the verified operation on
 * older deployments without migration 0036, so failures degrade to
 * "not recorded" and the caller still sees the verification object.
 */
export type Queryable = Pool | PoolClient;

export interface RecordedVerification extends RedTeamVerification {
  readonly id: string | null;
  readonly subjectId: string;
  readonly checkedAt: string | null;
}

export async function recordVerification(
  db: Queryable,
  input: {
    organizationId: string;
    subjectId: string;
    checkedBy?: string | null;
    verification: RedTeamVerification;
  },
): Promise<RecordedVerification> {
  const v = input.verification;
  try {
    const { rows } = await db.query(
      `insert into red_team_verifications
         (organization_id, subject_kind, subject_id, label, status,
          claimed_minor, recalculated_minor, difference_minor,
          issues, evidence, checked_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       returning id, checked_at`,
      [
        input.organizationId, v.subjectKind, input.subjectId, v.label,
        v.status, v.claimedMinor, v.recalculatedMinor, v.differenceMinor,
        JSON.stringify(v.issues), JSON.stringify(v.evidence),
        input.checkedBy ?? null,
      ],
    );
    const row = rows[0] as { id: string; checked_at: string | Date };
    return {
      ...v,
      id: row.id,
      subjectId: input.subjectId,
      checkedAt: new Date(row.checked_at).toISOString(),
    };
  } catch {
    return { ...v, id: null, subjectId: input.subjectId, checkedAt: null };
  }
}

export async function listVerifications(
  pool: Pool,
  organizationId: string,
  limit = 50,
): Promise<RecordedVerification[]> {
  try {
    const { rows } = await pool.query(
      `select id, subject_kind, subject_id, label, status, claimed_minor,
              recalculated_minor, difference_minor, issues, evidence,
              checked_at
         from red_team_verifications
        where organization_id = $1
        order by checked_at desc limit $2`,
      [organizationId, Math.max(1, Math.min(200, limit))],
    );
    return rows.map((row) => ({
      id: row.id as string,
      subjectKind: row.subject_kind as RedTeamVerification["subjectKind"],
      subjectId: row.subject_id as string,
      label: row.label as string,
      status: row.status as "verified" | "discrepancy",
      claimedMinor:
        row.claimed_minor === null ? null : Number(row.claimed_minor),
      recalculatedMinor:
        row.recalculated_minor === null
          ? null
          : Number(row.recalculated_minor),
      differenceMinor:
        row.difference_minor === null ? null : Number(row.difference_minor),
      issues: (row.issues as string[]) ?? [],
      evidence: (row.evidence as string[]) ?? [],
      checkedAt: new Date(row.checked_at as string | Date).toISOString(),
    }));
  } catch {
    return [];
  }
}

/**
 * Gate for approvals: a discrepancy blocks with the evidence of both
 * paths. The caller records the verification first, then asserts.
 */
export class RedTeamBlockError extends Error {
  readonly status = 422;
  constructor(verification: RedTeamVerification) {
    super(
      `RED TEAM wykrył rozbieżność — zatwierdzenie wstrzymane do wyjaśnienia: ${verification.issues.join(" ")}`,
    );
    this.name = "RedTeamBlockError";
  }
}

export function assertVerified(verification: RedTeamVerification): void {
  if (verification.status !== "verified") {
    throw new RedTeamBlockError(verification);
  }
}
