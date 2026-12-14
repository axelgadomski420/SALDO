/**
 * SALDO COLLECTIVE LEARNING — foundation.
 *
 * Agents exchange VERIFIED experiences, never model opinions. An
 * experience is recorded from a real event with a known outcome: a user
 * decision on a finding or a match, a human correction of an extraction,
 * a forecast later compared with the actual balance, a tax obligation
 * closed with the amount actually paid. Each record carries the problem,
 * assumptions, the action taken, predicted vs actual result, an
 * effectiveness score, reliability and a verification status.
 *
 * Hard boundaries (master prompt): learning may only adjust the
 * PRIORITY of recommendations within explicit limits, always annotated.
 * It never changes tax rules, permissions, thresholds that hide critical
 * findings, or production code. Critical findings are never demoted.
 */
import type { AgentId, FindingDraft, FindingSeverity } from "./agents.ts";

export type ExperienceKind =
  | "finding_outcome"
  | "forecast_outcome"
  | "match_outcome"
  | "extraction_correction"
  | "tax_outcome"
  | "posting_outcome"
  | "strategy_outcome"
  | "operator_outcome"
  | "learning_outcome"
  | "pcafe_outcome"
  | "category_correction"
  | "collection_outcome"
  | "offer_outcome";

export type ExperienceOutcome = "pending" | "confirmed" | "refuted" | "partial";
export type VerificationStatus = "unverified" | "verified";

export interface ExperienceDraft {
  readonly agentId: AgentId;
  readonly kind: ExperienceKind;
  /** Idempotency identity within (organization, kind). */
  readonly subjectKey: string;
  readonly problem: string;
  readonly assumptions: Readonly<Record<string, unknown>>;
  readonly action: string;
  readonly predicted: Readonly<Record<string, unknown>>;
  readonly actual: Readonly<Record<string, unknown>> | null;
  readonly outcome: ExperienceOutcome;
  /** 0..1, null while the outcome is unknown. */
  readonly effectiveness: number | null;
  readonly costMicroUsd: number;
  readonly sourceRefs: readonly { kind: string; id: string; label: string }[];
  /** 0..1 — how trustworthy the outcome evidence is. */
  readonly reliability: number;
  readonly verificationStatus: VerificationStatus;
  readonly version: number;
}

export interface ExperienceRecord extends ExperienceDraft {
  readonly id: string;
  readonly createdAt: string;
  readonly verifiedAt: string | null;
}

export const EXPERIENCE_VERSION = 1;

/**
 * Competence map: which verified experiences an agent may learn from.
 * FUTURE learns from forecast outcomes and CFO/FUTURE finding outcomes;
 * GUARDIAN from extraction corrections and match outcomes; TAX from tax
 * outcomes; CFO from its own findings, forecasts and matches.
 */
const COMPETENCE: Record<
  AgentId,
  readonly { kind: ExperienceKind; sourceAgents?: readonly AgentId[] }[]
