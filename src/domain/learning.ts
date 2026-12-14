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

/* ------------- Feedback loops and rule proposals (Stage III+) ------------- */

/**
 * The six feedback loops SALDO learns from. Every loop is measured from
 * real outcomes already stored in the system (human decisions, payments,
 * conversions) — never from model opinions. Learning may propose
 * explicit, bounded, reversible rules; a human approves; tax rules,
 * permissions and code are never touched.
 */
export type LearningLoop =
  | "categorization"
  | "matching"
  | "extraction"
  | "forecast"
  | "collections"
  | "offers";

export const LEARNING_LOOPS: readonly LearningLoop[] = [
  "categorization",
  "matching",
  "extraction",
  "forecast",
  "collections",
  "offers",
];

export const LEARNING_LOOP_LABELS: Record<LearningLoop, string> = {
  categorization: "Kategoryzacja transakcji",
  matching: "Dopasowania transakcja–faktura",
  extraction: "Ekstrakcja dokumentów",
  forecast: "Prognozy płynności",
  collections: "Windykacja (skuteczność przypomnień)",
  offers: "Oferty (konwersja)",
};

export interface LoopStats {
  readonly loop: LearningLoop;
  /** Decided/measured outcomes in the window. */
  readonly sample: number;
  /** Successes (confirmed / paid / accepted / within tolerance). */
  readonly successes: number;
  readonly rate: number | null;
  /** Previous equal-length window rate, for drift. */
  readonly priorRate: number | null;
  readonly priorSample: number;
  readonly deltaPp: number | null;
  readonly drift: boolean;
  readonly smallSample: boolean;
  readonly note: string;
}

export function loopStats(input: {
  loop: LearningLoop;
  current: { sample: number; successes: number };
  prior: { sample: number; successes: number };
  note: string;
}): LoopStats {
  const rate = (s: { sample: number; successes: number }) =>
    s.sample === 0 ? null : s.successes / s.sample;
  const currentRate = rate(input.current);
  const priorRate = rate(input.prior);
  const deltaPp =
    currentRate === null || priorRate === null
      ? null
      : Math.round((currentRate - priorRate) * 1000) / 10;
  const smallSample = input.current.sample < 5 || input.prior.sample < 5;
  return {
    loop: input.loop,
    sample: input.current.sample,
    successes: input.current.successes,
    rate: currentRate,
    priorRate,
    priorSample: input.prior.sample,
    deltaPp,
    drift: !smallSample && deltaPp !== null && deltaPp <= -20,
    smallSample,
    note: input.note,
  };
}

/** Minimum repeated evidence before LEARNING may propose a rule. */
export const RULE_PROPOSAL_EVIDENCE_THRESHOLD = 3;

export interface CategoryCorrectionEvidence {
  readonly counterpartyName: string | null;
  readonly title: string;
  readonly fromCategory: string;
  readonly toCategory: string;
  readonly createdAt: string;
}

export interface CategoryRuleProposalDraft {
  readonly dedupeKey: string;
  readonly matchKind: "counterparty_name" | "title_contains";
  readonly matchValue: string;
  readonly displayValue: string;
  readonly category: string;
  readonly evidenceCount: number;
  readonly rationale: string;
  readonly shadow: ShadowComparison;
}

export interface ShadowComparison {
  /** Historical transactions the rule would have matched. */
  readonly wouldMatch: number;
  /** Of those, already in the proposed category (agreement). */
  readonly wouldAgree: number;
  /** Of those, in a different category (the rule would change them). */
  readonly wouldChange: number;
  readonly verdict: "beneficial" | "neutral" | "risky" | "insufficient-data";
  readonly note: string;
}

/**
 * Shadow comparison for a candidate categorisation rule over historical
 * transactions: how many it would match, agree with, or change. A rule
 * that would mostly override categories humans already settled is
 * risky; one that mostly agrees with past corrections is beneficial.
 */
export function shadowCompareCategoryRule(input: {
  matchValue: string;
  matchKind: "counterparty_name" | "title_contains";
  category: string;
  history: readonly {
    counterpartyName: string | null;
    title: string;
    category: string;
    categorySource: string;
  }[];
}): ShadowComparison {
  const fold = (text: string) =>
    text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ł/g, "l")
      .replace(/\s+/g, " ")
      .trim();
  let wouldMatch = 0;
  let wouldAgree = 0;
  let wouldChange = 0;
  let wouldOverrideUser = 0;
  for (const tx of input.history) {
    const matches =
      input.matchKind === "counterparty_name"
        ? tx.counterpartyName !== null &&
          fold(tx.counterpartyName) === input.matchValue
        : fold(tx.title).includes(input.matchValue);
    if (!matches) continue;
    wouldMatch += 1;
    if (tx.category === input.category) wouldAgree += 1;
    else {
      wouldChange += 1;
      if (tx.categorySource === "user") wouldOverrideUser += 1;
    }
  }
  const verdict: ShadowComparison["verdict"] =
    wouldMatch < 3
      ? "insufficient-data"
      : wouldOverrideUser > 0
        ? "risky"
        : wouldAgree >= wouldChange
          ? "beneficial"
          : "neutral";
  const note =
    wouldMatch < 3
      ? `Tryb shadow: reguła pasowałaby tylko do ${wouldMatch} historycznych transakcji — za mało, by ocenić skutek.`
      : `Tryb shadow na historii: reguła pasowałaby do ${wouldMatch} transakcji, z czego ${wouldAgree} już ma kategorię docelową, a ${wouldChange} zmieniłaby${wouldOverrideUser > 0 ? ` (w tym ${wouldOverrideUser} ustawionych ręcznie przez człowieka — ryzyko)` : ""}.`;
  return { wouldMatch, wouldAgree, wouldChange, verdict, note };
}

