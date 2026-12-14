import type { Pool } from "pg";
import {
  AGENTS,
  filterNewFindings,
  runAgentRules,
  type AgentId,
} from "@/domain/agents";
import {
  applyExperiencePriorities,
  findingOutcomeExperience,
  type PrioritizedFinding,
} from "@/domain/experiences";
import {
  recordExperience,
  relevantForAgent,
} from "@/server/agents/experiences";
import { appendAudit } from "@/server/audit";
import { complete } from "@/server/ai/service";
import { loadTwinBundle } from "@/server/twin/service";
import { emitWebhookEvent } from "@/server/publicApi/service";
import { createHash } from "node:crypto";
import { buildAgentContracts, contractForAgent } from "@/domain/brain";
import {
  ContractTimeoutError,
  runWithContract,
} from "@/domain/runtime-guards";

/**
 * Agent runner: executes the deterministic rule agents over the twin,
 * persists runs and deduplicated findings, and optionally attaches an AI
 * explanation (aggregates only, sensitivity "confidential-financial", verified:false)
 * when a provider is configured. AI failure never fails the run.
 */

export interface AgentRunResult {
  readonly runId: string;
  readonly agentId: AgentId;
  readonly status: "completed" | "failed";
  readonly findingsCount: number;
  readonly newFindingsCount: number;
  readonly costMicroUsd: number;
  readonly error: string | null;
}

async function maybeExplain(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  draft: PrioritizedFinding,
): Promise<{ explanation: string | null; costMicroUsd: number }> {
  try {
    const result = await complete(pool, {
      organizationId,
      actorUserId,
      taskClass: "classification",
      sensitivity: "confidential-financial",
      messages: [
        {
          role: "system",
          content:
            "Jesteś analitykiem finansowym SALDO. Wyjaśnij w 2-3 zdaniach po polsku, dlaczego to ustalenie jest ważne i co zrobić. Nie wymyślaj liczb spoza treści ustalenia.",
        },
        {
          role: "user",
          content: `${draft.title}\n${draft.description}\nRekomendacja regułowa: ${draft.recommendation}`,
        },
      ],
      maxCompletionTokens: 300,
    });
    return {
      explanation: result.content,
      costMicroUsd: result.costMicroUsd ?? 0,
    };
  } catch {
    // No provider configured / budget exhausted / provider error: the
    // rule-based finding stands on its own.
    return { explanation: null, costMicroUsd: 0 };
  }
}

