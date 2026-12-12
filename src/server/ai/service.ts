import { createHash } from "node:crypto";
import type { Pool } from "pg";
import {
  TASK_REQUIREMENTS,
  UNVERIFIED_WARNING,
  cacheKeyMaterial,
  checkBudget,
  costMicroUsd,
  estimatePromptTokens,
  executeWithFallback,
  isCacheable,
  selectCandidates,
  type AiModel,
  type AiProviderId,
  type Budget,
  type ChatMessage,
  type Sensitivity,
  type TaskClass,
} from "@/domain/ai";
import { appendAudit } from "@/server/audit";
import {
  chatCompletion,
  fetchOpenRouterCatalog,
  providerConfigs,
  type ProviderConfig,
} from "./providers";

/**
 * AI Router service: catalog snapshot, budget gate, usage ledger and
 * response cache. Prompt content is never stored — the ledger keeps only
 * task class, provider/model, token counts and integer micro-USD cost.
 */

export class AiServiceError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const CATALOG_TTL_MS = 60 * 60 * 1000;
let catalogMemory: { models: AiModel[]; fetchedAt: number } | null = null;

export function catalogMemorySnapshot(): {
  count: number;
  fetchedAt: string | null;
} {
  return {
    count: catalogMemory?.models.length ?? 0,
    fetchedAt: catalogMemory
      ? new Date(catalogMemory.fetchedAt).toISOString()
      : null,
  };
}

