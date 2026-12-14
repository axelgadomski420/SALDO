/**
 * SALDO AI Router — deterministic routing core.
 *
 * Hard rule: the router never performs financial calculations. Accounting
 * and tax work is done by deterministic engines; a model answer is always
 * an unverified proposal that must pass deterministic verification (and,
 * for high-risk decisions, Guardian) before anything is booked or paid.
 *
 * Money here is integer micro-USD (1 USD = 1_000_000). Model prices are
 * integer micro-USD per 1M tokens. No floats touch a cost.
 */

export type AiProviderId =
  | "openrouter"
  | "gemini"
  | "groq"
  | "mistral"
  | "cerebras"
  | "cloudflare";

export type TaskClass =
  | "classification"
  | "extraction"
  | "reasoning"
  | "document-vision"
  | "legal-research"
  | "high-risk-verification";

export type Sensitivity = "public" | "internal" | "confidential-financial";

export const TASK_CLASSES: readonly TaskClass[] = [
  "classification",
  "extraction",
  "reasoning",
  "document-vision",
  "legal-research",
  "high-risk-verification",
];

export const SENSITIVITIES: readonly Sensitivity[] = [
  "public",
  "internal",
  "confidential-financial",
];

const SENSITIVITY_RANK: Record<Sensitivity, number> = {
  public: 0,
  internal: 1,
  "confidential-financial": 2,
};

/**
 * Sensitivity floor: a caller may raise the classification of content
 * whose provenance SALDO cannot verify, never lower it below the floor
 * the server assigns to that content class (audit F-01: free-form user
 * text and agent findings carry amounts/counterparties, so they are
 * confidential-financial regardless of a client-declared label).
 */
export function effectiveSensitivity(
  declared: Sensitivity,
  floor: Sensitivity,
): Sensitivity {
  return SENSITIVITY_RANK[declared] >= SENSITIVITY_RANK[floor]
    ? declared
    : floor;
}

export interface TaskRequirements {
  readonly minContextTokens: number;
  readonly inputModalities: readonly string[];
  /** Free endpoints are never acceptable for this class. */
  readonly paidOnly: boolean;
  /** Provider must have an approved data-processing policy. */
  readonly approvedPolicyOnly: boolean;
  readonly defaultMaxCompletionTokens: number;
  readonly cacheable: boolean;
}

export const TASK_REQUIREMENTS: Record<TaskClass, TaskRequirements> = {
  classification: {
    minContextTokens: 8_192,
    inputModalities: ["text"],
    paidOnly: false,
    approvedPolicyOnly: false,
    defaultMaxCompletionTokens: 256,
    cacheable: true,
  },
  extraction: {
    minContextTokens: 32_768,
    inputModalities: ["text"],
    paidOnly: false,
    approvedPolicyOnly: false,
    defaultMaxCompletionTokens: 2_048,
    cacheable: false,
  },
  reasoning: {
    minContextTokens: 65_536,
    inputModalities: ["text"],
    paidOnly: false,
    approvedPolicyOnly: false,
    defaultMaxCompletionTokens: 4_096,
    cacheable: false,
  },
  "document-vision": {
    minContextTokens: 32_768,
    inputModalities: ["text", "image"],
    paidOnly: false,
    approvedPolicyOnly: false,
    defaultMaxCompletionTokens: 2_048,
    cacheable: false,
  },
  "legal-research": {
    minContextTokens: 131_072,
    inputModalities: ["text"],
    paidOnly: true,
    approvedPolicyOnly: true,
    defaultMaxCompletionTokens: 4_096,
    cacheable: false,
  },
  "high-risk-verification": {
    minContextTokens: 131_072,
    inputModalities: ["text"],
    paidOnly: true,
    approvedPolicyOnly: true,
    defaultMaxCompletionTokens: 4_096,
    cacheable: false,
  },
};

export interface AiModel {
  readonly provider: AiProviderId;
  readonly modelId: string;
  readonly name: string;
  readonly contextTokens: number;
  readonly inputModalities: readonly string[];
  readonly outputModalities: readonly string[];
  /** Integer micro-USD per 1M prompt tokens; null = price unknown. */
  readonly promptMicroUsdPerMillion: number | null;
  readonly completionMicroUsdPerMillion: number | null;
  readonly isFree: boolean;
  /**
   * Operator-approved data-processing policy (DPA/ZDR verified by a human).
   * Defaults to false everywhere; free models are never approved.
   */
  readonly dataPolicyApproved: boolean;
  readonly source: "catalog" | "configured";
}

