import type { Pool } from "pg";
import type { AgentId } from "@/domain/agents";
import { strategyOutcomeExperience } from "@/domain/experiences";
import { monthlyReportPeriod } from "@/domain/reports";
import {
  buildDecisionPackages,
  guardianVerifyPackage,
  simulateScenarios,
  type CollectiveFinding,
  type DecisionPackageDraft,
  type DecisionStatus,
  type ScenarioParams,
  type StrategyContext,
} from "@/domain/strategy";
import { diffDays } from "@/domain/twin";
import { runAgents } from "@/server/agents/service";
import {
  listExperiences,
  recordExperience,
} from "@/server/agents/experiences";
import { appendAudit } from "@/server/audit";
import { buildReportForOrganization } from "@/server/reports/service";
import { loadLearningCeoSignals } from "@/server/learning/service";
import { organizationContext } from "@/server/tax/service";
import { loadTwinBundle } from "@/server/twin/service";

/**
 * SALDO COLLECTIVE service (Etap III): assembles the strategy context from
 * the twin, forecast, previous-month financial report and the experience
 * memory; runs the full collective cycle (analyst agents → STRATEGIST →
 * RED TEAM → GUARDIAN → CEO) and persists decision packages. Agents
 * execute nothing — a human decides, and the decision feeds the memory.
 */

export class StrategyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const ANALYST_AGENTS: readonly AgentId[] = [
  "cfo",
  "future",
  "guardian",
  "tax",
  "accountant",
  "ngo",
  "scout",
  "legal",
  "banking",
  // BRAIN agents (Etap C) also produce findings; without them the
  // scheduled refresh never surfaces case deadlines, payment
  // duplicates or memory conflicts (audit F-06).
  "payroll",
  "memory",
  "government",
  "document",
  "payment",
  "supplier",
  "grant",
];

