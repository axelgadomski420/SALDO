import type { Pool, PoolClient } from "pg";
import { AGENTS, type AgentId } from "@/domain/agents";
import {
  computeCollectiveMetrics,
  evaluateForecastPrediction,
  forecastPredictionExperience,
  relevantExperiences,
  type CollectiveMetrics,
  type ExperienceDraft,
  type ExperienceKind,
  type ExperienceOutcome,
  type ExperienceRecord,
} from "@/domain/experiences";
import type { CashflowForecast } from "@/domain/forecast";
import { appendAudit } from "@/server/audit";

/**
 * Persistence for COLLECTIVE LEARNING experiences. Recording is
 * idempotent per (organization, kind, subject_key): repeating the same
 * event updates the outcome instead of duplicating the memory.
 */

type Queryable = Pool | PoolClient;

interface ExperienceRow {
  id: string;
  agent_id: AgentId;
  kind: ExperienceKind;
  subject_key: string;
  problem: string;
  assumptions: Record<string, unknown>;
  action: string;
  predicted: Record<string, unknown>;
  actual: Record<string, unknown> | null;
  outcome: ExperienceOutcome;
  effectiveness: number | null;
  cost_micro_usd: string | number;
  source_refs: { kind: string; id: string; label: string }[];
  reliability: number;
  verification_status: "unverified" | "verified";
  version: number;
  created_at: string | Date;
  verified_at: string | Date | null;
}

const COLUMNS = `id, agent_id, kind, subject_key, problem, assumptions, action,
  predicted, actual, outcome, effectiveness, cost_micro_usd, source_refs,
  reliability, verification_status, version, created_at, verified_at`;

function toRecord(row: ExperienceRow): ExperienceRecord {
  return {
    id: row.id,
    agentId: row.agent_id,
    kind: row.kind,
    subjectKey: row.subject_key,
    problem: row.problem,
    assumptions: row.assumptions ?? {},
    action: row.action,
    predicted: row.predicted ?? {},
    actual: row.actual ?? null,
    outcome: row.outcome,
    effectiveness: row.effectiveness === null ? null : Number(row.effectiveness),
    costMicroUsd: Number(row.cost_micro_usd),
    sourceRefs: row.source_refs ?? [],
    reliability: Number(row.reliability),
    verificationStatus: row.verification_status,
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : null,
  };
}

export async function recordExperience(
  db: Queryable,
  organizationId: string,
  draft: ExperienceDraft,
): Promise<ExperienceRecord> {
  const { rows } = await db.query(
    `insert into agent_experiences
       (organization_id, agent_id, kind, subject_key, problem, assumptions,
        action, predicted, actual, outcome, effectiveness, cost_micro_usd,
        source_refs, reliability, verification_status, version, verified_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
             case when $15 = 'verified' then now() else null end)
     on conflict (organization_id, kind, subject_key) do update set
       agent_id = excluded.agent_id,
       problem = excluded.problem,
       assumptions = excluded.assumptions,
       action = excluded.action,
       predicted = case
         when agent_experiences.verification_status = 'verified'
              and excluded.verification_status = 'unverified'
           then agent_experiences.predicted else excluded.predicted end,
       actual = case
         when agent_experiences.verification_status = 'verified'
              and excluded.verification_status = 'unverified'
           then agent_experiences.actual else excluded.actual end,
       outcome = case
         when agent_experiences.verification_status = 'verified'
              and excluded.verification_status = 'unverified'
           then agent_experiences.outcome else excluded.outcome end,
       effectiveness = case
         when agent_experiences.verification_status = 'verified'
              and excluded.verification_status = 'unverified'
           then agent_experiences.effectiveness else excluded.effectiveness end,
       cost_micro_usd = excluded.cost_micro_usd,
       source_refs = excluded.source_refs,
       reliability = excluded.reliability,
       verification_status = case
         when agent_experiences.verification_status = 'verified'
              and excluded.verification_status = 'unverified'
           then 'verified' else excluded.verification_status end,
       version = excluded.version,
       verified_at = case
         when excluded.verification_status = 'verified'
           then coalesce(agent_experiences.verified_at, now())
         else agent_experiences.verified_at end,
       updated_at = now()
     returning ${COLUMNS}`,
    [
      organizationId,
      draft.agentId,
      draft.kind,
      draft.subjectKey,
      draft.problem,
      JSON.stringify(draft.assumptions),
      draft.action,
      JSON.stringify(draft.predicted),
      draft.actual === null ? null : JSON.stringify(draft.actual),
      draft.outcome,
      draft.effectiveness,
      draft.costMicroUsd,
      JSON.stringify(draft.sourceRefs),
      draft.reliability,
      draft.verificationStatus,
      draft.version,
    ],
  );
  return toRecord(rows[0] as ExperienceRow);
}

export async function listExperiences(
  pool: Pool,
  organizationId: string,
  filters: {
    agentId?: string | null;
    kind?: string | null;
    outcome?: string | null;
    limit?: number;
  } = {},
): Promise<ExperienceRecord[]> {
  const { rows } = await pool.query(
    `select ${COLUMNS} from agent_experiences
      where organization_id = $1
        and ($2::text is null or agent_id = $2)
        and ($3::text is null or kind = $3)
        and ($4::text is null or outcome = $4)
      order by created_at desc
      limit $5`,
    [
      organizationId,
      filters.agentId ?? null,
      filters.kind ?? null,
      filters.outcome ?? null,
      Math.max(1, Math.min(500, filters.limit ?? 200)),
    ],
  );
  return (rows as ExperienceRow[]).map(toRecord);
}

