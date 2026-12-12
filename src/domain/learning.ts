/**
 * SALDO LEARNING (Etap III): meta-analysis of the collective over the
 * verified experience memory. LEARNING produces scorecards, drift
 * warnings and tuning PROPOSALS — never silent changes. A proposal is
 * backtested in shadow mode on historical decided findings, a human
 * approves or rejects it, and an approved change only moves a finding
 * priority parameter inside explicit bounds (±15), versioned and
 * reversible. It never changes tax rules, permissions or code, and it
 * never demotes critical findings.
 */
import type { AgentId, FindingSeverity } from "./agents.ts";
import {
  MAX_PRIORITY_ADJUSTMENT,
  SEVERITY_BASE_PRIORITY,
  type ExperienceRecord,
} from "./experiences.ts";

export interface LearningFindingInput {
  readonly agentId: AgentId;
  readonly type: string;
  readonly severity: FindingSeverity;
  readonly status: "open" | "acknowledged" | "dismissed";
  readonly createdAt: string;
  readonly decidedAt: string | null;
}

export interface AgentScorecard {
  readonly agentId: AgentId;
  readonly findingsTotal: number;
  readonly decided: number;
  readonly acknowledged: number;
  readonly dismissed: number;
  readonly confirmedRate: number | null;
  readonly falseInterventionRate: number | null;
  readonly experiencesVerified: number;
  /** Mean effectiveness of verified experiences; null without data. */
  readonly meanEffectiveness: number | null;
  /** Forecast calibration (FUTURE): mean absolute error in grosze. */
  readonly forecastMeanAbsErrorMinor: number | null;
  readonly trend: {
    readonly last30Rate: number | null;
    readonly priorRate: number | null;
    readonly deltaPp: number | null;
    readonly last30Decided: number;
    readonly priorDecided: number;
    readonly smallSample: boolean;
  };
  /** Confirmed rate fell by at least 20 pp with enough samples. */
  readonly drift: boolean;
  readonly smallSample: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function rate(acknowledged: number, decided: number): number | null {
  return decided === 0 ? null : acknowledged / decided;
}

export function computeScorecards(input: {
  agentIds: readonly AgentId[];
  findings: readonly LearningFindingInput[];
  experiences: readonly ExperienceRecord[];
  now: Date;
}): AgentScorecard[] {
  const nowMs = input.now.getTime();
  return input.agentIds.map((agentId) => {
    const findings = input.findings.filter((f) => f.agentId === agentId);
    const decidedList = findings.filter((f) => f.status !== "open");
    const acknowledged = decidedList.filter(
      (f) => f.status === "acknowledged",
    ).length;
    const dismissed = decidedList.length - acknowledged;
    const own = input.experiences.filter(
      (e) => e.agentId === agentId && e.verificationStatus === "verified",
    );
    const scored = own.filter((e) => e.effectiveness !== null);
    const forecastErrors = own
      .filter(
        (e) =>
          e.kind === "forecast_outcome" &&
          typeof e.actual?.errorMinor === "number",
      )
      .map((e) => Math.abs(e.actual?.errorMinor as number));

    const decidedAtMs = (f: LearningFindingInput) =>
      new Date(f.decidedAt ?? f.createdAt).getTime();
    const last30 = decidedList.filter(
      (f) => nowMs - decidedAtMs(f) <= 30 * DAY_MS,
    );
    const prior = decidedList.filter((f) => {
      const age = nowMs - decidedAtMs(f);
      return age > 30 * DAY_MS && age <= 90 * DAY_MS;
    });
    const last30Rate = rate(
      last30.filter((f) => f.status === "acknowledged").length,
      last30.length,
    );
    const priorRate = rate(
      prior.filter((f) => f.status === "acknowledged").length,
      prior.length,
    );
    const deltaPp =
      last30Rate === null || priorRate === null
        ? null
        : Math.round((last30Rate - priorRate) * 1000) / 10;
    const trendSmall = last30.length < 3 || prior.length < 3;

    return {
      agentId,
      findingsTotal: findings.length,
      decided: decidedList.length,
      acknowledged,
      dismissed,
      confirmedRate: rate(acknowledged, decidedList.length),
      falseInterventionRate: rate(dismissed, decidedList.length),
      experiencesVerified: own.length,
      meanEffectiveness:
        scored.length === 0
          ? null
          : Math.round(
              (scored.reduce((sum, e) => sum + (e.effectiveness ?? 0), 0) /
                scored.length) *
                10000,
            ) / 10000,
      forecastMeanAbsErrorMinor:
        forecastErrors.length === 0
          ? null
          : Math.round(
              forecastErrors.reduce((sum, e) => sum + e, 0) /
                forecastErrors.length,
            ),
      trend: {
        last30Rate,
        priorRate,
        deltaPp,
        last30Decided: last30.length,
        priorDecided: prior.length,
        smallSample: trendSmall,
      },
      drift: !trendSmall && deltaPp !== null && deltaPp <= -20,
      smallSample: decidedList.length < 5,
    } satisfies AgentScorecard;
  });
}

/* ------------------------- Tuning proposals -------------------------- */

/** Priority parameter identity: one agent, one finding type (or *). */
export function tuningParameterKey(agentId: AgentId, findingType: string): string {
  return `finding_priority:${agentId}:${findingType}`;
}

export function clampTuningValue(value: number): number {
  return Math.max(
    -MAX_PRIORITY_ADJUSTMENT,
    Math.min(MAX_PRIORITY_ADJUSTMENT, Math.round(value)),
  );
}

export interface TuningBacktest {
  readonly sampleDecided: number;
  readonly acknowledged: number;
  readonly dismissed: number;
  /** Dismissed findings the change would have pushed below attention. */
  readonly wouldDemoteDismissed: number;
  /** Acknowledged findings it would have wrongly pushed down (harm). */
  readonly wouldDemoteAcknowledged: number;
  readonly wouldPromoteAcknowledged: number;
  readonly wouldPromoteDismissed: number;
  readonly netBenefit: number;
  readonly verdict: "beneficial" | "neutral" | "risky" | "insufficient-data";
  readonly note: string;
}

/** Priority at/above which a finding counts as "needs attention". */
export const ATTENTION_THRESHOLD = 50;

/**
 * Shadow backtest: replay historical decided findings of this agent/type
 * with the proposed priority delta and count who would cross the
 * attention threshold. Critical findings are never demoted, exactly as
 * in production priority adjustment.
 */
export function backtestTuning(input: {
  agentId: AgentId;
  findingType: string;
  currentValue: number;
  proposedValue: number;
  findings: readonly LearningFindingInput[];
}): TuningBacktest {
  const delta = clampTuningValue(input.proposedValue) - clampTuningValue(input.currentValue);
  const sample = input.findings.filter(
    (f) =>
      f.agentId === input.agentId &&
      (input.findingType === "*" || f.type === input.findingType) &&
      f.status !== "open",
  );
  let wouldDemoteDismissed = 0;
  let wouldDemoteAcknowledged = 0;
  let wouldPromoteAcknowledged = 0;
  let wouldPromoteDismissed = 0;
  for (const finding of sample) {
    const base = SEVERITY_BASE_PRIORITY[finding.severity];
    const before = base + clampTuningValue(input.currentValue);
    let after = base + clampTuningValue(input.proposedValue);
    if (finding.severity === "critical" && after < base) after = base;
    const wasAttention = before >= ATTENTION_THRESHOLD;
    const isAttention = after >= ATTENTION_THRESHOLD;
    if (wasAttention && !isAttention) {
      if (finding.status === "dismissed") wouldDemoteDismissed += 1;
      else wouldDemoteAcknowledged += 1;
    }
    if (!wasAttention && isAttention) {
      if (finding.status === "acknowledged") wouldPromoteAcknowledged += 1;
      else wouldPromoteDismissed += 1;
    }
  }
  const acknowledged = sample.filter((f) => f.status === "acknowledged").length;
  const dismissed = sample.length - acknowledged;
  const netBenefit =
    wouldDemoteDismissed +
    wouldPromoteAcknowledged -
    wouldDemoteAcknowledged -
    wouldPromoteDismissed;
  const verdict: TuningBacktest["verdict"] =
    sample.length < 3
      ? "insufficient-data"
      : netBenefit > 0
        ? "beneficial"
        : netBenefit < 0
          ? "risky"
          : "neutral";
  const note =
    sample.length < 3
      ? `Próba historyczna za mała (${sample.length} rozstrzygniętych ustaleń) — tryb shadow nie rozstrzyga, decyzja człowieka na własne ryzyko.`
      : `Backtest shadow na ${sample.length} rozstrzygniętych ustaleniach (${acknowledged} potwierdzonych, ${dismissed} odrzuconych): zmiana priorytetu o ${delta > 0 ? "+" : ""}${delta} pkt przesunęłaby poniżej progu uwagi ${wouldDemoteDismissed} odrzuconych i ${wouldDemoteAcknowledged} potwierdzonych, a powyżej progu ${wouldPromoteAcknowledged} potwierdzonych i ${wouldPromoteDismissed} odrzuconych. Bilans: ${netBenefit > 0 ? "+" : ""}${netBenefit}. Ustaleń krytycznych zmiana nigdy nie obniża.`;
  return {
    sampleDecided: sample.length,
    acknowledged,
    dismissed,
    wouldDemoteDismissed,
    wouldDemoteAcknowledged,
    wouldPromoteAcknowledged,
    wouldPromoteDismissed,
    netBenefit,
    verdict,
    note,
  };
}

export interface TuningProposalDraft {
  readonly parameterKey: string;
  readonly agentId: AgentId;
  readonly findingType: string;
  readonly currentValue: number;
  readonly proposedValue: number;
  readonly rationale: string;
  readonly backtest: TuningBacktest;
}

/**
 * Deterministic proposal rules over decided findings:
 * - a type (or whole agent) mostly dismissed → propose −10 priority;
 * - a type almost always acknowledged → propose +10 priority.
 * Proposals already at the bound, or equal to the active value, are
 * skipped. Minimum sample keeps noise out; the backtest still runs.
 */
export function proposeTuning(input: {
  findings: readonly LearningFindingInput[];
  activeParameters: Readonly<Record<string, number>>;
}): TuningProposalDraft[] {
  const groups = new Map<
    string,
    { agentId: AgentId; findingType: string; ack: number; dis: number }
  >();
  const add = (agentId: AgentId, findingType: string, status: string) => {
    const key = tuningParameterKey(agentId, findingType);
    const group = groups.get(key) ?? { agentId, findingType, ack: 0, dis: 0 };
    if (status === "acknowledged") group.ack += 1;
    else group.dis += 1;
    groups.set(key, group);
  };
  for (const finding of input.findings) {
    if (finding.status === "open") continue;
    add(finding.agentId, finding.type, finding.status);
    add(finding.agentId, "*", finding.status);
  }

  const drafts: TuningProposalDraft[] = [];
  for (const [parameterKey, group] of groups) {
    const decided = group.ack + group.dis;
    const isWildcard = group.findingType === "*";
    if (decided < (isWildcard ? 4 : 3)) continue;
    const confirmedRate = group.ack / decided;
    const currentValue = clampTuningValue(
      input.activeParameters[parameterKey] ?? 0,
    );
    let proposedValue: number | null = null;
    let rationale = "";
    const scope = isWildcard
      ? `ustalenia agenta ${group.agentId.toUpperCase()} ogółem`
      : `ustalenia ${group.agentId.toUpperCase()} typu „${group.findingType}”`;
    if (confirmedRate <= 0.34) {
      proposedValue = clampTuningValue(currentValue - 10);
      rationale = `LEARNING: ${scope} są odrzucane w ${group.dis} z ${decided} rozstrzygnięć (trafność ${Math.round(confirmedRate * 100)}%). Propozycja: obniżyć priorytet o 10 pkt (z ${currentValue} do ${proposedValue}), aby mniej istotne alarmy nie zagłuszały ważniejszych. Ustaleń krytycznych to nie obniży.`;
    } else if (confirmedRate >= 0.8 && !isWildcard) {
      proposedValue = clampTuningValue(currentValue + 10);
      rationale = `LEARNING: ${scope} są potwierdzane w ${group.ack} z ${decided} rozstrzygnięć (trafność ${Math.round(confirmedRate * 100)}%). Propozycja: podnieść priorytet o 10 pkt (z ${currentValue} do ${proposedValue}), aby trafne alarmy były widoczne wcześniej.`;
    }
    if (proposedValue === null || proposedValue === currentValue) continue;
    drafts.push({
      parameterKey,
      agentId: group.agentId,
      findingType: group.findingType,
      currentValue,
      proposedValue,
      rationale,
      backtest: backtestTuning({
        agentId: group.agentId,
        findingType: group.findingType,
        currentValue,
        proposedValue,
        findings: input.findings,
      }),
    });
  }
  // Specific types before wildcards, strongest evidence first.
  return drafts.sort(
    (a, b) =>
      Number(a.findingType === "*") - Number(b.findingType === "*") ||
      b.backtest.sampleDecided - a.backtest.sampleDecided,
  );
}

/* --------------------------- Weekly report --------------------------- */

/**
 * Weekly learning report lines for the briefing: mean effectiveness of
 * verified experiences in the last 7 days vs the previous 7, per agent.
 * Small samples are labelled, never dressed up as conclusions.
 */
export function weeklyLearningLines(input: {
  experiences: readonly ExperienceRecord[];
  now: Date;
}): string[] {
  const nowMs = input.now.getTime();
  const window = (fromDays: number, toDays: number) =>
    input.experiences.filter((e) => {
      if (e.verificationStatus !== "verified" || e.effectiveness === null) {
        return false;
      }
      const at = new Date(e.verifiedAt ?? e.createdAt).getTime();
      const age = nowMs - at;
      return age > toDays * DAY_MS && age <= fromDays * DAY_MS;
    });
  const current = window(7, 0);
  const previous = window(14, 7);
  if (current.length === 0 && previous.length === 0) {
    return [
      "Raport uczenia (7 dni): brak zweryfikowanych doświadczeń z tego tygodnia — kolektyw nie ma jeszcze materiału do wniosków.",
    ];
  }
  const mean = (list: readonly ExperienceRecord[]) =>
    list.length === 0
      ? null
      : list.reduce((sum, e) => sum + (e.effectiveness ?? 0), 0) / list.length;
  const lines: string[] = [];
  const agents = [
    ...new Set([...current, ...previous].map((e) => e.agentId)),
  ].sort();
  for (const agentId of agents) {
    const cur = current.filter((e) => e.agentId === agentId);
    const prev = previous.filter((e) => e.agentId === agentId);
    const curMean = mean(cur);
    const prevMean = mean(prev);
    const small = cur.length < 3 || prev.length < 3;
    if (curMean === null) {
      lines.push(
        `${agentId.toUpperCase()}: brak nowych zweryfikowanych doświadczeń w tym tygodniu (poprzedni: ${prev.length}).`,
      );
    } else if (prevMean === null) {
      lines.push(
        `${agentId.toUpperCase()}: skuteczność ${Math.round(curMean * 100)}% z ${cur.length} doświadczeń; brak tygodnia porównawczego${small ? " (mała próba)" : ""}.`,
      );
    } else {
      const delta = Math.round((curMean - prevMean) * 100);
      lines.push(
        `${agentId.toUpperCase()}: skuteczność ${delta >= 0 ? "poprawiła się" : "pogorszyła się"} o ${Math.abs(delta)} pp (${Math.round(prevMean * 100)}% → ${Math.round(curMean * 100)}%, próby ${prev.length}/${cur.length})${small ? " — mała próba, wniosek ostrożny" : ""}.`,
      );
    }
  }
  return lines;
}
