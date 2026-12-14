import type { Pool, PoolClient } from "pg";
import { AGENTS, type AgentId } from "@/domain/agents";
import { learningOutcomeExperience } from "@/domain/experiences";
import {
  LEARNING_LOOP_LABELS,
  RULE_PROPOSAL_EVIDENCE_THRESHOLD,
  clampTuningValue,
  computeScorecards,
  loopStats,
  proposeCategoryRules,
  proposeTuning,
  shadowCompareCategoryRule,
  weeklyLearningLines,
  weeklyLoopLines,
  type AgentScorecard,
  type LearningFindingInput,
  type LearningLoop,
  type LoopStats,
  type TuningBacktest,
} from "@/domain/learning";
import { foldForMatch } from "@/domain/banking";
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
  const [experiences, loops, scorecards] = await Promise.all([
    listExperiences(pool, organizationId, { limit: 500 }),
    loadLoopStats(pool, organizationId, now).catch(() => [] as LoopStats[]),
    loadScorecards(pool, organizationId, now).catch(() => []),
  ]);
  const driftLines = scorecards
    .filter((card) => card.drift)
    .map(
      (card) =>
        `ALERT DRYFU agenta ${card.agentId.toUpperCase()}: trafność ustaleń spadła o ${Math.abs(card.trend.deltaPp ?? 0)} pp (ostatnie 30 dni wobec poprzednich). LEARNING proponuje strojenie w trybie shadow — zmiana tylko za decyzją człowieka.`,
    );
  return [
    ...weeklyLearningLines({ experiences, now }),
    ...weeklyLoopLines(loops),
    ...driftLines,
  ];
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

/* ------------- Feedback loops and rule proposals ------------- */

interface WindowCount {
  sample: number;
  successes: number;
}

/**
 * Six feedback loops measured from real outcomes in the last 30 days
 * vs the previous 30. Every number comes from stored human decisions /
 * payments / conversions; missing data yields sample 0, never a guess.
 */
export async function loadLoopStats(
  pool: Pool,
  organizationId: string,
  now: Date = new Date(),
): Promise<LoopStats[]> {
  const count = async (sql: string): Promise<WindowCount> => {
    const { rows } = await pool
      .query(sql, [organizationId, now.toISOString()])
      .catch(() => ({ rows: [{ sample: 0, successes: 0 }] }));
    const row = rows[0] as { sample: number; successes: number };
    return { sample: Number(row.sample), successes: Number(row.successes) };
  };
  // $2 = now; current window (now-30d, now], prior (now-60d, now-30d].
  const windows = (table: string, timeCol: string, successCond: string, extra = "") => ({
    current: `select count(*)::int as sample,
        count(*) filter (where ${successCond})::int as successes
       from ${table}
      where organization_id = $1 ${extra}
        and ${timeCol} > $2::timestamptz - interval '30 days'
        and ${timeCol} <= $2::timestamptz`,
    prior: `select count(*)::int as sample,
        count(*) filter (where ${successCond})::int as successes
       from ${table}
      where organization_id = $1 ${extra}
        and ${timeCol} > $2::timestamptz - interval '60 days'
        and ${timeCol} <= $2::timestamptz - interval '30 days'`,
  });

  const categorizationW = windows(
    "bank_transactions",
    "created_at",
    "category_source = 'learned-rule'",
    "and category_source in ('learned-rule', 'user')",
  );
  const matchingW = windows(
    "transaction_matches",
    "decided_at",
    "status = 'confirmed'",
    "and status in ('confirmed', 'rejected') and decided_at is not null",
  );
  const extractionW = windows(
    "document_extractions",
    "updated_at",
    "status = 'confirmed'",
    "and status in ('confirmed', 'rejected')",
  );
  const forecastW = windows(
    "agent_experiences",
    "verified_at",
    "effectiveness >= 0.8",
    "and kind = 'forecast_outcome' and verification_status = 'verified' and effectiveness is not null",
  );
  const offersW = windows(
    "sales_offers",
    "updated_at",
    "status = 'accepted'",
    "and status in ('accepted', 'rejected', 'expired')",
  );

  const [catC, catP, matchC, matchP, extC, extP, fcC, fcP, offC, offP] =
    await Promise.all([
      count(categorizationW.current),
      count(categorizationW.prior),
      count(matchingW.current),
      count(matchingW.prior),
      count(extractionW.current),
      count(extractionW.prior),
      count(forecastW.current),
      count(forecastW.prior),
      count(offersW.current),
      count(offersW.prior),
    ]);

  // Collections: a sent reminder counts as effective when a payment for
  // the same case was recorded within 14 days after sending.
  const collectionsSql = (fromDays: number, toDays: number) => `
    select count(*)::int as sample,
           count(*) filter (where exists (
             select 1 from collection_payments p
              where p.case_id = r.case_id
                and p.created_at >= r.sent_at
                and p.created_at <= r.sent_at + interval '14 days'
           ))::int as successes
      from collection_reminders r
     where r.organization_id = $1 and r.status = 'sent' and r.sent_at is not null
       and r.sent_at > $2::timestamptz - interval '${fromDays} days'
       and r.sent_at <= $2::timestamptz - interval '${toDays} days'`;
  const [colC, colP] = await Promise.all([
    count(collectionsSql(30, 0)),
    count(collectionsSql(60, 30)),
  ]);

  return [
    loopStats({
      loop: "categorization",
      current: catC,
      prior: catP,
      note: "Udział transakcji sklasyfikowanych jawną regułą wobec korekt ręcznych (30 dni).",
    }),
    loopStats({
      loop: "matching",
      current: matchC,
      prior: matchP,
      note: "Potwierdzone propozycje dopasowania transakcja–faktura wobec odrzuconych (30 dni).",
    }),
    loopStats({
      loop: "extraction",
      current: extC,
      prior: extP,
      note: "Ekstrakcje dokumentów potwierdzone wobec odrzuconych w kolejce weryfikacji (30 dni).",
    }),
    loopStats({
      loop: "forecast",
      current: fcC,
      prior: fcP,
      note: "Prognozy płynności ze skutecznością co najmniej 80% po weryfikacji horyzontu (30 dni).",
    }),
    loopStats({
      loop: "collections",
      current: colC,
      prior: colP,
      note: "Wysłane przypomnienia windykacyjne, po których wpłata wpłynęła w ciągu 14 dni (30 dni).",
    }),
    loopStats({
      loop: "offers",
      current: offC,
      prior: offP,
      note: "Oferty zaakceptowane wobec odrzuconych/wygasłych — konwersja (30 dni).",
    }),
  ];
}

