import type { Pool, PoolClient } from "pg";
import { AGENTS, type AgentId } from "@/domain/agents";
import { learningOutcomeExperience } from "@/domain/experiences";
import {
  clampTuningValue,
  computeScorecards,
  proposeTuning,
  weeklyLearningLines,
  type AgentScorecard,
  type LearningFindingInput,
  type TuningBacktest,
} from "@/domain/learning";
import { listExperiences, recordExperience } from "@/server/agents/experiences";
import { appendAudit } from "@/server/audit";

/**
 * SALDO LEARNING service: scorecards and drift from findings +
 * experiences, shadow-backtested tuning proposals, human decisions that
 * activate bounded priority parameters (versioned, rollback-able).
 */

export class LearningError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function loadLearningFindings(
  pool: Pool,
  organizationId: string,
): Promise<LearningFindingInput[]> {
  const { rows } = await pool.query(
    `select agent_id, type, severity, status, created_at, decided_at
       from agent_findings
      where organization_id = $1
      order by created_at desc
      limit 2000`,
    [organizationId],
  );
  return (
    rows as {
      agent_id: AgentId;
      type: string;
      severity: LearningFindingInput["severity"];
      status: LearningFindingInput["status"];
      created_at: string | Date;
      decided_at: string | Date | null;
    }[]
  ).map((row) => ({
    agentId: row.agent_id,
    type: row.type,
    severity: row.severity,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    decidedAt: row.decided_at
      ? new Date(row.decided_at).toISOString()
      : null,
  }));
}

export async function loadScorecards(
  pool: Pool,
  organizationId: string,
  now: Date = new Date(),
): Promise<AgentScorecard[]> {
  const [findings, experiences] = await Promise.all([
    loadLearningFindings(pool, organizationId),
    listExperiences(pool, organizationId, { limit: 500 }),
  ]);
  return computeScorecards({
    agentIds: AGENTS.map((a) => a.id),
    findings,
    experiences,
    now,
  });
}

export async function activeTuningParameters(
  pool: Pool,
  organizationId: string,
): Promise<Record<string, number>> {
  const { rows } = await pool.query(
    `select parameter_key, value from learning_parameters
      where organization_id = $1 and active`,
    [organizationId],
  );
  const parameters: Record<string, number> = {};
  for (const row of rows as { parameter_key: string; value: number }[]) {
    parameters[row.parameter_key] = clampTuningValue(Number(row.value));
  }
  return parameters;
}

