import {
  CircuitBreaker,
  approvedSensitivitiesFor,
  parseModelPolicyAllowlist,
  parsePricePerTokenToMicroPerMillion,
  type AiModel,
  type AiProviderId,
  type ChatMessage,
  type ModelPolicyAllowlist,
} from "../../domain/ai.ts";

/**
 * One OpenAI-compatible chat-completions client for every provider.
 * Verified 2026-12-12 against official docs (docs/AI_ROUTER.md):
 * OpenRouter, Gemini (OpenAI-compat layer), Groq, Mistral, Cerebras and
 * Cloudflare Workers AI all accept POST {base}/chat/completions with a
 * Bearer key and return usage.prompt_tokens / completion_tokens.
 * A provider without a key is simply unavailable — never faked.
 */

export interface ProviderConfig {
  readonly id: AiProviderId;
  readonly label: string;
  readonly baseUrl: string | null;
  readonly apiKey: string | null;
  readonly configured: boolean;
  readonly configuredModels: readonly AiModel[];
  /** True when at least one exact model of this provider is approved. */
  readonly dataPolicyApproved: boolean;
  /** Per-model allowlist from env (audit F-02); empty by default. */
  readonly modelPolicy: ModelPolicyAllowlist;
  /**
   * Legacy AI_DATA_POLICY_APPROVED_PROVIDERS is set. It no longer
   * grants anything (provider-wide approval was F-02); surfaced in
   * status so the operator migrates to per-model decisions.
   */
  readonly legacyProviderApprovalIgnored: boolean;
  readonly envHint: string;
}

const PROVIDER_LABELS: Record<AiProviderId, string> = {
  openrouter: "OpenRouter",
  gemini: "Google Gemini",
  groq: "Groq",
  mistral: "Mistral",
  cerebras: "Cerebras",
  cloudflare: "Cloudflare Workers AI",
};

/**
 * Per-model policy allowlist from env (audit F-02):
 * AI_DATA_POLICY_APPROVED_MODELS="openrouter:vendor/model=confidential-financial+internal;groq:model=internal"
 * The old provider-wide AI_DATA_POLICY_APPROVED_PROVIDERS no longer
 * approves anything — approving OpenRouter as a whole would silently
 * approve hundreds of upstream subprocessors.
 */
export function modelPolicyFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ModelPolicyAllowlist {
  return parseModelPolicyAllowlist(env.AI_DATA_POLICY_APPROVED_MODELS);
}

/**
 * Operator-configured models for providers without a public priced
 * catalog in SALDO: AI_<PROVIDER>_MODELS="model-id@131072+vision,other@32768".
 * Price stays unknown (null) — never guessed. Context defaults to a
 * conservative 8192 text-only when the operator does not declare more.
 */
export function parseConfiguredModels(
  provider: AiProviderId,
  raw: string | undefined,
  modelPolicy: ModelPolicyAllowlist,
): AiModel[] {
  if (!raw) return [];
  const models: AiModel[] = [];
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const vision = trimmed.endsWith("+vision");
    const withoutVision = vision ? trimmed.slice(0, -"+vision".length) : trimmed;
    const at = withoutVision.lastIndexOf("@");
    let modelId = withoutVision;
    let contextTokens = 8_192;
    if (at > 0) {
      const parsed = Number(withoutVision.slice(at + 1));
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        modelId = withoutVision.slice(0, at);
        contextTokens = parsed;
      }
    }
    if (!modelId) continue;
    models.push({
      provider,
      modelId,
      name: modelId,
      contextTokens,
      inputModalities: vision ? ["text", "image"] : ["text"],
      outputModalities: ["text"],
      promptMicroUsdPerMillion: null,
      completionMicroUsdPerMillion: null,
      isFree: false,
      dataPolicyApproved:
        approvedSensitivitiesFor(modelPolicy, provider, modelId).length > 0,
      approvedSensitivities: approvedSensitivitiesFor(
        modelPolicy,
        provider,
        modelId,
      ),
      source: "configured",
    });
  }
  return models;
}