export async function runAgents(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    agentIds: readonly AgentId[];
    explainWithAi: boolean;
  },
): Promise<AgentRunResult[]> {
  const bundle = await loadTwinBundle(pool, input.organizationId);
  const results: AgentRunResult[] = [];

  for (const agentId of input.agentIds) {
    // Contract validation at run registration: an agent without a
    // valid contract (scope, permissions, limits) does not run.
    const contract = contractForAgent(AGENTS, agentId);
    const contractHash = createHash("sha256")
      .update(JSON.stringify(contract)).digest("hex");
    const { rows: runRows } = await pool.query(
      `insert into agent_runs
         (organization_id, agent_id, trigger, created_by,
          contract_version, contract_hash)
       values ($1, $2, 'manual', $3, $4, $5) returning id`,
      [input.organizationId, agentId, input.actorUserId,
       contract.version, contractHash],
    ).catch(async () => pool.query(
      `insert into agent_runs (organization_id, agent_id, trigger, created_by)
       values ($1, $2, 'manual', $3) returning id`,
      [input.organizationId, agentId, input.actorUserId],
    ));
    const runId = (runRows[0] as { id: string }).id;
    try {
      // F-05: the contract's timeout and retry policy are enforced at
      // runtime, not just declared. A timeout after all attempts is an
      // explicit failed run (and a finding below), never a hang.
      const { value: ruleDrafts } = await runWithContract(contract, () =>
        runAgentRules(
          agentId,
          bundle.twin,
          bundle.forecast,
          bundle.extras,
        ),
      );
      // Collective learning: verified experiences of this agent's
      // competence may adjust priority within explicit bounds, always
      // annotated on the finding. Critical findings are never demoted.
      const experiences = await relevantForAgent(
        pool,
        input.organizationId,
        agentId,
      );
      // Human-approved LEARNING tuning parameters (bounded, versioned).
      const tuningRows = await pool
        .query(
          `select parameter_key, value from learning_parameters
            where organization_id = $1 and active`,
          [input.organizationId],
        )
        .then((r) => r.rows as { parameter_key: string; value: number }[])
        .catch(() => []);
      const tuningParameters: Record<string, number> = {};
      for (const row of tuningRows) {
        tuningParameters[row.parameter_key] = Number(row.value);
      }
      const drafts = applyExperiencePriorities(
        ruleDrafts.slice(0, contract.limits.maxFindings),
        experiences,
        tuningParameters,
      );
      const { rows: existing } = await pool.query(
        `select dedupe_key from agent_findings
          where organization_id = $1 and status in ('open', 'acknowledged')`,
        [input.organizationId],
      );
      const fresh = filterNewFindings(
        drafts,
        new Set(existing.map((r) => r.dedupe_key as string)),
      );

      // AI explanations run BEFORE the findings transaction opens:
      // up to maxFindings sequential provider calls must not hold a
      // DB connection/transaction (audit F-07).
      let costMicroUsd = 0;
      const explanations = new Map<string, string | null>();
      if (input.explainWithAi) {
        for (const draft of fresh) {
          const explained = await maybeExplain(
            pool,
            input.organizationId,
            input.actorUserId,
            draft,
          );
          explanations.set(draft.dedupeKey, explained.explanation);
          costMicroUsd += explained.costMicroUsd;
        }
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        for (const draft of fresh) {
          const explanation = explanations.get(draft.dedupeKey) ?? null;
          await client.query(
            `insert into agent_findings
               (organization_id, run_id, agent_id, type, severity, title,
                description, evidence, recommendation, dedupe_key, ai_explanation,
                priority, priority_note, experience_refs)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             on conflict (organization_id, dedupe_key)
               where status in ('open', 'acknowledged') do nothing`,
            [
              input.organizationId,
              runId,
              draft.agentId,
              draft.type,
              draft.severity,
              draft.title,
              draft.description,
              JSON.stringify(draft.evidence),
              draft.recommendation,
              draft.dedupeKey,
              explanation,
              draft.priority,
              draft.priorityNote,
              JSON.stringify(draft.experienceRefs),
            ],
          );
        }
        await appendAudit(client, {
          organizationId: input.organizationId,
          actor: `agent:${agentId}`,
          action: "agents.run",
          subject: runId,
          occurredAt: new Date().toISOString(),
          details: {
            findings: String(drafts.length),
            newFindings: String(fresh.length),
          },
        });
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }

      for (const draft of fresh) {
        await emitWebhookEvent(pool, {
          organizationId: input.organizationId,
          type: "finding.created",
          data: {
            agentId: draft.agentId,
            type: draft.type,
            severity: draft.severity,
            title: draft.title,
            priority: draft.priority,
          },
        });
      }
      await pool.query(
        `update agent_runs
            set status = 'completed', findings_count = $2,
                new_findings_count = $3, cost_micro_usd = $4,
                finished_at = now()
          where id = $1`,
        [runId, drafts.length, fresh.length, costMicroUsd],
      );
      results.push({
        runId,
        agentId,
        status: "completed",
        findingsCount: drafts.length,
        newFindingsCount: fresh.length,
        costMicroUsd,
        error: null,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Nieznany błąd agenta.";
      if (error instanceof ContractTimeoutError) {
        // F-05: a contract timeout is also a finding for the operator,
        // not only a failed run row.
        await pool
          .query(
            `insert into agent_findings
               (organization_id, run_id, agent_id, type, severity, title,
                description, evidence, recommendation, dedupe_key)
             values ($1,$2,$3,'contract_timeout','warning',$4,$5,'[]'::jsonb,$6,$7)
             on conflict (organization_id, dedupe_key)
               where status in ('open', 'acknowledged') do nothing`,
            [
              input.organizationId,
              runId,
              agentId,
              `Agent ${agentId}: przekroczenie czasu kontraktu`,
              message,
              "Sprawdź obciążenie i dane wejściowe agenta; kontrakt (timeout/retry) jest egzekwowany w runtime (F-05).",
              `contract-timeout:${agentId}:${new Date().toISOString().slice(0, 10)}`,
            ],
          )
          .catch(() => undefined);
      }
      await pool
        .query(
          `update agent_runs set status = 'failed', error = $2, finished_at = now()
            where id = $1`,
          [runId, message],
        )
        .catch(() => undefined);
      results.push({
        runId,
        agentId,
        status: "failed",
        findingsCount: 0,
        newFindingsCount: 0,
        costMicroUsd: 0,
        error: message,
      });
    }
  }
  return results;
}

export function agentCatalog() {
  const contracts = buildAgentContracts(AGENTS);
  return AGENTS.map((agent) => ({
    ...agent,
    contract: contracts.find((c) => c.agentId === agent.id) ?? null,
  }));
}

export async function agentEffectiveness(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select agent_id,
            count(*) filter (where status = 'open')::int as open_count,
            count(*) filter (where status = 'acknowledged')::int as acknowledged,
            count(*) filter (where status = 'dismissed')::int as dismissed
       from agent_findings where organization_id = $1 group by agent_id`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const byAgent = new Map(rows.map((r) => [r.agent_id as string, r]));
  return AGENTS.map((agent) => {
    const row = byAgent.get(agent.id);
    const acknowledged = Number(row?.acknowledged ?? 0);
    const dismissed = Number(row?.dismissed ?? 0);
    const decided = acknowledged + dismissed;
    return {
      agentId: agent.id,
      open: Number(row?.open_count ?? 0),
      acknowledged, dismissed,
      acceptanceRate: decided > 0 ? Math.round((acknowledged / decided) * 100) : null,
    };
  });
}

export async function listFindings(
  pool: Pool,
  organizationId: string,
  status: string | null,
) {
  const { rows } = await pool.query(
    `select id, run_id, agent_id, type, severity, title, description,
            evidence, recommendation, status, ai_explanation, priority,
            priority_note, experience_refs, created_at
       from agent_findings
      where organization_id = $1
        and ($2::text is null or status = $2)
      order by priority desc,
               case severity when 'critical' then 0 when 'warning' then 1 else 2 end,
               created_at desc
      limit 200`,
    [organizationId, status],
  );
  return rows.map((row) => ({
    id: row.id as string,
    runId: (row.run_id as string | null) ?? null,
    agentId: row.agent_id as string,
    type: row.type as string,
    severity: row.severity as string,
    title: row.title as string,
    description: row.description as string,
    evidence: row.evidence as unknown,
    recommendation: row.recommendation as string,
    status: row.status as string,
    aiExplanation: (row.ai_explanation as string | null) ?? null,
    priority: Number(row.priority ?? 30),
    priorityNote: (row.priority_note as string | null) ?? null,
    experienceRefs: (row.experience_refs as string[] | null) ?? [],
    aiVerified: false as const,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
}

export async function decideFinding(
  pool: Pool,
  input: {
    organizationId: string;
    findingId: string;
    actorUserId: string;
    status: "acknowledged" | "dismissed" | "open";
  },
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update agent_findings
          set status = $3, decided_by = $4, decided_at = now(), updated_at = now()
        where organization_id = $1 and id = $2
        returning id, agent_id, type, severity, title, dedupe_key`,
      [input.organizationId, input.findingId, input.status, input.actorUserId],
    );
    const row = rows[0] as
      | {
          id: string;
          agent_id: AgentId;
          type: string;
          severity: "info" | "warning" | "critical";
          title: string;
          dedupe_key: string;
        }
      | undefined;
    if (!row) {
      await client.query("rollback");
      return false;
    }
    // Collective learning: the user's decision is a verified outcome.
    // Reopening removes the verdict, so the experience returns to
    // pending/unverified instead of teaching from a withdrawn decision.
    if (input.status === "open") {
      await client.query(
        `update agent_experiences
            set outcome = 'pending', effectiveness = null, actual = null,
                verification_status = 'unverified', verified_at = null,
                updated_at = now()
          where organization_id = $1 and kind = 'finding_outcome'
            and subject_key = $2`,
        [input.organizationId, `finding:${input.findingId}`],
      );
    } else {
      await recordExperience(
        client,
        input.organizationId,
        findingOutcomeExperience({
          findingId: row.id,
          agentId: row.agent_id,
          type: row.type,
          severity: row.severity,
          title: row.title,
          dedupeKey: row.dedupe_key,
          decision: input.status,
        }),
      );
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `agents.finding.${input.status}`,
      subject: input.findingId,
      occurredAt: new Date().toISOString(),
      details: { agentId: row.agent_id, type: row.type },
    });
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