> = {
  cfo: [
    { kind: "finding_outcome", sourceAgents: ["cfo", "future"] },
    { kind: "forecast_outcome" },
    { kind: "match_outcome" },
  ],
  future: [
    { kind: "forecast_outcome" },
    { kind: "finding_outcome", sourceAgents: ["cfo", "future"] },
  ],
  guardian: [
    { kind: "extraction_correction" },
    { kind: "match_outcome" },
    { kind: "pcafe_outcome" },
    { kind: "finding_outcome", sourceAgents: ["guardian"] },
  ],
  tax: [
    { kind: "tax_outcome" },
    { kind: "finding_outcome", sourceAgents: ["tax"] },
  ],
  ngo: [
    { kind: "finding_outcome", sourceAgents: ["ngo"] },
    { kind: "extraction_correction" },
    { kind: "match_outcome" },
  ],
  accountant: [
    { kind: "posting_outcome" },
    { kind: "extraction_correction" },
    { kind: "match_outcome" },
    { kind: "finding_outcome", sourceAgents: ["accountant"] },
  ],
  // Collective roles (Etap III): CEO learns from human decisions on
  // decision packages and from all finding outcomes; STRATEGIST from
  // strategy decisions and forecast calibration; RED TEAM from strategy
  // rejections (its critique is only as good as the outcomes it predicted).
  ceo: [
    { kind: "strategy_outcome" },
    { kind: "pcafe_outcome" },
    { kind: "finding_outcome" },
  ],
  strategist: [
    { kind: "strategy_outcome" },
    { kind: "forecast_outcome" },
    { kind: "finding_outcome", sourceAgents: ["cfo", "future"] },
  ],
  "red-team": [
    { kind: "strategy_outcome" },
    { kind: "finding_outcome" },
  ],
  // SCOUT learns which opportunity signals the human confirmed; LEGAL
  // from its own deadline/change warnings and tax outcomes.
  scout: [
    { kind: "finding_outcome", sourceAgents: ["scout", "cfo"] },
    { kind: "strategy_outcome" },
  ],
  legal: [
    { kind: "finding_outcome", sourceAgents: ["legal", "tax"] },
    { kind: "tax_outcome" },
  ],
  // OPERATOR learns which internal tasks succeed/fail; LEARNING reads
  // every verified outcome — it is the collective's meta-analyst.
  operator: [
    { kind: "operator_outcome" },
    { kind: "pcafe_outcome" },
    { kind: "finding_outcome", sourceAgents: ["operator"] },
  ],
  payroll: [
    { kind: "finding_outcome", sourceAgents: ["payroll", "tax"] },
    { kind: "tax_outcome" },
  ],
  learning: [
    { kind: "learning_outcome" },
    { kind: "pcafe_outcome" },
    { kind: "operator_outcome" },
    { kind: "finding_outcome" },
    { kind: "forecast_outcome" },
    { kind: "strategy_outcome" },
    { kind: "category_correction" },
    { kind: "collection_outcome" },
    { kind: "offer_outcome" },
    { kind: "match_outcome" },
    { kind: "extraction_correction" },
  ],
  // BANKING learns from its own findings, match decisions and the
  // categorisation corrections that become explicit rules.
  banking: [
    { kind: "finding_outcome", sourceAgents: ["banking"] },
    { kind: "match_outcome" },
    { kind: "category_correction" },
  ],
  // SALDO BRAIN (Etap C): each new agent learns from verified outcomes
  // of its own findings; DOCUMENT also from extraction corrections,
  // PAYMENT from PCAFE package outcomes, GRANT from NGO findings.
  memory: [{ kind: "finding_outcome", sourceAgents: ["memory"] }, { kind: "learning_outcome" }],
  government: [{ kind: "finding_outcome", sourceAgents: ["government", "legal"] }],
  document: [
    { kind: "finding_outcome", sourceAgents: ["document"] },
    { kind: "extraction_correction" },
  ],
  payment: [
    { kind: "finding_outcome", sourceAgents: ["payment"] },
    { kind: "pcafe_outcome" },
    { kind: "match_outcome" },
  ],
  supplier: [{ kind: "finding_outcome", sourceAgents: ["supplier", "scout"] }],
  grant: [
    { kind: "finding_outcome", sourceAgents: ["grant", "ngo"] },
    { kind: "strategy_outcome" },
  ],
};

/**
 * Verified experiences relevant to an agent's competence, most reliable
 * and most recent first. Unverified records (e.g. a forecast prediction
 * awaiting its horizon) never influence other agents.
 */
export function relevantExperiences(
  agentId: AgentId,
  experiences: readonly ExperienceRecord[],
  context: { limit?: number } = {},
): ExperienceRecord[] {
  const rules = COMPETENCE[agentId];
  const relevant = experiences.filter((exp) => {
    if (exp.verificationStatus !== "verified") return false;
    return rules.some(
      (rule) =>
        rule.kind === exp.kind &&
        (rule.sourceAgents === undefined ||
          rule.sourceAgents.includes(exp.agentId)),
    );
  });
  relevant.sort(
    (a, b) =>
      b.reliability - a.reliability ||
      b.createdAt.localeCompare(a.createdAt),
  );
  return relevant.slice(0, context.limit ?? 50);
}

