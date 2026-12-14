import { logEvent, resolveRequestId } from "./server/logger.ts";
import { recordHttpError } from "./server/monitoring/registry.ts";

/**
 * Global server error hook: structured log + metrics counter +
 * Sentry-compatible reporting (when SENTRY_DSN is configured; honest
 * no-op otherwise) for every unhandled route/render error. The client
 * only ever sees Next.js' generic 500 (or the global-error page) —
 * stack traces and internals stay server-side, and error reports are
 * scrubbed of secrets before leaving the process.
 *
 * The monitoring transport is imported dynamically and only in the
 * Node.js runtime: it pulls nodemailer/pg types that must never enter
 * the edge instrumentation bundle.
 */
/**
 * Start-up production checklist (fail fast): when the operator
 * declares SALDO_ENV=production, a missing required secret, a reused
 * encryption key or a leftover test-mode variable stops the server
 * at boot with the variable NAMES in the log — never values, and
 * never a half-configured production serving traffic. Outside
 * production this is a no-op (local e2e runs `next start`, which
 * forces NODE_ENV=production, so SALDO_ENV is the signal).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { validateProductionConfig } = await import(
    "./server/productionGuard.ts"
  );
  const report = validateProductionConfig(process.env);
  if (!report.production) return;
  for (const warning of report.warnings) {
    logEvent("warn", "production_config_warning", { warning });
  }
  if (!report.ok) {
    logEvent("error", "production_config_invalid", {
      missing: report.missing.join(","),
      invalid: report.invalid.join("; "),
      forbiddenSet: report.forbiddenSet.join(","),
    });
    throw new Error(
      "SALDO_ENV=production, ale konfiguracja jest niekompletna lub " +
        "zawiera tryby testowe — start wstrzymany. Szczegóły (nazwy " +
        "zmiennych) w logu production_config_invalid.",
    );
  }
  logEvent("info", "production_config_ok", {});
}

export function onRequestError(
  error: unknown,
  request: { path: string; method: string; headers: Record<string, string> },
  context: { routePath?: string; routeType?: string },
): void {
  const requestId = resolveRequestId(request.headers["x-request-id"] ?? null);
  logEvent("error", "unhandled_request_error", {
    requestId,
    method: request.method,
    path: request.path,
    status: 500,
    routePath: context.routePath,
    routeType: context.routeType,
    errorName: error instanceof Error ? error.name : "UnknownError",
  });
  recordHttpError(context.routePath ?? request.path);
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("./server/monitoring/service.ts")
      .then(({ captureError }) =>
        captureError({
          error,
          requestId,
          method: request.method,
          path: request.path,
          routePath: context.routePath,
        }),
      )
      .catch(() => undefined);
  }
}