export function providerConfigs(
  env: NodeJS.ProcessEnv = process.env,
): ProviderConfig[] {
  const modelPolicy = modelPolicyFromEnv(env);
  const legacyProviderApprovalIgnored = Boolean(
    env.AI_DATA_POLICY_APPROVED_PROVIDERS?.trim(),
  );
  const make = (
    id: AiProviderId,
    baseUrl: string | null,
    apiKey: string | undefined,
    modelsEnv: string | undefined,
    envHint: string,
  ): ProviderConfig => {
    const dataPolicyApproved = [...modelPolicy.keys()].some((key) =>
      key.startsWith(`${id}:`),
    );
    return {
      id,
      label: PROVIDER_LABELS[id],
      baseUrl,
      apiKey: apiKey?.trim() ? apiKey.trim() : null,
      configured: Boolean(baseUrl && apiKey?.trim()),
      configuredModels: parseConfiguredModels(id, modelsEnv, modelPolicy),
      dataPolicyApproved,
      modelPolicy,
      legacyProviderApprovalIgnored,
      envHint,
    };
  };

  const cloudflareAccount = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  return [
    make(
      "openrouter",
      env.AI_OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1",
      env.OPENROUTER_API_KEY,
      env.AI_OPENROUTER_MODELS,
      "OPENROUTER_API_KEY",
    ),
    make(
      "gemini",
      env.AI_GEMINI_BASE_URL?.trim() ||
        "https://generativelanguage.googleapis.com/v1beta/openai",
      env.GEMINI_API_KEY,
      env.AI_GEMINI_MODELS,
      "GEMINI_API_KEY + AI_GEMINI_MODELS",
    ),
    make(
      "groq",
      env.AI_GROQ_BASE_URL?.trim() || "https://api.groq.com/openai/v1",
      env.GROQ_API_KEY,
      env.AI_GROQ_MODELS,
      "GROQ_API_KEY + AI_GROQ_MODELS",
    ),
    make(
      "mistral",
      env.AI_MISTRAL_BASE_URL?.trim() || "https://api.mistral.ai/v1",
      env.MISTRAL_API_KEY,
      env.AI_MISTRAL_MODELS,
      "MISTRAL_API_KEY + AI_MISTRAL_MODELS",
    ),
    make(
      "cerebras",
      env.AI_CEREBRAS_BASE_URL?.trim() || "https://api.cerebras.ai/v1",
      env.CEREBRAS_API_KEY,
      env.AI_CEREBRAS_MODELS,
      "CEREBRAS_API_KEY + AI_CEREBRAS_MODELS",
    ),
    make(
      "cloudflare",
      env.AI_CLOUDFLARE_BASE_URL?.trim() ||
        (cloudflareAccount
          ? `https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}/ai/v1`
          : null),
      env.CLOUDFLARE_API_TOKEN ?? env.CLOUDFLARE_API_KEY,
      env.AI_CLOUDFLARE_MODELS,
      "CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN + AI_CLOUDFLARE_MODELS",
    ),
  ];
}

export class AiProviderError extends Error {
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(message: string, status: number | null, retryable: boolean) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

export interface CompletionResult {
  readonly content: string;
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly providerModel: string | null;
  readonly latencyMs: number;
}

type FetchFn = typeof fetch;

const breakers = new Map<AiProviderId, CircuitBreaker>();

export function breakerFor(provider: AiProviderId): CircuitBreaker {
  let breaker = breakers.get(provider);
  if (!breaker) {
    breaker = new CircuitBreaker(3, 60_000);
    breakers.set(provider, breaker);
  }
  return breaker;
}

function retryAfterMs(response: Response): number {
  const header = response.headers.get("retry-after");
  const seconds = header ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 5_000);
  }
  return 500;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface ChatClientOptions {
  readonly fetchFn?: FetchFn;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly breaker?: CircuitBreaker;
}

/**
 * Chat completion with timeout and bounded retry of transient errors
 * (429/5xx, Retry-After capped at 5 s). Client errors are not retried.
 */