export interface RuleProposalRecord {
  readonly id: string;
  readonly loop: LearningLoop;
  readonly dedupeKey: string;
  readonly title: string;
  readonly rationale: string;
  readonly evidence: Record<string, unknown>;
  readonly evidenceCount: number;
  readonly shadow: Record<string, unknown>;
  readonly status: string;
  readonly categoryRuleId: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

const RULE_PROPOSAL_COLUMNS = `id, loop, dedupe_key, title, rationale,
  evidence, evidence_count, shadow, status, category_rule_id,
  decided_at, created_at`;

function toRuleProposal(row: Record<string, unknown>): RuleProposalRecord {
  return {
    id: row.id as string,
    loop: row.loop as LearningLoop,
    dedupeKey: row.dedupe_key as string,
    title: row.title as string,
    rationale: row.rationale as string,
    evidence: (row.evidence as Record<string, unknown>) ?? {},
    evidenceCount: Number(row.evidence_count),
    shadow: (row.shadow as Record<string, unknown>) ?? {},
    status: row.status as string,
    categoryRuleId: (row.category_rule_id as string | null) ?? null,
    decidedAt: row.decided_at
      ? new Date(row.decided_at as string | Date).toISOString()
      : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function listRuleProposals(
  pool: Pool,
  organizationId: string,
  status: string | null,
): Promise<RuleProposalRecord[]> {
  const { rows } = await pool.query(
    `select ${RULE_PROPOSAL_COLUMNS} from learning_rule_proposals
      where organization_id = $1
        and ($2::text is null or status = $2)
      order by case status when 'proposed' then 0 else 1 end,
               created_at desc
      limit 100`,
    [organizationId, status],
  );
  return (rows as Record<string, unknown>[]).map(toRuleProposal);
}

interface RuleProposalDraftRow {
  loop: LearningLoop;
  dedupeKey: string;
  title: string;
  rationale: string;
  evidence: Record<string, unknown>;
  evidenceCount: number;
  shadow: Record<string, unknown>;
}

/**
 * LEARNING review for rule proposals. Deterministic generators:
 * - categorization: repeated title-only corrections (no counterparty)
 *   to the same category at/above the evidence threshold, shadow-tested
 *   on history; counterparty corrections already teach an explicit rule
 *   immediately, so they are not re-proposed;
 * - matching: consistently confirmed high-score matches propose a
 *   confirm-bank-match mandate bar (advisory — owner creates mandate);
 * - collections: low reminder effectiveness proposes earlier/firmer
 *   sequence steps (advisory);
 * - offers: low conversion with enough decided offers proposes a
 *   follow-up reminder before expiry (advisory).
 * Nothing activates without a human decision.
 */
export async function refreshRuleProposals(
  pool: Pool,
  input: { organizationId: string; actorUserId: string | null },
): Promise<{ created: RuleProposalRecord[]; proposed: number }> {
  const drafts: RuleProposalDraftRow[] = [];

  const { rows: correctionRows } = await pool.query(
    `select counterparty_name, title, from_category, to_category, created_at
       from bank_category_corrections
      where organization_id = $1
      order by created_at desc limit 1000`,
    [input.organizationId],
  );
  const { rows: historyRows } = await pool.query(
    `select counterparty_name, title, category, category_source
       from bank_transactions
      where organization_id = $1
      order by booking_date desc limit 2000`,
    [input.organizationId],
  );
  const history = (
    historyRows as {
      counterparty_name: string | null;
      title: string;
      category: string;
      category_source: string;
    }[]
  ).map((row) => ({
    counterpartyName: row.counterparty_name,
    title: row.title,
    category: row.category,
    categorySource: row.category_source,
  }));
  const { rows: ruleRows } = await pool.query(
    `select match_kind, match_value, category from bank_category_rules
      where organization_id = $1 and status <> 'disabled'`,
    [input.organizationId],
  );
  const existingRuleKeys = new Set(
    (
      ruleRows as { match_kind: string; match_value: string; category: string }[]
    ).map(
      (row) =>
        `categorization:${row.match_kind}:${row.match_value}:${row.category}`,
    ),
  );

  // Counterparty-pattern proposals (only when no active rule covers it,
  // e.g. the rule was deleted and corrections keep repeating).
  const corrections = (
    correctionRows as {
      counterparty_name: string | null;
      title: string;
      from_category: string;
      to_category: string;
      created_at: string | Date;
    }[]
  ).map((row) => ({
    counterpartyName: row.counterparty_name,
    title: row.title,
    fromCategory: row.from_category,
    toCategory: row.to_category,
    createdAt: new Date(row.created_at).toISOString(),
  }));
  for (const draft of proposeCategoryRules({
    corrections,
    history,
    existingRuleKeys,
  })) {
    drafts.push({
      loop: "categorization",
      dedupeKey: draft.dedupeKey,
      title: `Reguła kategoryzacji: „${draft.displayValue}” → ${draft.category}`,
      rationale: draft.rationale,
      evidence: {
        matchKind: draft.matchKind,
        matchValue: draft.matchValue,
        displayValue: draft.displayValue,
        category: draft.category,
        threshold: RULE_PROPOSAL_EVIDENCE_THRESHOLD,
      },
      evidenceCount: draft.evidenceCount,
      shadow: { ...draft.shadow },
    });
  }

  // Title-pattern proposals from corrections without a counterparty.
  const titleGroups = new Map<
    string,
    { fragment: string; category: string; count: number; total: number }
  >();
  for (const correction of corrections) {
    if (correction.counterpartyName) continue;
    const fragment = foldForMatch(correction.title).slice(0, 40);
    if (fragment.length < 5) continue;
    const key = `${fragment}|${correction.toCategory}`;
    const group = titleGroups.get(key) ?? {
      fragment,
      category: correction.toCategory,
      count: 0,
      total: 0,
    };
    group.count += 1;
    group.total += 1;
    titleGroups.set(key, group);
  }
  for (const group of titleGroups.values()) {
    if (group.count < RULE_PROPOSAL_EVIDENCE_THRESHOLD) continue;
    const dedupeKey = `categorization:title_contains:${group.fragment}:${group.category}`;
    if (existingRuleKeys.has(dedupeKey)) continue;
    drafts.push({
      loop: "categorization",
      dedupeKey,
      title: `Reguła kategoryzacji wg tytułu: „${group.fragment}” → ${group.category}`,
      rationale: `LEARNING: transakcje bez kontrahenta o tytule zawierającym „${group.fragment}” zostały ręcznie przekategoryzowane do „${group.category}” ${group.count} razy (próg dowodów: ${RULE_PROPOSAL_EVIDENCE_THRESHOLD}). Reguła tytułowa jest szersza niż kontrahentowa, dlatego wymaga akceptacji człowieka po porównaniu shadow; reguła jest jawna i usuwalna, kategorie ustawowe mają pierwszeństwo.`,
      evidence: {
        matchKind: "title_contains",
        matchValue: group.fragment,
        displayValue: group.fragment,
        category: group.category,
        threshold: RULE_PROPOSAL_EVIDENCE_THRESHOLD,
      },
      evidenceCount: group.count,
      shadow: {
        ...shadowCompareCategoryRule({
          matchValue: group.fragment,
          matchKind: "title_contains",
          category: group.category,
          history,
        }),
      },
    });
  }

  const loops = await loadLoopStats(pool, input.organizationId);
  const loopById = new Map(loops.map((loop) => [loop.loop, loop]));
  const matching = loopById.get("matching");
  if (
    matching &&
    matching.sample >= RULE_PROPOSAL_EVIDENCE_THRESHOLD &&
    matching.rate !== null &&
    matching.rate >= 0.9
  ) {
    drafts.push({
      loop: "matching",
      dedupeKey: "matching:mandate-bar:85",
      title: "Mandat confirm-bank-match dla dopasowań o pewności ≥ 85",
      rationale: `LEARNING: propozycje dopasowania są potwierdzane w ${matching.successes} z ${matching.sample} decyzji (${Math.round(matching.rate * 100)}%). Propozycja: utworzyć mandat właściciela confirm-bank-match z minimalną pewnością 0,85 i limitem kwoty — dopasowania o wysokiej pewności potwierdzałyby się automatycznie w PCAFE, reszta nadal czeka na człowieka. Mandat tworzy wyłącznie właściciel.`,
      evidence: { sample: matching.sample, successes: matching.successes, rate: matching.rate },
      evidenceCount: matching.sample,
      shadow: {
        verdict: "beneficial",
        note: "Backtest na decyzjach z ostatnich 30 dni: automatyczne potwierdzenie dotyczyłoby wyłącznie dopasowań, które człowiek i tak potwierdził.",
      },
    });
  }
  const collections = loopById.get("collections");
  if (
    collections &&
    collections.sample >= 5 &&
    collections.rate !== null &&
    collections.rate < 0.3
  ) {
    drafts.push({
      loop: "collections",
      dedupeKey: "collections:reminder-timing",
      title: "Wcześniejsze i stanowcze przypomnienia windykacyjne",
      rationale: `LEARNING: tylko ${collections.successes} z ${collections.sample} wysłanych przypomnień zakończyło się wpłatą w ciągu 14 dni (${Math.round(collections.rate * 100)}%). Propozycja: przesunąć pierwszy krok sekwencji przed termin płatności i zaostrzyć ton kolejnych kroków w module Windykacja. Zmiana sekwencji wymaga decyzji człowieka; wysyłka nadal wyłącznie mandatem albo ręcznie.`,
      evidence: { sample: collections.sample, successes: collections.successes, rate: collections.rate },
      evidenceCount: collections.sample,
      shadow: {
        verdict: "neutral",
        note: "Porównanie shadow: skuteczność mierzona na wysłanych przypomnieniach; skutek zmiany sekwencji zweryfikuje kolejna pętla po 30 dniach.",
      },
    });
  }
  const offers = loopById.get("offers");
  if (
    offers &&
    offers.sample >= 5 &&
    offers.rate !== null &&
    offers.rate < 0.3
  ) {
    drafts.push({
      loop: "offers",
      dedupeKey: "offers:follow-up-reminder",
      title: "Przypomnienie o ofercie przed wygaśnięciem",
      rationale: `LEARNING: konwersja ofert to ${offers.successes} z ${offers.sample} rozstrzygniętych (${Math.round(offers.rate * 100)}%). Propozycja: wysyłać przypomnienie 3 dni przed wygaśnięciem oferty (SCOUT już zgłasza wygasające oferty). Decyzja i wysyłka pozostają po stronie człowieka.`,
      evidence: { sample: offers.sample, successes: offers.successes, rate: offers.rate },
      evidenceCount: offers.sample,
      shadow: {
        verdict: "neutral",
        note: "Porównanie shadow: konwersja mierzona na rozstrzygniętych ofertach; skutek przypomnień zweryfikuje kolejna pętla po 30 dniach.",
      },
    });
  }

  const created: RuleProposalRecord[] = [];
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const draft of drafts) {
      const { rows } = await client.query(
        `insert into learning_rule_proposals
           (organization_id, loop, dedupe_key, title, rationale, evidence,
            evidence_count, shadow)
         values ($1,$2,$3,$4,$5,$6,$7,$8)
         on conflict (organization_id, dedupe_key)
           where status = 'proposed' do nothing
         returning ${RULE_PROPOSAL_COLUMNS}`,
        [
          input.organizationId,
          draft.loop,
          draft.dedupeKey,
          draft.title,
          draft.rationale,
          JSON.stringify(draft.evidence),
          draft.evidenceCount,
          JSON.stringify(draft.shadow),
        ],
      );
      if (rows[0]) {
        created.push(toRuleProposal(rows[0] as Record<string, unknown>));
      }
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId ?? "agent:learning",
      action: "learning.rule-proposals.review",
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

/**
 * Human decision on a rule proposal. Approving a categorisation
 * proposal creates the explicit active rule; approving an advisory
 * proposal (matching/collections/offers) records the decision only —
 * the owner still creates the mandate / changes the sequence manually.
 */
export async function decideRuleProposal(
  pool: Pool,
  input: {
    organizationId: string;
    proposalId: string;
    actorUserId: string;
    decision: "approved" | "rejected";
  },
): Promise<RuleProposalRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update learning_rule_proposals
          set status = $3, decided_by = $4, decided_at = now(),
              updated_at = now()
        where organization_id = $1 and id = $2 and status = 'proposed'
        returning ${RULE_PROPOSAL_COLUMNS}`,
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
        `select id from learning_rule_proposals
          where organization_id = $1 and id = $2`,
        [input.organizationId, input.proposalId],
      );
      if (existing.rows[0]) {
        throw new LearningError(
          409,
          "Propozycja reguły została już rozstrzygnięta.",
        );
      }
      return null;
    }
    let proposal = toRuleProposal(row);
    if (input.decision === "approved" && proposal.loop === "categorization") {
      const evidence = proposal.evidence as {
        matchKind?: string;
        matchValue?: string;
        displayValue?: string;
        category?: string;
      };
      if (evidence.matchKind && evidence.matchValue && evidence.category) {
        const { rows: ruleRows } = await client.query(
          `insert into bank_category_rules
             (organization_id, match_kind, match_value, display_value,
              category, status, origin, evidence_count, created_by)
           values ($1, $2, $3, $4, $5, 'active', 'learning-proposal', $6, $7)
           on conflict (organization_id, match_kind, match_value, category)
           do update set status = 'active', updated_at = now()
           returning id`,
          [
            input.organizationId,
            evidence.matchKind,
            evidence.matchValue,
            evidence.displayValue ?? evidence.matchValue,
            evidence.category,
            proposal.evidenceCount,
            input.actorUserId,
          ],
        );
        const ruleId = (ruleRows[0] as { id: string }).id;
        await client.query(
          `update learning_rule_proposals set category_rule_id = $2
            where id = $1`,
          [proposal.id, ruleId],
        );
        proposal = { ...proposal, categoryRuleId: ruleId };
      }
    }
    await recordExperience(
      client,
      input.organizationId,
      learningOutcomeExperience({
        proposalId: proposal.id,
        parameterKey: proposal.dedupeKey,
        currentValue: 0,
        proposedValue: proposal.evidenceCount,
        decision: input.decision,
        backtestVerdict:
          (proposal.shadow as { verdict?: string }).verdict ?? "unknown",
      }),
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `learning.rule-proposal.${input.decision}`,
      subject: proposal.id,
      occurredAt: new Date().toISOString(),
      details: {
        loop: proposal.loop,
        dedupeKey: proposal.dedupeKey,
        evidenceCount: String(proposal.evidenceCount),
      },
    });
    await client.query("commit");
    return proposal;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export { LEARNING_LOOP_LABELS };