export interface TuningProposalRecord {
  readonly id: string;
  readonly parameterKey: string;
  readonly agentId: string;
  readonly findingType: string;
  readonly currentValue: number;
  readonly proposedValue: number;
  readonly rationale: string;
  readonly backtest: TuningBacktest;
  readonly status: string;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

const PROPOSAL_COLUMNS = `id, parameter_key, agent_id, finding_type,
  current_value, proposed_value, rationale, backtest, status,
  decided_at, created_at`;

function toProposal(row: Record<string, unknown>): TuningProposalRecord {
  return {
    id: row.id as string,
    parameterKey: row.parameter_key as string,
    agentId: row.agent_id as string,
    findingType: row.finding_type as string,
    currentValue: Number(row.current_value),
    proposedValue: Number(row.proposed_value),
    rationale: row.rationale as string,
    backtest: row.backtest as TuningBacktest,
    status: row.status as string,
    decidedAt: row.decided_at
      ? new Date(row.decided_at as string | Date).toISOString()
      : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

/**
 * LEARNING review: compute fresh proposals from decided findings and
 * persist new ones (one open proposal per parameter; repeats are
 * skipped, never duplicated). Returns created + already-open count.
 */
export async function refreshTuningProposals(
  pool: Pool,
  input: { organizationId: string; actorUserId: string | null },
): Promise<{ created: TuningProposalRecord[]; proposed: number }> {
  const [findings, active] = await Promise.all([
    loadLearningFindings(pool, input.organizationId),
    activeTuningParameters(pool, input.organizationId),
  ]);
  const drafts = proposeTuning({ findings, activeParameters: active });
  const created: TuningProposalRecord[] = [];
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const draft of drafts) {
      const { rows } = await client.query(
        `insert into tuning_proposals
           (organization_id, parameter_key, agent_id, finding_type,
            current_value, proposed_value, rationale, backtest)
         values ($1,$2,$3,$4,$5,$6,$7,$8)
         on conflict (organization_id, parameter_key)
           where status = 'proposed' do nothing
         returning ${PROPOSAL_COLUMNS}`,
        [
          input.organizationId,
          draft.parameterKey,
          draft.agentId,
          draft.findingType,
          draft.currentValue,
          draft.proposedValue,
          draft.rationale,
          JSON.stringify(draft.backtest),
        ],
      );
      if (rows[0]) {
        created.push(toProposal(rows[0] as Record<string, unknown>));
      }
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId ?? "agent:learning",
      action: "learning.review",
      subject: input.organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        proposed: String(drafts.length),
        created: String(created.length),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { created, proposed: drafts.length };
}

export async function listTuningProposals(
  pool: Pool,
  organizationId: string,
  status: string | null,
): Promise<TuningProposalRecord[]> {
  const { rows } = await pool.query(
    `select ${PROPOSAL_COLUMNS} from tuning_proposals
      where organization_id = $1
        and ($2::text is null or status = $2)
      order by case status when 'proposed' then 0 else 1 end,
               created_at desc
      limit 100`,
    [organizationId, status],
  );
  return (rows as Record<string, unknown>[]).map(toProposal);
}

export interface LearningParameterRecord {
  readonly id: string;
  readonly parameterKey: string;
  readonly value: number;
  readonly version: number;
  readonly active: boolean;
  readonly sourceProposalId: string | null;
  readonly createdAt: string;
}

export async function listLearningParameters(
  pool: Pool,
  organizationId: string,
): Promise<LearningParameterRecord[]> {
  const { rows } = await pool.query(
    `select id, parameter_key, value, version, active, source_proposal_id,
            created_at
       from learning_parameters
      where organization_id = $1
      order by parameter_key, version desc
      limit 200`,
    [organizationId],
  );
  return (
    rows as Record<string, unknown>[]
  ).map((row) => ({
    id: row.id as string,
    parameterKey: row.parameter_key as string,
    value: Number(row.value),
    version: Number(row.version),
    active: row.active as boolean,
    sourceProposalId: (row.source_proposal_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
}

async function writeParameterVersion(
  client: PoolClient,
  input: {
    organizationId: string;
    parameterKey: string;
    value: number;
    sourceProposalId: string | null;
    actorUserId: string;
  },
): Promise<LearningParameterRecord> {
  const value = clampTuningValue(input.value);
  await client.query(
    `update learning_parameters set active = false
      where organization_id = $1 and parameter_key = $2 and active`,
    [input.organizationId, input.parameterKey],
  );
  const { rows } = await client.query(
    `insert into learning_parameters
       (organization_id, parameter_key, value, version, active,
        source_proposal_id, created_by)
     values ($1, $2, $3,
       coalesce((select max(version) from learning_parameters
                  where organization_id = $1 and parameter_key = $2), 0) + 1,
       true, $4, $5)
     returning id, parameter_key, value, version, active,
               source_proposal_id, created_at`,
    [
      input.organizationId,
      input.parameterKey,
      value,
      input.sourceProposalId,
      input.actorUserId,
    ],
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    id: row.id as string,
    parameterKey: row.parameter_key as string,
    value: Number(row.value),
    version: Number(row.version),
    active: true,
    sourceProposalId: (row.source_proposal_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

/**
 * Human decision on a tuning proposal. Approval activates the bounded
 * parameter as a new version; rejection changes nothing. Either way the
 * decision is audited and recorded as a learning_outcome experience.
 */
export async function decideTuningProposal(
  pool: Pool,
  input: {
    organizationId: string;
    proposalId: string;
    actorUserId: string;
    decision: "approved" | "rejected";
  },
): Promise<{
  proposal: TuningProposalRecord;
  parameter: LearningParameterRecord | null;
} | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update tuning_proposals
          set status = $3, decided_by = $4, decided_at = now(),
              updated_at = now()
        where organization_id = $1 and id = $2 and status = 'proposed'
        returning ${PROPOSAL_COLUMNS}`,
      [
        input.organizationId,
        input.proposalId,
        input.decision,
        input.actorUserId,
      ],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      await client.query("rollback");
      const existing = await pool.query(
        `select id from tuning_proposals
          where organization_id = $1 and id = $2`,
        [input.organizationId, input.proposalId],
      );
      if (existing.rows[0]) {
        throw new LearningError(
          409,
          "Propozycja strojenia została już rozstrzygnięta.",
        );
      }
      return null;
    }
    const proposal = toProposal(row);
    let parameter: LearningParameterRecord | null = null;
    if (input.decision === "approved") {
      parameter = await writeParameterVersion(client, {
        organizationId: input.organizationId,
        parameterKey: proposal.parameterKey,
        value: proposal.proposedValue,
        sourceProposalId: proposal.id,
        actorUserId: input.actorUserId,
      });
    }
    await recordExperience(
      client,
      input.organizationId,
      learningOutcomeExperience({
        proposalId: proposal.id,
        parameterKey: proposal.parameterKey,
        currentValue: proposal.currentValue,
        proposedValue: proposal.proposedValue,
        decision: input.decision,
        backtestVerdict: proposal.backtest?.verdict ?? "unknown",
      }),
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `learning.proposal.${input.decision}`,
      subject: proposal.id,
      occurredAt: new Date().toISOString(),
      details: {
        parameterKey: proposal.parameterKey,
        proposedValue: String(proposal.proposedValue),
        ...(parameter ? { parameterVersion: String(parameter.version) } : {}),
      },
    });
    await client.query("commit");
    return { proposal, parameter };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Rollback: write a new active version carrying the previous version's
 * value (or 0 when there was no previous version). History is kept.
 */
export async function rollbackLearningParameter(
  pool: Pool,
  input: {
    organizationId: string;
    parameterKey: string;
    actorUserId: string;
  },
): Promise<LearningParameterRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select value, version from learning_parameters
        where organization_id = $1 and parameter_key = $2
        order by version desc limit 2`,
      [input.organizationId, input.parameterKey],
    );
    const versions = rows as { value: number; version: number }[];
    if (versions.length === 0) {
      await client.query("rollback");
      return null;
    }
    const targetValue =
      versions.length > 1 ? Number(versions[1].value) : 0;
    const parameter = await writeParameterVersion(client, {
      organizationId: input.organizationId,
      parameterKey: input.parameterKey,
      value: targetValue,
      sourceProposalId: null,
      actorUserId: input.actorUserId,
    });
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "learning.parameter.rollback",
      subject: input.parameterKey,
      occurredAt: new Date().toISOString(),
      details: {
        value: String(parameter.value),
        version: String(parameter.version),
      },
    });
    await client.query("commit");
    return parameter;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Weekly learning report lines for the Daily Briefing. */
export async function loadWeeklyLearningLines(
  pool: Pool,
  organizationId: string,
  now: Date = new Date(),
): Promise<string[]> {
  const experiences = await listExperiences(pool, organizationId, {
    limit: 500,
  });
  return weeklyLearningLines({ experiences, now });
}

/** Drift + open proposals summary for the CEO cycle. */
export async function loadLearningCeoSignals(
  pool: Pool,
  organizationId: string,
): Promise<{
  driftAgents: string[];
  openProposals: number;
  riskyProposals: number;
}> {
  const [scorecards, proposals] = await Promise.all([
    loadScorecards(pool, organizationId),
    listTuningProposals(pool, organizationId, "proposed"),
  ]);
  return {
    driftAgents: scorecards.filter((s) => s.drift).map((s) => s.agentId),
    openProposals: proposals.length,
    riskyProposals: proposals.filter(
      (p) => p.backtest?.verdict === "risky",
    ).length,
  };
}
