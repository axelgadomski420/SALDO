import type { Pool } from "pg";

import {
  CORE_BRAIN_CONTRACT,
  coreBrainUrlProblem,
} from "@/domain/coreBrain";
import { isProductionEnv } from "@/server/productionGuard";

/**
 * Klient Brain API CORE (kontrakt „radar-brain/1”, edycja Cloudflare
 * CORE — src/brain.ts w tamtym repo; endpointy zweryfikowane w kodzie
 * CORE, nie zgadywane):
 *
 *   GET  /healthz                          (bez autoryzacji)
 *   POST /v1/brain/tasks                   (scope brain:tasks:write,
 *                                           nagłówek Idempotency-Key)
 *   GET  /v1/brain/tasks/{id}              (scope brain:tasks:read)
 *   GET  /v1/brain/tasks                   (scope brain:tasks:read)
 *   GET  /v1/brain/forecast/accuracy       (scope brain:tasks:read)
 *   POST /v1/brain/feedback                (scope brain:feedback:write)
 *
 * Konfiguracja wyłącznie z env: SALDO_CORE_URL + SALDO_CORE_API_KEY.
 * Klucz żyje tylko w nagłówku Authorization tego procesu — nie trafia
 * do bazy, audytu ani odpowiedzi API SALDO.
 *
 * Odporność: timeout 10 s, maksymalnie 2 próby przy błędzie sieci albo
 * HTTP 502/503/504 (zadania i feedback są idempotentne po stronie
 * CORE, więc ponowienie nie tworzy duplikatów). Każde wywołanie jest
 * rozliczane w core_brain_calls (operacja, status, kod błędu, czas —
 * bez treści). Błąd CORE jest błędem tej warstwy: nigdy nie wywraca
 * operacji księgowych SALDO, bo żaden przepływ księgowy nie wywołuje
 * tego klienta synchronicznie.
 */

export interface CoreBrainConfig {
  readonly configured: boolean;
  readonly url: string | null;
  readonly urlProblem: string | null;
  readonly keyPresent: boolean;
}

export function coreBrainConfig(
  env: NodeJS.ProcessEnv = process.env,
): CoreBrainConfig {
  const url = (env.SALDO_CORE_URL ?? "").trim().replace(/\/+$/, "");
  const keyPresent = Boolean((env.SALDO_CORE_API_KEY ?? "").trim());
  if (!url) {
    return { configured: false, url: null, urlProblem: null, keyPresent };
  }
  const urlProblem = coreBrainUrlProblem(url, isProductionEnv(env));
  return {
    configured: Boolean(url && keyPresent && !urlProblem),
    url,
    urlProblem,
    keyPresent,
  };
}

export class CoreBrainError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface BrainEnvelope<T> {
  readonly data: T;
  readonly provenance: {
    readonly organization_id?: string;
    readonly application_id?: string;
    readonly verification?: { readonly status?: string };
  } | null;
  readonly contract: string | null;
}

const TIMEOUT_MS = 10_000;
const RETRYABLE_STATUS = new Set([502, 503, 504]);

async function recordCall(
  pool: Pool | null,
  organizationId: string | null,
  operation: string,
  httpStatus: number | null,
  errorCode: string | null,
  latencyMs: number,
): Promise<void> {
  if (!pool) return;
  try {
    await pool.query(
      `insert into core_brain_calls
         (organization_id, operation, http_status, error_code, latency_ms)
       values ($1, $2, $3, $4, $5)`,
      [organizationId, operation, httpStatus, errorCode, latencyMs],
    );
  } catch {
    // Rozliczenie wywołania jest best-effort: jego brak nie może
    // zablokować ani ukryć wyniku samego wywołania.
  }
}

export interface CoreCallContext {
  readonly pool: Pool | null;
  readonly organizationId: string | null;
}

