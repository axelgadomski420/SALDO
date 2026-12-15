import type { Pool } from "pg";

import {
  CORE_BRAIN_CONTRACT,
  brainRetryDelayMs,
  coreBrainUrlProblem,
  validateBrainEnvelope,
} from "@/domain/coreBrain";
import { isProductionEnv } from "@/server/productionGuard";

/**
 * Klient Brain API CORE (kontrakt „radar-brain/1”, edycja Cloudflare
 * CORE — src/brain.ts w tamtym repo; endpointy i pola zweryfikowane
 * pole po polu w bieżącym kodzie CORE, audyt 2026-12-15):
 *
 *   GET  /healthz                          (bez autoryzacji, bez koperty)
 *   GET  /readyz                           (bez autoryzacji, bez koperty)
 *   POST /v1/brain/tasks                   (scope brain:tasks:write,
 *                                           nagłówek Idempotency-Key)
 *   GET  /v1/brain/tasks/{id}              (scope brain:tasks:read)
 *   GET  /v1/brain/tasks                   (scope brain:tasks:read)
 *   GET  /v1/brain/forecast/accuracy       (scope brain:tasks:read)
 *   POST /v1/brain/feedback                (scope brain:feedback:write)
 *
 * Konfiguracja wyłącznie z env: SALDO_CORE_URL + SALDO_CORE_API_KEY
 * (WŁASNY klucz aplikacji SALDO w CORE — nigdy osobisty klucz
 * właściciela). Klucz żyje tylko w nagłówku Authorization tego
 * procesu — nie trafia do bazy, audytu ani odpowiedzi API SALDO.
 *
 * Wersjonowanie kontraktu: każda odpowiedź z tras /v1/brain/* musi
 * nieść kopertę z contract = „radar-brain/1”. Inna wersja (albo jej
 * brak) to jawny błąd kontraktu (kod contract_mismatch, zapisany
 * w rozliczeniu wywołań i pokazywany w panelu) — klient NIE mapuje
 * wtedy odpowiedzi na puste dane.
 *
 * Odporność: timeout 10 s; ponowienia z wykładniczym backoffem
 * (brainRetryDelayMs) — odczyty (status zadania, trafność) do 4 prób
 * przy błędach przejściowych (sieć, timeout, 408/429/502/503/504),
 * zapisy (zadanie, feedback) do 2 prób przy sieci/502/503/504 —
 * zadania i feedback są idempotentne po stronie CORE, więc
 * ponowienie nie tworzy duplikatów. Każde wywołanie jest rozliczane
 * w core_brain_calls (operacja, status, kod błędu, czas — bez
 * treści). Błąd CORE jest błędem tej warstwy: nigdy nie wywraca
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
  readonly httpStatus: number;
}

const TIMEOUT_MS = 10_000;
/** Błędy przejściowe przy zapisach (idempotentnych): jak dotychczas. */
const RETRYABLE_WRITE_STATUS = new Set([502, 503, 504]);
/** Odczyty tolerują dodatkowo 408 i 429 (limit aplikacji CORE). */
const RETRYABLE_READ_STATUS = new Set([408, 429, 502, 503, 504]);

function retryBaseMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.SALDO_CORE_RETRY_BASE_MS ?? "");
  return Number.isFinite(raw) && raw >= 0 ? raw : 300;
}

const sleep = (ms: number): Promise<void> =>
  ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();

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

interface CallOptions {
  method: string;
  body?: unknown;
  idempotencyKey?: string;
  authenticated?: boolean;
  /** Czy odpowiedź ma nieść kopertę radar-brain/1 (trasy /v1/brain/*). */
  envelope?: boolean;
  /** 'read' = do 4 prób i szerszy zestaw statusów przejściowych. */
  kind?: "read" | "write";
  /** Statusy HTTP zwracane jako odpowiedź zamiast błędu (readyz 503). */
  rawStatuses?: readonly number[];
}