async function upsertCatalog(pool: Pool, models: readonly AiModel[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const model of models) {
      await client.query(
        `insert into ai_models
           (provider, model_id, name, context_tokens, input_modalities,
            output_modalities, prompt_micro_usd_per_million,
            completion_micro_usd_per_million, is_free, data_policy_approved,
            source, fetched_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
         on conflict (provider, model_id) do update set
           name = excluded.name,
           context_tokens = excluded.context_tokens,
           input_modalities = excluded.input_modalities,
           output_modalities = excluded.output_modalities,
           prompt_micro_usd_per_million = excluded.prompt_micro_usd_per_million,
           completion_micro_usd_per_million = excluded.completion_micro_usd_per_million,
           is_free = excluded.is_free,
           data_policy_approved = excluded.data_policy_approved,
           source = excluded.source,
           fetched_at = now()`,
        [
          model.provider,
          model.modelId,
          model.name,
          model.contextTokens,
          JSON.stringify(model.inputModalities),
          JSON.stringify(model.outputModalities),
          model.promptMicroUsdPerMillion,
          model.completionMicroUsdPerMillion,
          model.isFree,
          model.dataPolicyApproved,
          model.source,
        ],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function refreshCatalog(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
): Promise<{ models: number; fetchedAt: string }> {
  const configs = providerConfigs();
  const openrouter = configs.find((config) => config.id === "openrouter");
  if (!openrouter) throw new AiServiceError("Brak konfiguracji OpenRouter.", 503);
  const models = await fetchOpenRouterCatalog(openrouter);
  if (models.length === 0) {
    throw new AiServiceError("Katalog OpenRouter zwrócił pustą listę modeli.", 502);
  }
  await upsertCatalog(pool, models);
  catalogMemory = { models, fetchedAt: Date.now() };

  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "ai.catalog.refreshed",
      subject: "openrouter",
      occurredAt: new Date().toISOString(),
      details: { models: String(models.length) },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return {
    models: models.length,
    fetchedAt: new Date(catalogMemory.fetchedAt).toISOString(),
  };
}

async function loadCatalogModels(pool: Pool): Promise<{
  models: AiModel[];
  fetchedAt: string | null;
}> {
  const { rows } = await pool.query(
    `select provider, model_id, name, context_tokens, input_modalities,
            output_modalities, prompt_micro_usd_per_million,
            completion_micro_usd_per_million, is_free, data_policy_approved,
            source, fetched_at
       from ai_models
      order by provider, model_id`,
  );
  const models = (rows as Record<string, unknown>[]).map((row) => ({
    provider: row.provider as AiProviderId,
    modelId: String(row.model_id),
    name: String(row.name),
    contextTokens: Number(row.context_tokens),
    inputModalities: (row.input_modalities as string[]) ?? ["text"],
    outputModalities: (row.output_modalities as string[]) ?? ["text"],
    promptMicroUsdPerMillion:
      row.prompt_micro_usd_per_million === null
        ? null
        : Number(row.prompt_micro_usd_per_million),
    completionMicroUsdPerMillion:
      row.completion_micro_usd_per_million === null
        ? null
        : Number(row.completion_micro_usd_per_million),
    isFree: Boolean(row.is_free),
    dataPolicyApproved: Boolean(row.data_policy_approved),
    source: row.source === "configured" ? "configured" : "catalog",
  })) satisfies AiModel[];
  const fetchedAt =
    rows.length > 0
      ? new Date(
          Math.max(
            ...(rows as { fetched_at: string }[]).map((row) =>
              new Date(row.fetched_at).getTime(),
            ),
          ),
        ).toISOString()
      : null;
  return { models, fetchedAt };
}

/**
 * All candidate models: DB catalog snapshot (auto-refreshed when empty or
 * older than the TTL and OpenRouter is reachable) plus operator-configured
 * models of other providers. Approval flags always come from current env,
 * so revoking approval takes effect immediately.
 */
async function allModels(
  pool: Pool,
  configs: readonly ProviderConfig[],
): Promise<{ models: AiModel[]; catalogFetchedAt: string | null }> {
  let { models: catalog, fetchedAt } = await loadCatalogModels(pool);
  const stale =
    !fetchedAt || Date.now() - new Date(fetchedAt).getTime() > CATALOG_TTL_MS;
  if (stale) {
    if (catalogMemory && Date.now() - catalogMemory.fetchedAt <= CATALOG_TTL_MS) {
      catalog = catalogMemory.models;
      fetchedAt = new Date(catalogMemory.fetchedAt).toISOString();
    } else {
      const openrouter = configs.find((config) => config.id === "openrouter");
      if (openrouter) {
        try {
          const fresh = await fetchOpenRouterCatalog(openrouter);
          if (fresh.length > 0) {
            catalog = fresh;
            catalogMemory = { models: fresh, fetchedAt: Date.now() };
            fetchedAt = new Date(catalogMemory.fetchedAt).toISOString();
            await upsertCatalog(pool, fresh).catch(() => undefined);
          }
        } catch {
          // Stale snapshot beats no catalog; status exposes its age.
        }
      }
    }
  }
  const approvedByProvider = new Map(
    configs.map((config) => [config.id, config.dataPolicyApproved]),
  );
  const withCurrentApproval = catalog.map((model) => ({
    ...model,
    dataPolicyApproved: model.isFree
      ? false
      : (approvedByProvider.get(model.provider) ?? false),
  }));
  const configured = configs.flatMap((config) => config.configuredModels);
  const seen = new Set(
    withCurrentApproval.map((model) => `${model.provider}:${model.modelId}`),
  );
  return {
    models: [
      ...withCurrentApproval,
      ...configured.filter(
        (model) => !seen.has(`${model.provider}:${model.modelId}`),
      ),
    ],
    catalogFetchedAt: fetchedAt,
  };
}

function envBudget(): { monthly: number | null; perTask: number | null } {
  const parse = (raw: string | undefined, fallback: number) => {
    if (raw === undefined || raw === "") return fallback;
    if (raw.toLowerCase() === "unlimited") return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
  };
  // Conservative defaults: $5/month and $0.50/task per organization until
  // the operator sets ai_budgets or env overrides.
  return {
    monthly: parse(process.env.AI_MONTHLY_BUDGET_MICRO_USD, 5_000_000),
    perTask: parse(process.env.AI_PER_TASK_BUDGET_MICRO_USD, 500_000),
  };
}

export async function loadBudget(
  pool: Pool,
  organizationId: string,
): Promise<Budget & { monthRequests: number }> {
  const [{ rows: budgetRows }, { rows: usageRows }] = await Promise.all([
    pool.query(
      `select monthly_limit_micro_usd, per_task_limit_micro_usd
         from ai_budgets where organization_id = $1`,
      [organizationId],
    ),
    pool.query(
      `select coalesce(sum(cost_micro_usd), 0) as spent, count(*) as requests
         from ai_usage
        where organization_id = $1
          and status = 'success'
          and created_at >= date_trunc('month', now())`,
      [organizationId],
    ),
  ]);
  const defaults = envBudget();
  const row = budgetRows[0] as
    | {
        monthly_limit_micro_usd: string | null;
        per_task_limit_micro_usd: string | null;
      }
    | undefined;
  const usage = usageRows[0] as { spent: string; requests: string };
  return {
    monthlyLimitMicroUsd: row
      ? row.monthly_limit_micro_usd === null
        ? null
        : Number(row.monthly_limit_micro_usd)
      : defaults.monthly,
    perTaskLimitMicroUsd: row
      ? row.per_task_limit_micro_usd === null
        ? null
        : Number(row.per_task_limit_micro_usd)
      : defaults.perTask,
    monthSpentMicroUsd: Number(usage.spent),
    monthRequests: Number(usage.requests),
  };
}

async function recordUsage(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    taskClass: TaskClass;
    sensitivity: Sensitivity;
    provider: string;
    modelId: string;
    promptTokens: number | null;
    completionTokens: number | null;
    costMicroUsd: number | null;
    status: "success" | "error" | "cache_hit" | "blocked";
    latencyMs: number | null;
    error: string | null;
  },
): Promise<void> {
  await pool.query(
    `insert into ai_usage
       (organization_id, actor_user_id, task_class, sensitivity, provider,
        model_id, prompt_tokens, completion_tokens, cost_micro_usd, status,
        latency_ms, error)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      input.organizationId,
      input.actorUserId,
      input.taskClass,
      input.sensitivity,
      input.provider,
      input.modelId,
      input.promptTokens,
      input.completionTokens,
      input.costMicroUsd,
      input.status,
      input.latencyMs,
      input.error?.slice(0, 500) ?? null,
    ],
  );
}

export async function aiStatus(pool: Pool, organizationId: string) {
  const configs = providerConfigs();
  const [{ models, catalogFetchedAt }, budget] = await Promise.all([
    allModels(pool, configs),
    loadBudget(pool, organizationId),
  ]);
  const sorted = [...models].sort((a, b) => {
    const priceA =
      a.promptMicroUsdPerMillion === null
        ? Number.MAX_SAFE_INTEGER
        : a.promptMicroUsdPerMillion + (a.completionMicroUsdPerMillion ?? 0);
    const priceB =
      b.promptMicroUsdPerMillion === null
        ? Number.MAX_SAFE_INTEGER
        : b.promptMicroUsdPerMillion + (b.completionMicroUsdPerMillion ?? 0);
    return priceA - priceB;
  });
  return {
    providers: configs.map((config) => ({
      id: config.id,
      label: config.label,
      configured: config.configured,
      dataPolicyApproved: config.dataPolicyApproved,
      configuredModels: config.configuredModels.length,
      envHint: config.envHint,
    })),
    catalog: {
      models: models.length,
      fetchedAt: catalogFetchedAt,
      // Cheapest 100 for the UI; the router always sees the full catalog.
      cheapest: sorted.slice(0, 100).map((model) => ({
        provider: model.provider,
        modelId: model.modelId,
        name: model.name,
        contextTokens: model.contextTokens,
        inputModalities: model.inputModalities,
        promptMicroUsdPerMillion: model.promptMicroUsdPerMillion,
        completionMicroUsdPerMillion: model.completionMicroUsdPerMillion,
        isFree: model.isFree,
        dataPolicyApproved: model.dataPolicyApproved,
      })),
    },
    budget,
    warning: UNVERIFIED_WARNING,
  };
}

export interface CompleteInput {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly taskClass: TaskClass;
  readonly sensitivity: Sensitivity;
  readonly messages: readonly ChatMessage[];
  readonly maxCompletionTokens?: number;
}

export async function complete(pool: Pool, input: CompleteInput) {
  const configs = providerConfigs();
  const configuredProviders = new Set(
    configs.filter((config) => config.configured).map((config) => config.id),
  );
  if (configuredProviders.size === 0) {
    throw new AiServiceError(
      "Żaden dostawca AI nie jest skonfigurowany. Ustaw klucz API dostawcy w zmiennych środowiskowych serwera (np. OPENROUTER_API_KEY).",
      503,
    );
  }
  const maxCompletionTokens =
    input.maxCompletionTokens ??
    TASK_REQUIREMENTS[input.taskClass].defaultMaxCompletionTokens;
  const estimatedPromptTokens = estimatePromptTokens(input.messages);

  // Response cache: non-confidential classification only, scoped per
  // organization, keyed by hash — prompt text itself is never stored.
  const cacheable = isCacheable(input.taskClass, input.sensitivity);
  const cacheHash = createHash("sha256")
    .update(
      cacheKeyMaterial({
        taskClass: input.taskClass,
        messages: input.messages,
        maxCompletionTokens,
      }),
    )
    .digest("hex");
  if (cacheable) {
    const { rows } = await pool.query(
      `select response_text, provider, model_id from ai_response_cache
        where organization_id = $1 and cache_hash = $2 and expires_at > now()`,
      [input.organizationId, cacheHash],
    );
    const hit = rows[0] as
      | { response_text: string; provider: string; model_id: string }
      | undefined;
    if (hit) {
      await recordUsage(pool, {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        taskClass: input.taskClass,
        sensitivity: input.sensitivity,
        provider: hit.provider,
        modelId: hit.model_id,
        promptTokens: null,
        completionTokens: null,
        costMicroUsd: 0,
        status: "cache_hit",
        latencyMs: 0,
        error: null,
      });
      return {
        content: hit.response_text,
        provider: hit.provider,
        modelId: hit.model_id,
        promptTokens: null,
        completionTokens: null,
        costMicroUsd: 0,
        cached: true,
        verified: false as const,
        warning: UNVERIFIED_WARNING,
      };
    }
  }

  const { models } = await allModels(pool, configs);
  const candidates = selectCandidates(models, {
    taskClass: input.taskClass,
    sensitivity: input.sensitivity,
    estimatedPromptTokens,
    maxCompletionTokens,
    configuredProviders,
  });
  if (candidates.length === 0) {
    throw new AiServiceError(
      input.sensitivity === "confidential-financial"
        ? "Brak modelu dopuszczonego do danych poufnych finansowych: wymagany jest płatny model dostawcy z zatwierdzoną polityką przetwarzania danych (AI_DATA_POLICY_APPROVED_PROVIDERS po weryfikacji DPA/ZDR)."
        : "Brak modelu spełniającego wymagania tego zadania wśród skonfigurowanych dostawców. Odśwież katalog lub skonfiguruj modele dostawcy.",
      503,
    );
  }

  const budget = await loadBudget(pool, input.organizationId);
  const allowUnknownPrice = process.env.AI_ALLOW_UNKNOWN_PRICE === "true";
  // Budget gate runs before any provider call, against the cheapest
  // candidate's estimate; fallback candidates are re-checked per attempt.
  const firstEstimate = costMicroUsd(
    candidates[0],
    estimatedPromptTokens,
    maxCompletionTokens,
  );
  const decision = checkBudget(budget, firstEstimate, allowUnknownPrice);
  if (!decision.ok) {
    await recordUsage(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      taskClass: input.taskClass,
      sensitivity: input.sensitivity,
      provider: candidates[0].provider,
      modelId: candidates[0].modelId,
      promptTokens: null,
      completionTokens: null,
      costMicroUsd: firstEstimate,
      status: "blocked",
      latencyMs: null,
      error: decision.reason,
    });
    throw new AiServiceError(decision.reason, 402);
  }

  const configById = new Map(configs.map((config) => [config.id, config]));
  const { result, model, attempts } = await executeWithFallback(
    candidates,
    async (candidate) => {
      const estimate = costMicroUsd(
        candidate,
        estimatedPromptTokens,
        maxCompletionTokens,
      );
      const gate = checkBudget(budget, estimate, allowUnknownPrice);
      if (!gate.ok) throw new AiServiceError(gate.reason, 402);
      const config = configById.get(candidate.provider);
      if (!config) throw new AiServiceError("Dostawca niedostępny.", 503);
      return chatCompletion(
        config,
        candidate.modelId,
        input.messages,
        maxCompletionTokens,
      );
    },
  );

  for (const attempt of attempts) {
    if (!attempt.ok) {
      await recordUsage(pool, {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        taskClass: input.taskClass,
        sensitivity: input.sensitivity,
        provider: attempt.model.provider,
        modelId: attempt.model.modelId,
        promptTokens: null,
        completionTokens: null,
        costMicroUsd: null,
        status: "error",
        latencyMs: null,
        error: attempt.error ?? "Błąd dostawcy AI.",
      });
    }
  }

  if (!result || !model) {
    const lastError = attempts[attempts.length - 1]?.error;
    throw new AiServiceError(
      lastError ?? "Wszyscy kandydaci AI zakończyli się błędem.",
      502,
    );
  }

  const actualCost = costMicroUsd(
    model,
    result.promptTokens ?? estimatedPromptTokens,
    result.completionTokens ?? 0,
  );
  await recordUsage(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    taskClass: input.taskClass,
    sensitivity: input.sensitivity,
    provider: model.provider,
    modelId: model.modelId,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
    costMicroUsd: actualCost,
    status: "success",
    latencyMs: result.latencyMs,
    error: null,
  });

  if (cacheable) {
    await pool.query(
      `insert into ai_response_cache
         (organization_id, cache_hash, task_class, provider, model_id,
          response_text, expires_at)
       values ($1,$2,$3,$4,$5,$6, now() + interval '7 days')
       on conflict (organization_id, cache_hash) do update set
         response_text = excluded.response_text,
         provider = excluded.provider,
         model_id = excluded.model_id,
         expires_at = excluded.expires_at`,
      [
        input.organizationId,
        cacheHash,
        input.taskClass,
        model.provider,
        model.modelId,
        result.content,
      ],
    );
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "ai.completed",
      subject: `${model.provider}:${model.modelId}`,
      occurredAt: new Date().toISOString(),
      details: {
        taskClass: input.taskClass,
        sensitivity: input.sensitivity,
        costMicroUsd: actualCost === null ? "unknown" : String(actualCost),
      },
    });
    await client.query("commit");
  } catch {
    await client.query("rollback").catch(() => undefined);
    // Usage ledger already recorded; audit failure must not lose the answer.
  } finally {
    client.release();
  }

  return {
    content: result.content,
    provider: model.provider,
    modelId: model.modelId,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
    costMicroUsd: actualCost,
    cached: false,
    verified: false as const,
    warning: UNVERIFIED_WARNING,
  };
}