/**
 * Propose categorisation rules from repeated human corrections: the
 * same counterparty corrected to the same category at least
 * RULE_PROPOSAL_EVIDENCE_THRESHOLD times, with no contradictory
 * correction to a different category. Below the threshold, or with
 * contradictions, no proposal is made — noise never becomes a rule.
 */
export function proposeCategoryRules(input: {
  corrections: readonly CategoryCorrectionEvidence[];
  history: readonly {
    counterpartyName: string | null;
    title: string;
    category: string;
    categorySource: string;
  }[];
  existingRuleKeys: ReadonlySet<string>;
}): CategoryRuleProposalDraft[] {
  const fold = (text: string) =>
    text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ł/g, "l")
      .replace(/\s+/g, " ")
      .trim();
  const groups = new Map<
    string,
    { display: string; byCategory: Map<string, number>; total: number }
  >();
  for (const correction of input.corrections) {
    if (!correction.counterpartyName) continue;
    const key = fold(correction.counterpartyName);
    if (!key) continue;
    const group = groups.get(key) ?? {
      display: correction.counterpartyName,
      byCategory: new Map<string, number>(),
      total: 0,
    };
    group.byCategory.set(
      correction.toCategory,
      (group.byCategory.get(correction.toCategory) ?? 0) + 1,
    );
    group.total += 1;
    groups.set(key, group);
  }
  const drafts: CategoryRuleProposalDraft[] = [];
  for (const [matchValue, group] of groups) {
    const [category, count] = [...group.byCategory.entries()].sort(
      (a, b) => b[1] - a[1],
    )[0];
    if (count < RULE_PROPOSAL_EVIDENCE_THRESHOLD) continue;
    // Contradictory corrections to another category block the proposal.
    if (group.total - count > 0) continue;
    const dedupeKey = `categorization:counterparty_name:${matchValue}:${category}`;
    if (input.existingRuleKeys.has(dedupeKey)) continue;
    drafts.push({
      dedupeKey,
      matchKind: "counterparty_name",
      matchValue,
      displayValue: group.display,
      category,
      evidenceCount: count,
      rationale: `LEARNING: transakcje kontrahenta „${group.display}” zostały ręcznie przekategoryzowane do „${category}” ${count} razy (próg dowodów: ${RULE_PROPOSAL_EVIDENCE_THRESHOLD}), bez sprzecznych korekt. Propozycja jawnej reguły kategoryzacji — aktywacja dopiero po akceptacji człowieka, reguła usuwalna, kategorie ustawowe (ZUS/urząd skarbowy) nadal mają pierwszeństwo.`,
      shadow: shadowCompareCategoryRule({
        matchValue,
        matchKind: "counterparty_name",
        category,
        history: input.history,
      }),
    });
  }
  return drafts.sort((a, b) => b.evidenceCount - a.evidenceCount);
}

/**
 * Weekly learning report extension: loop effectiveness + drift alerts.
 * Small samples are labelled, never dressed up as conclusions.
 */
export function weeklyLoopLines(loops: readonly LoopStats[]): string[] {
  const lines: string[] = [];
  for (const loop of loops) {
    const label = LEARNING_LOOP_LABELS[loop.loop];
    if (loop.sample === 0) {
      lines.push(`Pętla „${label}”: brak zmierzonych wyników z ostatnich 30 dni.`);
      continue;
    }
    const pct = loop.rate === null ? "—" : `${Math.round(loop.rate * 100)}%`;
    const delta =
      loop.deltaPp === null
        ? "brak tygodnia porównawczego"
        : `zmiana ${loop.deltaPp >= 0 ? "+" : ""}${loop.deltaPp} pp wobec poprzedniego okna`;
    lines.push(
      `Pętla „${label}”: skuteczność ${pct} (${loop.successes}/${loop.sample}), ${delta}${loop.smallSample ? " — mała próba, wniosek ostrożny" : ""}.${loop.drift ? " ALERT DRYFU: skuteczność spadła o co najmniej 20 pp." : ""}`,
    );
  }
  return lines;
}