async function callBrain<T>(
  ctx: CoreCallContext,
  operation: string,
  path: string,
  init: {
    method: string;
    body?: unknown;
    idempotencyKey?: string;
    authenticated?: boolean;
  },
): Promise<BrainEnvelope<T>> {
  const config = coreBrainConfig();
  if (!config.url) {
    throw new CoreBrainError(409, "core_not_configured", "CORE nie jest skonfigurowany (brak SALDO_CORE_URL).");
  }
  if (init.authenticated !== false && !config.keyPresent) {
    throw new CoreBrainError(409, "core_not_configured", "Brak klucza aplikacji SALDO dla CORE (SALDO_CORE_API_KEY).");
  }
  if (config.urlProblem) {
    throw new CoreBrainError(409, "core_url_invalid", config.urlProblem);
  }
  const started = Date.now();
  let lastError: CoreBrainError | null = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(`${config.url}${path}`, {
        method: init.method,
        headers: {
          accept: "application/json",
          ...(init.body !== undefined
            ? { "content-type": "application/json" }
            : {}),
          ...(init.authenticated !== false
            ? { authorization: `Bearer ${(process.env.SALDO_CORE_API_KEY ?? "").trim()}` }
            : {}),
          ...(init.idempotencyKey
            ? { "idempotency-key": init.idempotencyKey }
            : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
      if (!response.ok) {
        const errObj = (parsed?.error ?? null) as
          | { code?: string; message?: string }
          | null;
        const error = new CoreBrainError(
          response.status,
          errObj?.code ?? `http_${response.status}`,
          errObj?.message ?? `CORE zwróciło HTTP ${response.status}.`,
        );
        if (RETRYABLE_STATUS.has(response.status) && attempt < 2) {
          lastError = error;
          continue;
        }
        await recordCall(ctx.pool, ctx.organizationId, operation, response.status, error.code, Date.now() - started);
        throw error;
      }
      await recordCall(ctx.pool, ctx.organizationId, operation, response.status, null, Date.now() - started);
      const data = (parsed?.data ?? parsed) as T;
      return {
        data,
        provenance:
          (parsed?.provenance as BrainEnvelope<T>["provenance"]) ?? null,
        contract:
          typeof parsed?.contract === "string" ? parsed.contract : null,
      };
    } catch (error) {
      if (error instanceof CoreBrainError) throw error;
      const aborted = (error as { name?: string })?.name === "AbortError";
      lastError = new CoreBrainError(
        502,
        aborted ? "core_timeout" : "core_unreachable",
        aborted
          ? "CORE nie odpowiedziało w limicie 10 s."
          : "Nie udało się połączyć z CORE (błąd sieci).",
      );
      if (attempt < 2) continue;
      await recordCall(ctx.pool, ctx.organizationId, operation, null, lastError.code, Date.now() - started);
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new CoreBrainError(502, "core_unreachable", "CORE niedostępne.");
}

/* ------------------------- operacje kontraktu ------------------------- */

export async function coreHealth(ctx: CoreCallContext): Promise<{ status: string; version: string | null }> {
  const envelope = await callBrain<{ status?: string; version?: string }>(
    ctx,
    "healthz",
    "/healthz",
    { method: "GET", authenticated: false },
  );
  return {
    status: typeof envelope.data?.status === "string" ? envelope.data.status : "unknown",
    version: typeof envelope.data?.version === "string" ? envelope.data.version : null,
  };
}

export interface BrainTaskDto {
  readonly id: string;
  readonly template_key?: string;
  readonly status?: string;
  readonly goal?: string;
  readonly findings?: unknown[];
  readonly forecast?: Record<string, unknown> | null;
  readonly mission?: { readonly status?: string } | null;
  readonly [key: string]: unknown;
}

export async function coreCreateTask(
  ctx: CoreCallContext,
  input: {
    templateKey: string;
    goal: string;
    title: string;
    input: Record<string, unknown>;
    idempotencyKey: string;
  },
): Promise<BrainEnvelope<BrainTaskDto>> {
  return callBrain<BrainTaskDto>(ctx, "tasks.create", "/v1/brain/tasks", {
    method: "POST",
    idempotencyKey: input.idempotencyKey,
    body: {
      template_key: input.templateKey,
      goal: input.goal,
      title: input.title,
      input: input.input,
      person_links: [],
    },
  });
}

export async function coreGetTask(
  ctx: CoreCallContext,
  coreTaskId: string,
): Promise<BrainEnvelope<BrainTaskDto>> {
  return callBrain<BrainTaskDto>(
    ctx,
    "tasks.get",
    `/v1/brain/tasks/${encodeURIComponent(coreTaskId)}`,
    { method: "GET" },
  );
}

export interface ForecastAccuracy {
  readonly by_task_type: {
    task_type: string;
    settled_count: number;
    mean_brier_score: number;
    calibration_status: string;
  }[];
  readonly total_settled: number;
  readonly min_sample_for_calibration: number;
  readonly note: string;
}

export async function coreForecastAccuracy(
  ctx: CoreCallContext,
): Promise<BrainEnvelope<ForecastAccuracy>> {
  return callBrain<ForecastAccuracy>(ctx, "forecast.accuracy", "/v1/brain/forecast/accuracy", {
    method: "GET",
  });
}

export async function coreSendFeedback(
  ctx: CoreCallContext,
  input: {
    coreTaskId: string;
    outcome: "success" | "partial" | "failure";
    outcomeCode: string;
    idempotencyKey: string;
  },
): Promise<BrainEnvelope<Record<string, unknown>>> {
  return callBrain<Record<string, unknown>>(ctx, "feedback.create", "/v1/brain/feedback", {
    method: "POST",
    body: {
      task_id: input.coreTaskId,
      outcome: input.outcome,
      outcome_code: input.outcomeCode,
      actual_result: { decided_by: "saldo_human" },
      person_updates: [],
      idempotency_key: input.idempotencyKey,
    },
  });
}

export { CORE_BRAIN_CONTRACT };