export async function loadStrategyContext(
  pool: Pool,
  organizationId: string,
): Promise<StrategyContext> {
  const org = await organizationContext(pool, organizationId);
  if (!org) throw new StrategyError(404, "Nie znaleziono organizacji.");
  const bundle = await loadTwinBundle(pool, organizationId);
  const { twin, forecast, extras } = bundle;

  // Previous closed month report as the revenue/cost base (×3 = 90 days).
  // Failure or empty report falls back to bank inflow, labelled as proxy.
  let revenue90Minor: number | null = null;
  let costs90Minor: number | null = null;
  let marginPercent: number | null = null;
  let dsoDays: number | null = null;
  let reportSource: "ledger" | "documents" | "none" = "none";
  let pendingProposals = 0;
  let unpostedDocuments = 0;
  let revenueSource = "brak bazy przychodów";
  try {
    const { report } = await buildReportForOrganization(
      pool,
      organizationId,
      monthlyReportPeriod(twin.asOf),
    );
    reportSource = report.profitAndLoss.source;
    pendingProposals = report.completeness.pendingProposals;
    unpostedDocuments = report.completeness.unpostedDocuments;
    dsoDays = report.receivablesPayables.receivables.dsoDays;
    marginPercent = report.profitAndLoss.marginPercent;
    if (report.profitAndLoss.totalRevenueMinor !== null) {
      revenue90Minor = report.profitAndLoss.totalRevenueMinor * 3;
      revenueSource = `raport ${report.period.label} × 3 (${report.profitAndLoss.sourceLabel})`;
    }
    if (report.profitAndLoss.totalCostsMinor !== null) {
      costs90Minor = report.profitAndLoss.totalCostsMinor * 3;
    }
  } catch {
    // Report unavailable: fall through to the labelled inflow proxy.
  }
  if (revenue90Minor === null && twin.flows.inflow90Minor > 0) {
    revenue90Minor = twin.flows.inflow90Minor;
    revenueSource = "wpływy bankowe 90 dni (przybliżenie przychodów)";
  }
  if (costs90Minor === null && twin.flows.outflow90Minor > 0) {
    costs90Minor = twin.flows.outflow90Minor;
  }

  const open = twin.receivables.openMinor;
  const byBuyer = new Map<string, number>();
  for (const item of twin.receivables.items) {
    byBuyer.set(item.buyerName, (byBuyer.get(item.buyerName) ?? 0) + item.openMinor);
  }
  const topBuyerSharePercent =
    open > 0 && byBuyer.size > 0
      ? (Math.max(...byBuyer.values()) / open) * 100
      : null;

  const experiences = await listExperiences(pool, organizationId, {
    limit: 500,
  }).catch(() => []);
  const rejectedByKind: Record<string, number> = {};
  const acceptedByKind: Record<string, number> = {};
  for (const exp of experiences) {
    if (exp.kind !== "strategy_outcome") continue;
    const kind = exp.assumptions.scenarioKind;
    if (typeof kind !== "string") continue;
    if (exp.outcome === "refuted") {
      rejectedByKind[kind] = (rejectedByKind[kind] ?? 0) + 1;
    }
    if (exp.outcome === "confirmed") {
      acceptedByKind[kind] = (acceptedByKind[kind] ?? 0) + 1;
    }
  }
  const findingOutcomes = experiences.filter(
    (e) => e.kind === "finding_outcome" && e.verificationStatus === "verified",
  );

  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  return {
    asOf: twin.asOf,
    organizationKind: org.kind,
    revenue90Minor,
    revenueSource,
    costs90Minor,
    marginPercent,
    costsByCategory90: twin.costsByCategory90,
    freeCashMinor: twin.cash.freeMinor,
    restrictedCashMinor: twin.cash.restrictedMinor,
    monthlyOutflowMinor: Math.round(twin.flows.outflow90Minor / 3),
    openReceivablesMinor: open,
    overdueReceivablesMinor: twin.receivables.overdueMinor,
    dsoDays,
    topBuyerSharePercent,
    forecastMinBalanceMinor: base?.minBalanceMinor ?? null,
    forecastFirstNegativeDate: base?.firstNegativeDate ?? null,
    taxPayableMinor: twin.tax.vatPayableMinor,
    healthScore: twin.health.score,
    grantProjects: (extras.ngo?.projects ?? []).map((project) => ({
      id: project.id,
      name: project.name,
      status: project.status,
      periodEnd: project.periodEnd,
      grantAmountMinor: project.grantAmountMinor,
      grantAllocatedMinor: project.grantAllocatedMinor,
      projectBalanceMinor: project.projectBalanceMinor,
    })),
    completeness: {
      hasBankBalance: twin.cash.totalMinor !== null,
      transactions90: extras.transactions.filter(
        (tx) => diffDays(tx.bookingDate, twin.asOf) <= 90,
      ).length,
      reportSource,
      pendingProposals,
      unpostedDocuments,
      taxComplete: twin.tax.complete,
    },
    experienceSignals: {
      rejectedByKind,
      acceptedByKind,
      dismissedFindings: findingOutcomes.filter((e) => e.outcome === "refuted")
        .length,
      acknowledgedFindings: findingOutcomes.filter(
        (e) => e.outcome === "confirmed",
      ).length,
    },
  };
}

export async function simulateForOrganization(
  pool: Pool,
  organizationId: string,
  params: ScenarioParams,
) {
  const context = await loadStrategyContext(pool, organizationId);
  const { scenarios, unavailable } = simulateScenarios(context, params);
  const guardian = guardianVerifyPackage(scenarios, context, params);
  return {
    asOf: context.asOf,
    organizationKind: context.organizationKind,
    context: {
      revenue90Minor: context.revenue90Minor,
      revenueSource: context.revenueSource,
      costs90Minor: context.costs90Minor,
      marginPercent: context.marginPercent,
      freeCashMinor: context.freeCashMinor,
      restrictedCashMinor: context.restrictedCashMinor,
      monthlyOutflowMinor: context.monthlyOutflowMinor,
      openReceivablesMinor: context.openReceivablesMinor,
      overdueReceivablesMinor: context.overdueReceivablesMinor,
      dsoDays: context.dsoDays,
      healthScore: context.healthScore,
      completeness: context.completeness,
    },
    params,
    scenarios,
    unavailable,
    guardian,
    aiVerified: false as const,
  };
}

async function loadOpenFindings(
  pool: Pool,
  organizationId: string,
): Promise<CollectiveFinding[]> {
  const { rows } = await pool.query(
    `select id, agent_id, type, severity, title, description, recommendation,
            priority, status, dedupe_key
       from agent_findings
      where organization_id = $1 and status = 'open'
      order by priority desc, created_at desc
      limit 200`,
    [organizationId],
  );
  return rows.map((row) => ({
    id: row.id as string,
    agentId: row.agent_id as AgentId,
    type: row.type as string,
    severity: row.severity as CollectiveFinding["severity"],
    title: row.title as string,
    description: row.description as string,
    recommendation: row.recommendation as string,
    priority: Number(row.priority ?? 30),
    status: row.status as string,
    dedupeKey: row.dedupe_key as string,
  }));
}