/** Verified experiences relevant to one agent's competence. */
export async function relevantForAgent(
  pool: Pool,
  organizationId: string,
  agentId: AgentId,
): Promise<ExperienceRecord[]> {
  const all = await listExperiences(pool, organizationId, { limit: 500 });
  return relevantExperiences(agentId, all);
}

export async function collectiveMetrics(
  pool: Pool,
  organizationId: string,
): Promise<CollectiveMetrics> {
  const [experiences, findingsResult] = await Promise.all([
    listExperiences(pool, organizationId, { limit: 500 }),
    pool.query(
      `select agent_id, status, experience_refs from agent_findings
        where organization_id = $1`,
      [organizationId],
    ),
  ]);
  return computeCollectiveMetrics({
    agentIds: AGENTS.map((a) => a.id),
    findings: (
      findingsResult.rows as {
        agent_id: AgentId;
        status: "open" | "acknowledged" | "dismissed";
        experience_refs: string[] | null;
      }[]
    ).map((row) => ({
      agentId: row.agent_id,
      status: row.status,
      experienceRefs: row.experience_refs ?? [],
    })),
    experiences,
  });
}

/**
 * Record the base-scenario 30-day minimum-balance prediction so it can
 * be scored later (forecast calibration). Idempotent per prediction
 * date; called from briefing generation and twin snapshots.
 */
export async function recordForecastPrediction(
  db: Queryable,
  organizationId: string,
  forecast: CashflowForecast,
): Promise<ExperienceRecord | null> {
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  if (!base) return null;
  const horizonDays = 30;
  const window = base.dailyBalanceMinor.slice(0, horizonDays + 1);
  if (window.length === 0) return null;
  const minMinor = Math.min(...window);
  const minIndex = window.indexOf(minMinor);
  const minDate = new Date(`${forecast.asOf}T00:00:00Z`);
  minDate.setUTCDate(minDate.getUTCDate() + minIndex);
  const draft = forecastPredictionExperience({
    asOf: forecast.asOf,
    horizonDays,
    startingMinor: forecast.startingMinor,
    predictedMinMinor: minMinor,
    predictedMinDate: minDate.toISOString().slice(0, 10),
    predictedEndingMinor: window[window.length - 1],
    scenario: "base",
  });
  return recordExperience(db, organizationId, {
    ...draft,
    assumptions: { ...draft.assumptions, startingKnown: forecast.startingKnown },
    reliability: forecast.startingKnown ? draft.reliability : 0.4,
  });
}

export interface ForecastEvaluationResult {
  readonly evaluated: number;
  readonly stillPending: number;
  readonly results: readonly {
    experienceId: string;
    outcome: ExperienceOutcome;
    predictedMinMinor: number;
    actualMinMinor: number;
    errorMinor: number;
  }[];
}

/**
 * Score matured forecast predictions against the actual minimum balance
 * reconstructed from bank transactions over the horizon. `asOf` is the
 * evaluation date (defaults to today); passing a future date simulates
 * the passage of time for tests — actuals still come only from recorded
 * transactions.
 */
export async function evaluateForecasts(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; asOf?: string },
): Promise<ForecastEvaluationResult> {
  const asOf = input.asOf ?? new Date().toISOString().slice(0, 10);
  const pending = (
    await listExperiences(pool, input.organizationId, {
      kind: "forecast_outcome",
      outcome: "pending",
      limit: 500,
    })
  ).filter((exp) => exp.verificationStatus === "unverified");

  const results: ForecastEvaluationResult["results"][number][] = [];
  let stillPending = 0;

  for (const exp of pending) {
    const horizonDate = exp.assumptions.horizonDate;
    const predictedAsOf = exp.assumptions.asOf;
    if (typeof horizonDate !== "string" || typeof predictedAsOf !== "string") {
      stillPending += 1;
      continue;
    }
    if (horizonDate > asOf) {
      stillPending += 1;
      continue;
    }
    const startingMinor = Number(exp.predicted.startingMinor ?? 0);
    const predictedMinMinor = Number(exp.predicted.minBalanceMinor ?? 0);
    const { rows } = await pool.query(
      `select amount_minor from bank_transactions
        where organization_id = $1
          and booking_date > $2::date and booking_date <= $3::date
        order by booking_date, created_at`,
      [input.organizationId, predictedAsOf, horizonDate],
    );
    let balance = startingMinor;
    let actualMinMinor = startingMinor;
    for (const row of rows as { amount_minor: string | number }[]) {
      balance += Number(row.amount_minor);
      if (balance < actualMinMinor) actualMinMinor = balance;
    }
    const scored = evaluateForecastPrediction({
      startingMinor,
      predictedMinMinor,
      actualMinMinor,
    });

    const client = await pool.connect();
    try {
      await client.query("begin");
      await recordExperience(client, input.organizationId, {
        ...exp,
        actual: {
          actualMinMinor,
          errorMinor: scored.errorMinor,
          evaluatedAsOf: asOf,
          transactionsCounted: rows.length,
        },
        outcome: scored.outcome,
        effectiveness: scored.effectiveness,
        verificationStatus: "verified",
      });
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: input.actorUserId,
        action: "agents.forecast_evaluated",
        subject: exp.id,
        occurredAt: new Date().toISOString(),
        details: {
          outcome: scored.outcome,
          errorMinor: String(scored.errorMinor),
          horizonDate,
        },
      });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    results.push({
      experienceId: exp.id,
      outcome: scored.outcome,
      predictedMinMinor,
      actualMinMinor,
      errorMinor: scored.errorMinor,
    });
  }

  return { evaluated: results.length, stillPending, results };
}