/* ------------------------- Experience builders ------------------------ */

export function findingOutcomeExperience(input: {
  findingId: string;
  agentId: AgentId;
  type: string;
  severity: FindingSeverity;
  title: string;
  dedupeKey: string;
  decision: "acknowledged" | "dismissed";
}): ExperienceDraft {
  const confirmed = input.decision === "acknowledged";
  return {
    agentId: input.agentId,
    kind: "finding_outcome",
    subjectKey: `finding:${input.findingId}`,
    problem: input.title,
    assumptions: {
      findingType: input.type,
      severity: input.severity,
      dedupeKey: input.dedupeKey,
    },
    action: "Zgłoszono ustalenie użytkownikowi z dowodami i rekomendacją.",
    predicted: { useful: true },
    actual: { decision: input.decision },
    outcome: confirmed ? "confirmed" : "refuted",
    effectiveness: confirmed ? 1 : 0,
    costMicroUsd: 0,
    sourceRefs: [{ kind: "finding", id: input.findingId, label: input.title }],
    reliability: 0.9,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

export function matchOutcomeExperience(input: {
  matchId: string;
  score: number;
  reasons: readonly string[];
  decision: "confirmed" | "rejected";
  transactionId: string;
}): ExperienceDraft {
  const confirmed = input.decision === "confirmed";
  return {
    agentId: "guardian",
    kind: "match_outcome",
    subjectKey: `match:${input.matchId}`,
    problem: "Propozycja dopasowania transakcji bankowej do faktury/dokumentu.",
    assumptions: { score: input.score, reasons: [...input.reasons] },
    action: "Zaproponowano dopasowanie do potwierdzenia przez użytkownika.",
    predicted: { score: input.score, correct: true },
    actual: { decision: input.decision },
    outcome: confirmed ? "confirmed" : "refuted",
    effectiveness: confirmed ? 1 : 0,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "transaction", id: input.transactionId, label: "Transakcja bankowa" },
      { kind: "match", id: input.matchId, label: `Dopasowanie (score ${input.score})` },
    ],
    reliability: 0.95,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

export function extractionCorrectionExperience(input: {
  documentId: string;
  evidenceId: string;
  field: string;
  method: string | null;
  before: unknown;
  after: unknown;
}): ExperienceDraft {
  return {
    agentId: "guardian",
    kind: "extraction_correction",
    // One experience per corrected field per document: re-correcting the
    // same field updates the record instead of duplicating it.
    subjectKey: `extraction:${input.documentId}:${input.field}`,
    problem: `Ekstrakcja pola „${input.field}” wymagała korekty człowieka.`,
    assumptions: { field: input.field, method: input.method ?? "unknown" },
    // Values of the corrected field only — never document content.
    action: "Użytkownik poprawił pole w kolejce weryfikacji.",
    predicted: { value: input.before ?? null },
    actual: { value: input.after ?? null },
    outcome: "refuted",
    effectiveness: 0,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "document", id: input.documentId, label: input.evidenceId },
    ],
    reliability: 0.95,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

export function taxOutcomeExperience(input: {
  obligationId: string;
  kind: string;
  period: string;
  title: string;
  estimatedAmountMinor: number | null;
  actualAmountMinor: number | null;
}): ExperienceDraft {
  const { estimatedAmountMinor: estimated, actualAmountMinor: actual } = input;
  let outcome: ExperienceOutcome = "partial";
  let effectiveness: number | null = null;
  if (estimated !== null && actual !== null) {
    const error = Math.abs(actual - estimated);
    const tolerance = Math.max(100, Math.round(Math.abs(estimated) * 0.02));
    outcome = error <= tolerance ? "confirmed" : error <= Math.abs(estimated) * 0.25 + 100 ? "partial" : "refuted";
    effectiveness =
      estimated === 0 && actual === 0
        ? 1
        : Math.max(0, 1 - error / Math.max(1, Math.abs(actual), Math.abs(estimated)));
  }
  return {
    agentId: "tax",
    kind: "tax_outcome",
    subjectKey: `tax-obligation:${input.obligationId}`,
    problem: `Obowiązek podatkowy: ${input.title} (${input.period}).`,
    assumptions: { obligationKind: input.kind, period: input.period },
    action: "Tax Engine oszacował kwotę i termin; użytkownik oznaczył obowiązek jako wykonany.",
    predicted: { estimatedAmountMinor: estimated },
    actual: { actualAmountMinor: actual },
    outcome,
    effectiveness,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "tax-obligation", id: input.obligationId, label: input.title },
    ],
    // Without the amount actually paid the outcome is only partially known.
    reliability: actual !== null ? 0.9 : 0.5,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

export function postingOutcomeExperience(input: {
  proposalId: string;
  sourceType: string;
  description: string;
  decision: "posted" | "rejected";
  rejectionReason?: string | null;
  costAccountCode?: string | null;
  costAccountChanged?: boolean;
}): ExperienceDraft {
  const posted = input.decision === "posted";
  return {
    agentId: "accountant",
    kind: "posting_outcome",
    subjectKey: `posting-proposal:${input.proposalId}`,
    problem: `Propozycja dekretacji (${input.sourceType}): ${input.description}`,
    assumptions: {
      sourceType: input.sourceType,
      costAccountCode: input.costAccountCode ?? null,
      costAccountChanged: input.costAccountChanged ?? false,
    },
    action: "Zaproponowano dekretację regułową do zatwierdzenia przez człowieka.",
    predicted: { correct: true },
    actual: {
      decision: input.decision,
      rejectionReason: input.rejectionReason ?? null,
    },
    outcome: posted ? "confirmed" : "refuted",
    effectiveness: posted ? (input.costAccountChanged ? 0.7 : 1) : 0,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "posting-proposal", id: input.proposalId, label: input.description },
    ],
    reliability: 0.95,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

/**
 * Human decision on a CEO decision package. Accepted = the collective's
 * recommendation was useful; rejected = refuted (RED TEAM reads these
 * before the next similar scenario); deferred = partial, decision pending.
 */
export function strategyOutcomeExperience(input: {
  packageId: string;
  topic: string;
  problem: string;
  recommendedOptionId: string;
  scenarioKind: string | null;
  decision: "accepted" | "rejected" | "deferred";
  reason?: string | null;
}): ExperienceDraft {
  const outcome: ExperienceOutcome =
    input.decision === "accepted"
      ? "confirmed"
      : input.decision === "rejected"
        ? "refuted"
        : "partial";
  return {
    agentId: "ceo",
    kind: "strategy_outcome",
    subjectKey: `decision-package:${input.packageId}`,
    problem: input.problem,
    assumptions: {
      topic: input.topic,
      recommendedOptionId: input.recommendedOptionId,
      scenarioKind: input.scenarioKind,
    },
    action:
      "Kolektyw (STRATEGIST, RED TEAM, GUARDIAN, CEO) przygotował pakiet decyzyjny; człowiek podjął decyzję.",
    predicted: { recommendedOptionId: input.recommendedOptionId, useful: true },
    actual: { decision: input.decision, reason: input.reason ?? null },
    outcome,
    effectiveness:
      input.decision === "accepted" ? 1 : input.decision === "rejected" ? 0 : 0.5,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "decision-package", id: input.packageId, label: input.problem },
    ],
    reliability: 0.95,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}


export function operatorOutcomeExperience(input: {
  taskId: string;
  taskKind: string;
  status: "done" | "failed" | "blocked";
  attempts: number;
  error: string | null;
}): ExperienceDraft {
  const done = input.status === "done";
  return {
    agentId: "operator",
    kind: "operator_outcome",
    subjectKey: `operator-task:${input.taskId}`,
    problem: `Bezpieczne zadanie wewnętrzne OPERATORA: ${input.taskKind}.`,
    assumptions: { taskKind: input.taskKind, attempts: input.attempts },
    action: "Wykonano zadanie z kolejki OPERATORA w protokole PCAFE-lite (plan, kontrola, działanie, weryfikacja, dowód).",
    predicted: { completes: true },
    actual: { status: input.status, error: input.error },
    outcome: done ? "confirmed" : input.status === "blocked" ? "partial" : "refuted",
    effectiveness: done ? 1 : input.status === "blocked" ? 0.5 : 0,
    costMicroUsd: 0,
    sourceRefs: [{ kind: "operator-task", id: input.taskId, label: input.taskKind }],
    reliability: 1,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

export function learningOutcomeExperience(input: {
  proposalId: string;
  parameterKey: string;
  currentValue: number;
  proposedValue: number;
  decision: "approved" | "rejected" | "rolled-back";
  backtestVerdict: string;
}): ExperienceDraft {
  const approved = input.decision === "approved";
  return {
    agentId: "learning",
    kind: "learning_outcome",
    subjectKey: `tuning-proposal:${input.proposalId}`,
    problem: `Propozycja strojenia priorytetu ${input.parameterKey}: ${input.currentValue} → ${input.proposedValue} pkt (backtest shadow: ${input.backtestVerdict}).`,
    assumptions: {
      parameterKey: input.parameterKey,
      currentValue: input.currentValue,
      proposedValue: input.proposedValue,
      backtestVerdict: input.backtestVerdict,
    },
    action: "LEARNING zaproponował zmianę parametru priorytetu z uzasadnieniem danymi i backtestem; człowiek zdecydował.",
    predicted: { improvesPriorities: true },
    actual: { decision: input.decision },
    outcome: approved ? "confirmed" : "refuted",
    effectiveness: approved ? 1 : 0,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "learning-proposal", id: input.proposalId, label: input.parameterKey },
    ],
    reliability: 0.95,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

/**
 * Etap IV: a PCAFE operation outcome verified in the source system
 * (journal entry exists, KSeF status known, reminder delivered,
 * payment package prepared). The collective learns which mandated
 * actions succeed; a refuted outcome suspends the mandate by policy.
 */
export function pcafeOutcomeExperience(input: {
  operationId: string;
  action: string;
  status: "evaluated" | "failed" | "needs_reconciliation" | "rejected";
  approvalMode: "auto" | "human" | "none";
  amountMinor: number;
  mandateName: string | null;
  error: string | null;
}): ExperienceDraft {
  const evaluated = input.status === "evaluated";
  return {
    agentId: "operator",
    kind: "pcafe_outcome",
    subjectKey: `pcafe-operation:${input.operationId}`,
    problem: `Operacja PCAFE „${input.action}” na ${input.amountMinor} gr${input.mandateName ? ` w mandacie „${input.mandateName}”` : " bez mandatu (akceptacja człowieka)"}.`,
    assumptions: {
      action: input.action,
      approvalMode: input.approvalMode,
      amountMinor: input.amountMinor,
      mandateName: input.mandateName,
    },
    action:
      "Plan → kontrola GUARDIAN z pakietem dowodów i symulacją → akceptacja → wykonanie z jednorazowym tokenem → weryfikacja rezultatu w źródle.",
    predicted: { executesAndVerifies: true },
    actual: { status: input.status, error: input.error },
    outcome: evaluated
      ? "confirmed"
      : input.status === "needs_reconciliation"
        ? "partial"
        : "refuted",
    effectiveness: evaluated ? 1 : input.status === "needs_reconciliation" ? 0.5 : 0,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "pcafe-operation", id: input.operationId, label: input.action },
    ],
    reliability: 1,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

export function categoryCorrectionExperience(input: {
  transactionId: string;
  counterpartyName: string | null;
  fromCategory: string;
  toCategory: string;
}): ExperienceDraft {
  return {
    agentId: "banking",
    kind: "category_correction",
    subjectKey: `category:${input.transactionId}`,
    problem: `Kategoryzacja transakcji${input.counterpartyName ? ` kontrahenta „${input.counterpartyName}”` : ""} wymagała korekty człowieka.`,
    assumptions: {
      fromCategory: input.fromCategory,
      toCategory: input.toCategory,
    },
    action: "Użytkownik zmienił kategorię transakcji; korekta zasila jawną regułę kategoryzacji.",
    predicted: { category: input.fromCategory },
    actual: { category: input.toCategory },
    outcome: "refuted",
    effectiveness: 0,
    costMicroUsd: 0,
    sourceRefs: [
      { kind: "transaction", id: input.transactionId, label: "Transakcja bankowa" },
    ],
    reliability: 0.95,
    verificationStatus: "verified",
    version: EXPERIENCE_VERSION,
  };
}

export function forecastPredictionExperience(input: {
  /** Local date the prediction was made, YYYY-MM-DD. */
  asOf: string;
  horizonDays: number;
  startingMinor: number;
  predictedMinMinor: number;
  predictedMinDate: string;
  predictedEndingMinor: number;
  scenario: string;
}): ExperienceDraft {
  return {
    agentId: "future",
    kind: "forecast_outcome",
    subjectKey: `forecast:${input.asOf}:${input.horizonDays}:${input.scenario}`,
    problem: `Prognoza płynności na ${input.horizonDays} dni (scenariusz ${input.scenario}).`,
    assumptions: {
      asOf: input.asOf,
      horizonDays: input.horizonDays,
      horizonDate: addDaysIso(input.asOf, input.horizonDays),
      scenario: input.scenario,
    },
    action: "Zapisano przewidywane minimum salda do późniejszej oceny kalibracji.",
    predicted: {
      startingMinor: input.startingMinor,
      minBalanceMinor: input.predictedMinMinor,
      minBalanceDate: input.predictedMinDate,
      endingMinor: input.predictedEndingMinor,
    },
    actual: null,
    outcome: "pending",
    effectiveness: null,
    costMicroUsd: 0,
    sourceRefs: [{ kind: "forecast", id: input.scenario, label: `Prognoza ${input.asOf}` }],
    reliability: 0.7,
    verificationStatus: "unverified",
    version: EXPERIENCE_VERSION,
  };
}

export function addDaysIso(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * Score a matured forecast prediction against the actual minimum balance
 * observed over its horizon. Confirmed when the error is within 10% of
 * the starting balance (min 100 zł); partial within 30%.
 */
export function evaluateForecastPrediction(input: {
  startingMinor: number;
  predictedMinMinor: number;
  actualMinMinor: number;
}): { outcome: ExperienceOutcome; effectiveness: number; errorMinor: number } {
  const errorMinor = input.actualMinMinor - input.predictedMinMinor;
  const scale = Math.max(100_00, Math.abs(input.startingMinor));
  const absError = Math.abs(errorMinor);
  const outcome: ExperienceOutcome =
    absError <= scale * 0.1 ? "confirmed" : absError <= scale * 0.3 ? "partial" : "refuted";
  const effectiveness = Math.round(Math.max(0, 1 - absError / scale) * 10000) / 10000;
  return { outcome, effectiveness, errorMinor };
}

/* --------------------- Priority influence (bounded) -------------------- */

export const SEVERITY_BASE_PRIORITY: Record<FindingSeverity, number> = {
  critical: 100,
  warning: 60,
  info: 30,
};

/** Learning may move priority by at most this many points. */
export const MAX_PRIORITY_ADJUSTMENT = 15;

export interface PrioritizedFinding extends FindingDraft {
  readonly priority: number;
  readonly priorityNote: string | null;
  readonly experienceRefs: readonly string[];
}

/**
 * Adjust finding priority from verified finding-outcome experiences of
 * the same agent and type. Frequently dismissed types sink, frequently
 * acknowledged types rise — by at most ±15 points, always with a visible
 * note and references to the experiences used. Critical findings are
 * never demoted and never hidden.
 */
export function applyExperiencePriorities(
  drafts: readonly FindingDraft[],
  experiences: readonly ExperienceRecord[],
  tuningParameters: Readonly<Record<string, number>> = {},
): PrioritizedFinding[] {
  return drafts.map((draft) => {
    const base = SEVERITY_BASE_PRIORITY[draft.severity];
    const relevant = experiences.filter(
      (exp) =>
        exp.kind === "finding_outcome" &&
        exp.verificationStatus === "verified" &&
        exp.agentId === draft.agentId &&
        exp.assumptions.findingType === draft.type,
    );
    // Human-approved LEARNING tuning (bounded, versioned, reversible)
    // applies on top of the experience adjustment, still annotated and
    // still never demoting critical findings.
    const tuning =
      tuningParameters[`finding_priority:${draft.agentId}:${draft.type}`] ??
      tuningParameters[`finding_priority:${draft.agentId}:*`] ??
      0;
    const tuningClamped = Math.max(
      -MAX_PRIORITY_ADJUSTMENT,
      Math.min(MAX_PRIORITY_ADJUSTMENT, Math.round(tuning)),
    );
    const tuningNote =
      tuningClamped === 0
        ? null
        : `Parametr LEARNING zatwierdzony przez człowieka: ${tuningClamped > 0 ? "+" : ""}${tuningClamped} pkt.`;
    if (relevant.length === 0) {
      const applied =
        draft.severity === "critical" && tuningClamped < 0 ? 0 : tuningClamped;
      return {
        ...draft,
        priority: base + applied,
        priorityNote: applied === 0 ? null : tuningNote,
        experienceRefs: [],
      };
    }
    const confirmed = relevant.filter((e) => e.outcome === "confirmed").length;
    const refuted = relevant.filter((e) => e.outcome === "refuted").length;
    const decided = confirmed + refuted;
    if (decided === 0) {
      const applied =
        draft.severity === "critical" && tuningClamped < 0 ? 0 : tuningClamped;
      return {
        ...draft,
        priority: base + applied,
        priorityNote: applied === 0 ? null : tuningNote,
        experienceRefs: [],
      };
    }
    const confirmedRate = confirmed / decided;
    // -15 when always dismissed, +15 when always acknowledged.
    let adjustment = Math.round((confirmedRate - 0.5) * 2 * MAX_PRIORITY_ADJUSTMENT);
    adjustment = Math.max(
      -MAX_PRIORITY_ADJUSTMENT,
      Math.min(MAX_PRIORITY_ADJUSTMENT, adjustment + tuningClamped),
    );
    if (draft.severity === "critical" && adjustment < 0) adjustment = 0;
    const noteParts: string[] = [];
    if (adjustment !== 0) {
      noteParts.push(
        `Priorytet ${adjustment > 0 ? "podniesiony" : "obniżony"} o ${Math.abs(adjustment)} pkt na podstawie ${decided} zweryfikowanych doświadczeń tego typu (${confirmed} potwierdzonych, ${refuted} odrzuconych).`,
      );
    }
    if (tuningNote && adjustment !== 0) noteParts.push(tuningNote);
    const note = noteParts.length > 0 ? noteParts.join(" ") : null;
    return {
      ...draft,
      priority: base + adjustment,
      priorityNote: note,
      experienceRefs: relevant.map((e) => e.id),
    };
  });
}

/* -------------------------------- Metrics ------------------------------ */

export interface FindingOutcomeSummary {
  readonly agentId: AgentId;
  readonly status: "open" | "acknowledged" | "dismissed";
  readonly experienceRefs: readonly string[];
}

export interface AgentMetrics {
  readonly agentId: AgentId;
  readonly findingsTotal: number;
  readonly acknowledged: number;
  readonly dismissed: number;
  /** Dismissed / decided; null when nothing was decided yet. */
  readonly falseInterventionRate: number | null;
  readonly confirmedRate: number | null;
  /** Share of refuted experiences repeating an earlier error pattern. */
  readonly errorRecurrenceRate: number | null;
  readonly experiencesTotal: number;
  readonly experiencesVerified: number;
}

export interface CollectiveMetrics {
  readonly perAgent: readonly AgentMetrics[];
  readonly forecastCalibration: {
    readonly evaluated: number;
    readonly meanAbsoluteErrorMinor: number | null;
    readonly meanSignedErrorMinor: number | null;
  };
  readonly collectiveLearningGain: {
    /** Acknowledged rate of findings that referenced experiences. */
    readonly withExperiencesRate: number | null;
    readonly withoutExperiencesRate: number | null;
    readonly gain: number | null;
    readonly withExperiencesCount: number;
    readonly withoutExperiencesCount: number;
    /** True when either sample is too small to conclude anything. */
    readonly smallSample: boolean;
  };
}

function errorPattern(exp: ExperienceRecord): string {
  const field = exp.assumptions.field;
  const findingType = exp.assumptions.findingType;
  return `${exp.kind}:${typeof field === "string" ? field : typeof findingType === "string" ? findingType : exp.subjectKey}`;
}

export function computeCollectiveMetrics(input: {
  agentIds: readonly AgentId[];
  findings: readonly FindingOutcomeSummary[];
  experiences: readonly ExperienceRecord[];
}): CollectiveMetrics {
  const perAgent = input.agentIds.map((agentId) => {
    const findings = input.findings.filter((f) => f.agentId === agentId);
    const acknowledged = findings.filter((f) => f.status === "acknowledged").length;
    const dismissed = findings.filter((f) => f.status === "dismissed").length;
    const decided = acknowledged + dismissed;
    const own = input.experiences.filter((e) => e.agentId === agentId);
    const refuted = own
      .filter((e) => e.outcome === "refuted" && e.verificationStatus === "verified")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let recurrent = 0;
    const seenPatterns = new Set<string>();
    for (const exp of refuted) {
      const pattern = errorPattern(exp);
      if (seenPatterns.has(pattern)) recurrent += 1;
      seenPatterns.add(pattern);
    }
    return {
      agentId,
      findingsTotal: findings.length,
      acknowledged,
      dismissed,
      falseInterventionRate: decided === 0 ? null : dismissed / decided,
      confirmedRate: decided === 0 ? null : acknowledged / decided,
      errorRecurrenceRate: refuted.length === 0 ? null : recurrent / refuted.length,
      experiencesTotal: own.length,
      experiencesVerified: own.filter((e) => e.verificationStatus === "verified").length,
    } satisfies AgentMetrics;
  });

  const evaluatedForecasts = input.experiences.filter(
    (e) =>
      e.kind === "forecast_outcome" &&
      e.verificationStatus === "verified" &&
      typeof e.actual?.errorMinor === "number",
  );
  const errors = evaluatedForecasts.map((e) => e.actual?.errorMinor as number);
  const forecastCalibration = {
    evaluated: errors.length,
    meanAbsoluteErrorMinor:
      errors.length === 0
        ? null
        : Math.round(errors.reduce((sum, e) => sum + Math.abs(e), 0) / errors.length),
    meanSignedErrorMinor:
      errors.length === 0
        ? null
        : Math.round(errors.reduce((sum, e) => sum + e, 0) / errors.length),
  };

  const decidedFindings = input.findings.filter((f) => f.status !== "open");
  const withExp = decidedFindings.filter((f) => f.experienceRefs.length > 0);
  const withoutExp = decidedFindings.filter((f) => f.experienceRefs.length === 0);
  const rate = (list: readonly FindingOutcomeSummary[]) =>
    list.length === 0
      ? null
      : list.filter((f) => f.status === "acknowledged").length / list.length;
  const withRate = rate(withExp);
  const withoutRate = rate(withoutExp);
  const collectiveLearningGain = {
    withExperiencesRate: withRate,
    withoutExperiencesRate: withoutRate,
    gain: withRate === null || withoutRate === null ? null : withRate - withoutRate,
    withExperiencesCount: withExp.length,
    withoutExperiencesCount: withoutExp.length,
    smallSample: withExp.length < 5 || withoutExp.length < 5,
  };

  return { perAgent, forecastCalibration, collectiveLearningGain };
}