async function callBrain<T>(
  ctx: CoreCallContext,
  operation: string,
  path: string,
  init: CallOptions,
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
  const expectEnvelope = init.envelope !== false;
  const retryable =
    init.kind === "read" ? RETRYABLE_READ_STATUS : RETRYABLE_WRITE_STATUS;
  const maxAttempts = init.kind === "read" ? 4 : 2;
  const started = Date.now();
  let lastError: CoreBrainError | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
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
      const rawOk = init.rawStatuses?.includes(response.status) ?? false;
      if (!response.ok && !rawOk) {
        const errObj = (parsed?.error ?? null) as
          | { code?: string; message?: string }
          | null;
        const error = new CoreBrainError(
          response.status,
          errObj?.code ?? `http_${response.status}`,
          errObj?.message ?? `CORE zwróciło HTTP ${response.status}.`,
        );
        if (retryable.has(response.status) && attempt < maxAttempts) {
          lastError = error;
          await sleep(brainRetryDelayMs(attempt, retryBaseMs()));
          continue;
        }
        await recordCall(ctx.pool, ctx.organizationId, operation, response.status, error.code, Date.now() - started);
        throw error;
      }
      if (expectEnvelope && !rawOk) {
        const check = validateBrainEnvelope(parsed);
        if (!check.ok) {
          const error = new CoreBrainError(
            502,
            "contract_mismatch",
            `CORE odpowiedziało kopertą niezgodną z kontraktem ${CORE_BRAIN_CONTRACT}` +
              (check.receivedContract
                ? ` (otrzymano: ${check.receivedContract}).`
                : " (brak pola contract).") +
              " Integracja jest wstrzymana do wyjaśnienia dryfu kontraktu — SALDO działa samodzielnie.",
          );
          await recordCall(ctx.pool, ctx.organizationId, operation, response.status, error.code, Date.now() - started);
          throw error;
        }
      }
      const rawErrorCode =
        rawOk && response.status >= 400
          ? (((parsed?.error ?? null) as { code?: string } | null)?.code ??
            `http_${response.status}`)
          : null;
      await recordCall(ctx.pool, ctx.organizationId, operation, response.status, rawErrorCode, Date.now() - started);
      const data = (parsed?.data ?? parsed) as T;
      return {
        data,
        provenance:
          (parsed?.provenance as BrainEnvelope<T>["provenance"]) ?? null,
        contract:
          typeof parsed?.contract === "string" ? parsed.contract : null,
        httpStatus: response.status,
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
      if (attempt < maxAttempts) {
        await sleep(brainRetryDelayMs(attempt, retryBaseMs()));
        continue;
      }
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
    { method: "GET", authenticated: false, envelope: false },
  );
  return {
    status: typeof envelope.data?.status === "string" ? envelope.data.status : "unknown",
    version: typeof envelope.data?.version === "string" ? envelope.data.version : null,
  };
}

export interface CoreReadyz {
  readonly status: string;
  readonly ready: boolean;
  readonly db: boolean | null;
  readonly schemaTables: number | null;
  readonly httpStatus: number;
}

/** GET /readyz: 503 oznacza „żyje, ale niegotowe” — to odpowiedź, nie błąd. */
export async function coreReadyz(ctx: CoreCallContext): Promise<CoreReadyz> {
  const envelope = await callBrain<{
    status?: string;
    db?: boolean;
    schema_tables?: number;
  }>(ctx, "readyz", "/readyz", {
    method: "GET",
    authenticated: false,
    envelope: false,
    rawStatuses: [503],
  });
  return {
    status: typeof envelope.data?.status === "string" ? envelope.data.status : "unknown",
    ready: envelope.httpStatus === 200 && envelope.data?.status === "ready",
    db: typeof envelope.data?.db === "boolean" ? envelope.data.db : null,
    schemaTables:
      typeof envelope.data?.schema_tables === "number"
        ? envelope.data.schema_tables
        : null,
    httpStatus: envelope.httpStatus,
  };
}

export interface CoreDiagnosticsProbe {
  readonly healthz:
    | { readonly ok: true; readonly status: string; readonly version: string | null }
    | { readonly ok: false; readonly error: string };
  readonly readyz: {
    readonly ready: boolean;
    readonly db: boolean | null;
    readonly schemaTables: number | null;
  } | null;
  /** Status HTTP sondy z kluczem aplikacji; 0 = błąd sieci; null = bez sondy. */
  readonly probeHttpStatus: number | null;
}

/**
 * Diagnostyka żywego wdrożenia CORE samymi odczytami: /healthz
 * i /readyz są publiczne, a sonda (GET forecast/accuracy) używa
 * wyłącznie klucza aplikacji SALDO z env — nigdy klucza osobistego
 * właściciela. Wynik klasyfikuje classifyCoreDiagnostics (domain).
 */
export async function coreProbeDeployment(
  ctx: CoreCallContext,
): Promise<CoreDiagnosticsProbe> {
  let healthz: CoreDiagnosticsProbe["healthz"];
  try {
    const h = await coreHealth(ctx);
    healthz = { ok: true, status: h.status, version: h.version };
  } catch (error) {
    healthz = {
      ok: false,
      error: error instanceof Error ? error.message : "CORE niedostępne.",
    };
  }
  if (!healthz.ok) return { healthz, readyz: null, probeHttpStatus: null };
  let readyz: CoreDiagnosticsProbe["readyz"] = null;
  try {
    const r = await coreReadyz(ctx);
    readyz = { ready: r.ready, db: r.db, schemaTables: r.schemaTables };
  } catch {
    readyz = null;
  }
  let probeHttpStatus: number | null = null;
  if (coreBrainConfig().keyPresent) {
    try {
      const probe = await callBrain<unknown>(ctx, "auth.probe", "/v1/brain/forecast/accuracy", {
        method: "GET",
        kind: "read",
        rawStatuses: [401, 403],
      });
      probeHttpStatus = probe.httpStatus;
    } catch (error) {
      probeHttpStatus =
        error instanceof CoreBrainError && error.code !== "core_unreachable" && error.code !== "core_timeout"
          ? error.status
          : 0;
    }
  }
  return { healthz, readyz, probeHttpStatus };
}

export interface BrainTaskDto {
  readonly id: string;
  readonly template_key?: string;
  readonly template_version?: number;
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
    { method: "GET", kind: "read" },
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
    kind: "read",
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