/**
 * OPERATOR + LEARNING state as collective findings for the CEO cycle:
 * failed/blocked internal tasks and agent drift / open tuning proposals
 * compete for Top-3 priorities like every other agent's findings.
 */
async function loadOperatorLearningFindings(
  pool: Pool,
  organizationId: string,
): Promise<CollectiveFinding[]> {
  const findings: CollectiveFinding[] = [];
  try {
    const { rows } = await pool.query(
      `select id, kind, status, error from operator_tasks
        where organization_id = $1 and status in ('failed', 'blocked')
          and created_at > now() - interval '7 days'
        order by created_at desc limit 10`,
      [organizationId],
    );
    for (const row of rows as {
      id: string;
      kind: string;
      status: string;
      error: string | null;
    }[]) {
      findings.push({
        id: row.id,
        agentId: "operator",
        type:
          row.status === "failed"
            ? "operator-task-failed"
            : "operator-task-blocked",
        severity: row.status === "failed" ? "warning" : "info",
        title:
          row.status === "failed"
            ? `Zadanie OPERATORA „${row.kind}” trafiło do dead-letter`
            : `Zadanie OPERATORA „${row.kind}” zablokowane`,
        description: row.error ?? "Brak szczegółów błędu w zadaniu.",
        recommendation:
          "Sprawdź kolejkę OPERATORA: popraw konfigurację albo zakolejkuj zadanie ponownie; operacje mandatowe nadal wymagają Etapu IV.",
        priority: row.status === "failed" ? 60 : 30,
        status: "open",
        dedupeKey: `operator:${row.status}:${row.id}`,
      });
    }
  } catch {
    // Operator tables unavailable: CEO cycle continues without them.
  }
  try {
    const signals = await loadLearningCeoSignals(pool, organizationId);
    for (const agentId of signals.driftAgents) {
      findings.push({
        id: `learning-drift:${agentId}`,
        agentId: "learning",
        type: "learning-drift",
        severity: "warning",
        title: `Dryf skuteczności agenta ${agentId.toUpperCase()}`,
        description:
          "LEARNING wykrył spadek trafności ustaleń tego agenta o co najmniej 20 pp (ostatnie 30 dni vs poprzednie 60) przy wystarczającej próbie.",
        recommendation:
          "Przejrzyj kartę skuteczności na ekranie LEARNING i rozważ propozycję strojenia priorytetów.",
        priority: 60,
        status: "open",
        dedupeKey: `learning:drift:${agentId}`,
      });
    }
    if (signals.openProposals > 0) {
      findings.push({
        id: "learning-proposals-open",
        agentId: "learning",
        type: "learning-proposals-open",
        severity: "info",
        title: `${signals.openProposals} propozycji strojenia LEARNING czeka na decyzję`,
        description: `Propozycje przeszły backtest shadow${signals.riskyProposals > 0 ? `; ${signals.riskyProposals} oznaczono jako ryzykowne` : ""}. Żaden parametr nie zmieni się bez decyzji człowieka.`,
        recommendation:
          "Zatwierdź albo odrzuć propozycje na ekranie LEARNING; zatwierdzone są odwracalne rollbackiem.",
        priority: 30,
        status: "open",
        dedupeKey: "learning:proposals-open",
      });
    }
  } catch {
    // Learning tables unavailable: CEO cycle continues without them.
  }
  return findings;
}

