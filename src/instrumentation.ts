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