export async function chatCompletion(
  config: ProviderConfig,
  modelId: string,
  messages: readonly ChatMessage[],
  maxCompletionTokens: number,
  options: ChatClientOptions = {},
): Promise<CompletionResult> {
  if (!config.configured || !config.baseUrl || !config.apiKey) {
    throw new AiProviderError(
      `Dostawca ${config.label} nie jest skonfigurowany (${config.envHint}).`,
      null,
      false,
    );
  }
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxRetries = options.maxRetries ?? 2;
  const sleepFn = options.sleepFn ?? sleep;
  const now = options.now ?? Date.now;
  const breaker = options.breaker ?? breakerFor(config.id);

  if (!breaker.canRequest(now())) {
    throw new AiProviderError(
      `Dostawca ${config.label} jest chwilowo wyłączony po serii błędów (circuit breaker).`,
      null,
      true,
    );
  }

  const started = now();
  let lastError: AiProviderError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let response: Response;
    try {
      response = await fetchFn(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
          ...(config.id === "openrouter"
            ? { "X-Title": "SALDO" }
            : {}),
        },
        body: JSON.stringify({
          model: modelId,
          messages,
          max_tokens: maxCompletionTokens,
          stream: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastError = new AiProviderError(
        `Błąd połączenia z dostawcą ${config.label}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        null,
        true,
      );
      if (attempt < maxRetries) {
        await sleepFn(Math.min(500 * 2 ** attempt, 5_000));
        continue;
      }
      break;
    }

    if (response.ok) {
      const data = (await response.json().catch(() => null)) as {
        model?: string;
        choices?: { message?: { content?: unknown } }[];
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          input_tokens?: number;
          output_tokens?: number;
        };
      } | null;
      const rawContent = data?.choices?.[0]?.message?.content;
      const content =
        typeof rawContent === "string"
          ? rawContent
          : Array.isArray(rawContent)
            ? rawContent
                .map((part) =>
                  typeof part === "object" &&
                  part !== null &&
                  "text" in part &&
                  typeof (part as { text?: unknown }).text === "string"
                    ? (part as { text: string }).text
                    : "",
                )
                .join("")
            : "";
      if (!content) {
        lastError = new AiProviderError(
          `Dostawca ${config.label} zwrócił pustą odpowiedź.`,
          response.status,
          true,
        );
        break;
      }
      breaker.recordSuccess();
      return {
        content,
        promptTokens:
          data?.usage?.prompt_tokens ?? data?.usage?.input_tokens ?? null,
        completionTokens:
          data?.usage?.completion_tokens ?? data?.usage?.output_tokens ?? null,
        providerModel: data?.model ?? null,
        latencyMs: Math.max(0, now() - started),
      };
    }

    const retryable = response.status === 429 || response.status >= 500;
    const detail = await response.text().catch(() => "");
    lastError = new AiProviderError(
      `Dostawca ${config.label} zwrócił błąd ${response.status}${
        detail ? `: ${detail.slice(0, 200)}` : ""
      }`,
      response.status,
      retryable,
    );
    if (retryable && attempt < maxRetries) {
      await sleepFn(retryAfterMs(response));
      continue;
    }
    break;
  }

  breaker.recordFailure(now());
  throw lastError ?? new AiProviderError("Nieznany błąd dostawcy AI.", null, true);
}

/**
 * Parse the OpenRouter public catalog (GET /api/v1/models). Prices are
 * USD-per-token strings; modalities live under architecture; free models
 * carry the :free suffix and/or zero prices. Verified live 2026-12-12.
 */
export function parseOpenRouterCatalog(
  payload: unknown,
  modelPolicy: ModelPolicyAllowlist,
): AiModel[] {
  const data =
    typeof payload === "object" && payload !== null && "data" in payload
      ? (payload as { data?: unknown }).data
      : null;
  if (!Array.isArray(data)) return [];
  const models: AiModel[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    const modelId = typeof raw.id === "string" ? raw.id : "";
    if (!modelId) continue;
    const architecture =
      typeof raw.architecture === "object" && raw.architecture !== null
        ? (raw.architecture as Record<string, unknown>)
        : {};
    const inputModalities = Array.isArray(architecture.input_modalities)
      ? architecture.input_modalities.filter(
          (value): value is string => typeof value === "string",
        )
      : ["text"];
    const outputModalities = Array.isArray(architecture.output_modalities)
      ? architecture.output_modalities.filter(
          (value): value is string => typeof value === "string",
        )
      : ["text"];
    if (!outputModalities.includes("text")) continue;
    const pricing =
      typeof raw.pricing === "object" && raw.pricing !== null
        ? (raw.pricing as Record<string, unknown>)
        : {};
    const promptPrice = parsePricePerTokenToMicroPerMillion(pricing.prompt);
    const completionPrice = parsePricePerTokenToMicroPerMillion(
      pricing.completion,
    );
    const isFree =
      modelId.endsWith(":free") ||
      (promptPrice === 0 && completionPrice === 0);
    const contextTokens =
      typeof raw.context_length === "number" && raw.context_length > 0
        ? Math.floor(raw.context_length)
        : 0;
    if (contextTokens === 0) continue;
    models.push({
      provider: "openrouter",
      modelId,
      name: typeof raw.name === "string" ? raw.name : modelId,
      contextTokens,
      inputModalities,
      outputModalities,
      promptMicroUsdPerMillion: promptPrice,
      completionMicroUsdPerMillion: completionPrice,
      isFree,
      // Free endpoints are never policy-approved, whatever the operator
      // set; paid models only for the exact classes on the allowlist.
      dataPolicyApproved:
        !isFree &&
        approvedSensitivitiesFor(modelPolicy, "openrouter", modelId).length >
          0,
      approvedSensitivities: isFree
        ? []
        : approvedSensitivitiesFor(modelPolicy, "openrouter", modelId),
      source: "catalog",
    });
  }
  return models;
}

export async function fetchOpenRouterCatalog(
  config: ProviderConfig,
  fetchFn: FetchFn = fetch,
): Promise<AiModel[]> {
  const baseUrl = config.baseUrl ?? "https://openrouter.ai/api/v1";
  const response = await fetchFn(`${baseUrl}/models`, {
    headers: {
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      "X-Title": "SALDO",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new AiProviderError(
      `Katalog OpenRouter zwrócił błąd ${response.status}.`,
      response.status,
      response.status === 429 || response.status >= 500,
    );
  }
  return parseOpenRouterCatalog(await response.json(), config.modelPolicy);
}