export interface ChatMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content:
    | string
    | readonly {
        readonly type: "text" | "image_url";
        readonly text?: string;
        readonly image_url?: { readonly url: string };
      }[];
}

/**
 * Parse a decimal USD-per-token string (OpenRouter catalog format, e.g.
 * "0.000008") into integer micro-USD per 1M tokens, exactly, via BigInt.
 * $0.000008/token = $8 per 1M tokens = 8_000_000 micro-USD per 1M.
 */
export function parsePricePerTokenToMicroPerMillion(
  raw: unknown,
): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const text = String(raw).trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const whole = BigInt(match[1]);
  const fraction = match[2] ?? "";
  // micro-USD per 1M = price * 10^12. Scale the decimal exactly.
  const digits = BigInt(match[1] + fraction);
  const scale = 12 - fraction.length;
  let micro: bigint;
  if (scale >= 0) {
    micro = digits * 10n ** BigInt(scale);
  } else {
    // More than 12 decimal places: round half up at the micro level.
    const divisor = 10n ** BigInt(-scale);
    micro = (digits + divisor / 2n) / divisor;
  }
  void whole;
  if (micro > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(micro);
}

/** Exact integer cost in micro-USD, rounded up so budgets never undercount. */
export function costMicroUsd(
  model: Pick<AiModel, "promptMicroUsdPerMillion" | "completionMicroUsdPerMillion">,
  promptTokens: number,
  completionTokens: number,
): number | null {
  if (
    model.promptMicroUsdPerMillion === null ||
    model.completionMicroUsdPerMillion === null
  ) {
    return null;
  }
  const numerator =
    BigInt(promptTokens) * BigInt(model.promptMicroUsdPerMillion) +
    BigInt(completionTokens) * BigInt(model.completionMicroUsdPerMillion);
  const denominator = 1_000_000n;
  const cost = (numerator + denominator - 1n) / denominator;
  return Number(cost);
}

/** Rough prompt-size estimate for pre-call budget checks (chars / 4). */
export function estimatePromptTokens(messages: readonly ChatMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    if (typeof message.content === "string") {
      chars += message.content.length;
    } else {
      for (const part of message.content) {
        chars += part.text?.length ?? 0;
        if (part.type === "image_url") chars += 4_000; // image ≈ 1k tokens
      }
    }
  }
  return Math.max(1, Math.ceil(chars / 4));
}

export interface SelectionRequest {
  readonly taskClass: TaskClass;
  readonly sensitivity: Sensitivity;
  readonly estimatedPromptTokens: number;
  readonly maxCompletionTokens: number;
  readonly configuredProviders: ReadonlySet<AiProviderId>;
}

/**
 * Deterministic candidate selection: filter by task requirements and the
 * data policy, then cheapest estimated cost first (unknown price last),
 * ties broken by provider and model id so the choice is reproducible.
 *
 * Data policy (hard rules, no exceptions in code):
 * - confidential-financial input never goes to a free model;
 * - confidential-financial input only goes to a provider/model whose
 *   data-processing policy an operator explicitly approved;
 * - legal-research and high-risk-verification always require paid +
 *   approved policy, whatever the declared sensitivity.
 */
export function selectCandidates(
  models: readonly AiModel[],
  request: SelectionRequest,
): AiModel[] {
  const req = TASK_REQUIREMENTS[request.taskClass];
  const needsApprovedPolicy =
    req.approvedPolicyOnly || request.sensitivity === "confidential-financial";
  const paidOnly =
    req.paidOnly || request.sensitivity === "confidential-financial";

  const eligible = models.filter((model) => {
    if (!request.configuredProviders.has(model.provider)) return false;
    if (!model.outputModalities.includes("text")) return false;
    if (model.contextTokens < req.minContextTokens) return false;
    if (
      model.contextTokens <
      request.estimatedPromptTokens + request.maxCompletionTokens
    ) {
      return false;
    }
    for (const modality of req.inputModalities) {
      if (!model.inputModalities.includes(modality)) return false;
    }
    if (paidOnly && model.isFree) return false;
    if (needsApprovedPolicy && (model.isFree || !model.dataPolicyApproved)) {
      return false;
    }
    return true;
  });

  const estimate = (model: AiModel) =>
    costMicroUsd(
      model,
      request.estimatedPromptTokens,
      request.maxCompletionTokens,
    );

  return eligible.sort((a, b) => {
    const costA = estimate(a);
    const costB = estimate(b);
    if (costA === null && costB !== null) return 1;
    if (costA !== null && costB === null) return -1;
    if (costA !== null && costB !== null && costA !== costB) {
      return costA - costB;
    }
    return (
      a.provider.localeCompare(b.provider) ||
      a.modelId.localeCompare(b.modelId)
    );
  });
}