export interface DecisionPackageRecord {
  readonly id: string;
  readonly topic: string;
  readonly problem: string;
  readonly options: DecisionPackageDraft["options"];
  readonly redTeam: DecisionPackageDraft["redTeam"];
  readonly guardian: DecisionPackageDraft["guardian"];
  readonly ceoRecommendation: string;
  readonly recommendedOptionId: string;
  readonly priorities: DecisionPackageDraft["priorities"];
  readonly conflicts: DecisionPackageDraft["conflicts"];
  readonly findingIds: readonly string[];
  readonly status: DecisionStatus;
  readonly decisionReason: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

const PACKAGE_COLUMNS = `id, topic, problem, options, red_team, guardian,
  ceo_recommendation, recommended_option_id, priorities, conflicts,
  finding_ids, status, decision_reason, decided_at, created_at`;

function toPackage(row: Record<string, unknown>): DecisionPackageRecord {
  return {
    id: row.id as string,
    topic: row.topic as string,
    problem: row.problem as string,
    options: row.options as DecisionPackageRecord["options"],
    redTeam: row.red_team as DecisionPackageRecord["redTeam"],
    guardian: row.guardian as DecisionPackageRecord["guardian"],
    ceoRecommendation: row.ceo_recommendation as string,
    recommendedOptionId: row.recommended_option_id as string,
    priorities: row.priorities as DecisionPackageRecord["priorities"],
    conflicts: row.conflicts as DecisionPackageRecord["conflicts"],
    findingIds: (row.finding_ids as string[] | null) ?? [],
    status: row.status as DecisionStatus,
    decisionReason: (row.decision_reason as string | null) ?? null,
    decidedAt: row.decided_at
      ? new Date(row.decided_at as string | Date).toISOString()
      : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function listDecisionPackages(
  pool: Pool,
  organizationId: string,
  status: string | null,
): Promise<DecisionPackageRecord[]> {
  const { rows } = await pool.query(
    `select ${PACKAGE_COLUMNS} from decision_packages
      where organization_id = $1
        and ($2::text is null or status = $2)
      order by case status when 'proposed' then 0 else 1 end,
               created_at desc
      limit 100`,
    [organizationId, status],
  );
  return (rows as Record<string, unknown>[]).map(toPackage);
}

/**
 * Full collective cycle: analyst agents refresh findings, STRATEGIST
 * simulates, RED TEAM criticizes (inside the simulation), GUARDIAN
 * verifies the package, CEO deduplicates, flags conflicts, sets Top 3
 * priorities and persists decision packages (deduplicated while proposed).
 * The CEO run is recorded in agent_runs like every other agent run.
 */
export async function runCeoCollective(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    params: ScenarioParams;
  },
) {
  const analystRuns = await runAgents(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    agentIds: ANALYST_AGENTS,
    explainWithAi: false,
  });

  const { rows: runRows } = await pool.query(
    `insert into agent_runs (organization_id, agent_id, trigger, created_by)
     values ($1, 'ceo', 'manual', $2) returning id`,
    [input.organizationId, input.actorUserId],
  );
  const runId = (runRows[0] as { id: string }).id;

  try {
    const [context, openFindings, operatorLearning] = await Promise.all([
      loadStrategyContext(pool, input.organizationId),
      loadOpenFindings(pool, input.organizationId),
      loadOperatorLearningFindings(pool, input.organizationId),
    ]);
    const findings = [...openFindings, ...operatorLearning];
    const { scenarios, unavailable } = simulateScenarios(context, input.params);
    const guardian = guardianVerifyPackage(scenarios, context, input.params);
    const { priorities, conflicts, packages } = buildDecisionPackages({
      findings,
      scenarios,
      guardian,
      context,
    });

    const created: DecisionPackageRecord[] = [];
    const client = await pool.connect();
    try {
      await client.query("begin");
      for (const pkg of packages) {
        const { rows } = await client.query(
          `insert into decision_packages
             (organization_id, run_id, topic, problem, options, red_team,
              guardian, ceo_recommendation, recommended_option_id, priorities,
              conflicts, finding_ids, dedupe_key)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           on conflict (organization_id, dedupe_key)
             where status = 'proposed' do nothing
           returning ${PACKAGE_COLUMNS}`,
          [
            input.organizationId,
            runId,
            pkg.topic,
            pkg.problem,
            JSON.stringify(pkg.options),
            JSON.stringify(pkg.redTeam),
            JSON.stringify(pkg.guardian),
            pkg.ceoRecommendation,
            pkg.recommendedOptionId,
            JSON.stringify(pkg.priorities),
            JSON.stringify(pkg.conflicts),
            JSON.stringify(pkg.findingIds),
            pkg.dedupeKey,
          ],
        );
        if (rows[0]) {
          created.push(toPackage(rows[0] as Record<string, unknown>));
        }
      }
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: "agent:ceo",
        action: "strategy.ceo_run",
        subject: runId,
        occurredAt: new Date().toISOString(),
        details: {
          priorities: String(priorities.length),
          conflicts: String(conflicts.length),
          packagesCreated: String(created.length),
          guardianVerdict: guardian.verdict,
        },
      });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    await pool.query(
      `update agent_runs
          set status = 'completed', findings_count = $2,
              new_findings_count = $3, finished_at = now()
        where id = $1`,
      [runId, findings.length, created.length],
    );

    // Etap IV: CEO proposes PCAFE operations for posting proposals an
    // active mandate could book. Auto-approval happens only inside the
    // mandate; everything else waits for a human on /autonomy. Dynamic
    // import avoids the strategy -> autonomy -> operator -> strategy cycle.
    const autonomyProposals = await import("@/server/autonomy/service")
      .then((m) =>
        m.proposeCeoOperations(pool, {
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
        }),
      )
      .catch(() => ({ proposed: 0, autoApproved: 0, awaitingHuman: 0 }));

    return {
      runId,
      analystRuns,
      autonomyProposals,
      priorities,
      conflicts,
      packages: created,
      packagesProposed: packages.length,
      scenarios,
      unavailable,
      guardian,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Nieznany błąd cyklu CEO.";
    await pool
      .query(
        `update agent_runs set status = 'failed', error = $2, finished_at = now()
          where id = $1`,
        [runId, message],
      )
      .catch(() => undefined);
    throw error;
  }
}

/**
 * Human decision on a package. The decision (with reason) is audited and
 * recorded as a verified strategy_outcome experience, so RED TEAM and
 * STRATEGIST learn from rejections before the next similar scenario.
 */
export async function decideDecisionPackage(
  pool: Pool,
  input: {
    organizationId: string;
    packageId: string;
    actorUserId: string;
    decision: "accepted" | "rejected" | "deferred";
    reason: string | null;
  },
): Promise<DecisionPackageRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update decision_packages
          set status = $3, decision_reason = $4, decided_by = $5,
              decided_at = now(), updated_at = now()
        where organization_id = $1 and id = $2 and status = 'proposed'
        returning ${PACKAGE_COLUMNS}`,
      [
        input.organizationId,
        input.packageId,
        input.decision,
        input.reason,
        input.actorUserId,
      ],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      await client.query("rollback");
      // Distinguish "not found / other tenant" (404) from "already decided".
      const existing = await pool.query(
        `select id from decision_packages
          where organization_id = $1 and id = $2`,
        [input.organizationId, input.packageId],
      );
      if (existing.rows[0]) {
        throw new StrategyError(
          409,
          "Pakiet decyzyjny został już rozstrzygnięty.",
        );
      }
      return null;
    }
    const pkg = toPackage(row);
    const recommended = pkg.options.find(
      (option) => option.id === pkg.recommendedOptionId,
    );
    await recordExperience(
      client,
      input.organizationId,
      strategyOutcomeExperience({
        packageId: pkg.id,
        topic: pkg.topic,
        problem: pkg.problem,
        recommendedOptionId: pkg.recommendedOptionId,
        scenarioKind: recommended?.scenarioKind ?? null,
        decision: input.decision,
        reason: input.reason,
      }),
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `strategy.package.${input.decision}`,
      subject: pkg.id,
      occurredAt: new Date().toISOString(),
      details: {
        topic: pkg.topic,
        recommendedOptionId: pkg.recommendedOptionId,
      },
    });
    await client.query("commit");
    return pkg;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Latest proposed CEO priorities, for the Daily Briefing section. */
export async function loadCeoPrioritiesForBriefing(
  pool: Pool,
  organizationId: string,
): Promise<{ rank: number; title: string; justification: string }[]> {
  const { rows } = await pool.query(
    `select priorities from decision_packages
      where organization_id = $1 and status = 'proposed'
      order by created_at desc limit 1`,
    [organizationId],
  );
  const priorities = (rows[0] as { priorities?: unknown } | undefined)
    ?.priorities;
  if (!Array.isArray(priorities)) return [];
  return priorities
    .filter(
      (p): p is { rank: number; title: string; justification: string } =>
        typeof p === "object" &&
        p !== null &&
        typeof (p as { title?: unknown }).title === "string",
    )
    .slice(0, 3)
    .map((p) => ({
      rank: Number(p.rank ?? 0),
      title: p.title,
      justification: String(p.justification ?? ""),
    }));
}