export interface Budget {
  readonly monthlyLimitMicroUsd: number | null;
  readonly perTaskLimitMicroUsd: number | null;
  readonly monthSpentMicroUsd: number;
}

export type BudgetDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/**
 * Pre-call budget gate. An unknown price cannot be verified against a
 * finite budget, so it is blocked unless the operator explicitly allows
 * unknown-price models (allowUnknownPrice).
 */
export function checkBudget(
  budget: Budget,
  estimatedCostMicroUsd: number | null,
  allowUnknownPrice: boolean,
): BudgetDecision {
  if (estimatedCostMicroUsd === null) {
    if (
      !allowUnknownPrice &&
      (budget.monthlyLimitMicroUsd !== null ||
        budget.perTaskLimitMicroUsd !== null)
    ) {
      return {
        ok: false,
        reason:
          "Cena wybranego modelu jest nieznana, więc nie można zweryfikować budżetu AI. Odśwież katalog modeli albo zatwierdź modele o nieznanej cenie w konfiguracji.",
      };
    }
    return { ok: true };
  }
  if (
    budget.perTaskLimitMicroUsd !== null &&
    estimatedCostMicroUsd > budget.perTaskLimitMicroUsd
  ) {
    return {
      ok: false,
      reason: "Szacowany koszt zadania przekracza limit kosztu pojedynczego zadania AI.",
    };
  }
  if (
    budget.monthlyLimitMicroUsd !== null &&
    budget.monthSpentMicroUsd + estimatedCostMicroUsd >
      budget.monthlyLimitMicroUsd
  ) {
    return {
      ok: false,
      reason: "Miesięczny budżet AI organizacji zostałby przekroczony.",
    };
  }
  return { ok: true };
}

/**
 * Circuit breaker per provider. Pure logic with injected clock; the state
 * lives in process memory (documented limitation: per-instance, resets on
 * restart — acceptable for a foundation, revisit with Redis in Stage II).
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(failureThreshold = 3, cooldownMs = 60_000) {
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
  }

  canRequest(now: number): boolean {
    if (this.openedAt === null) return true;
    // Half-open: after cooldown one probe request is allowed through;
    // its outcome decides via recordSuccess/recordFailure.
    return now - this.openedAt >= this.cooldownMs;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
  }

  recordFailure(now: number): void {
    this.failures += 1;
    if (this.failures >= this.failureThreshold) {
      this.openedAt = now;
    }
  }

  get isOpen(): boolean {
    return this.openedAt !== null;
  }
}

export interface CandidateAttempt<T> {
  readonly model: AiModel;
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

/**
 * Try candidates in order until one succeeds. Every attempt is reported
 * so the caller can write the usage ledger, including failures.
 */
export async function executeWithFallback<T>(
  candidates: readonly AiModel[],
  call: (model: AiModel) => Promise<T>,
  maxAttempts = 3,
): Promise<{
  result: T | null;
  model: AiModel | null;
  attempts: CandidateAttempt<T>[];
}> {
  const attempts: CandidateAttempt<T>[] = [];
  for (const model of candidates.slice(0, maxAttempts)) {
    try {
      const value = await call(model);
      attempts.push({ model, ok: true, value });
      return { result: value, model, attempts };
    } catch (error) {
      attempts.push({
        model,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { result: null, model: null, attempts };
}

/** Canonical cache key material; caller hashes it. Prompts are not stored. */
export function cacheKeyMaterial(input: {
  taskClass: TaskClass;
  messages: readonly ChatMessage[];
  maxCompletionTokens: number;
}): string {
  return JSON.stringify({
    taskClass: input.taskClass,
    maxCompletionTokens: input.maxCompletionTokens,
    messages: input.messages,
  });
}

export function isCacheable(
  taskClass: TaskClass,
  sensitivity: Sensitivity,
): boolean {
  // Only non-confidential classification answers may be cached. Financial
  // content is never written to a response cache.
  return (
    TASK_REQUIREMENTS[taskClass].cacheable && sensitivity !== "confidential-financial"
  );
}

export const UNVERIFIED_WARNING =
  "Odpowiedź modelu AI jest niezweryfikowana. SALDO nie wykonuje obliczeń finansowych modelem językowym — wyniki księgowe i podatkowe wymagają weryfikacji deterministycznej (i Guardian dla decyzji wysokiego ryzyka).";
