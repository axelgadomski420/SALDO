import { logEvent, resolveRequestId } from "./server/logger.ts";

/**
 * Global server error hook: structured log for every unhandled route /
 * render error. The client only ever sees Next.js' generic 500 (or the
 * global-error page) — stack traces and internals stay server-side.
 * Sentry (or equivalent) plugs in here when configured; until then the
 * JSON log line is the alerting source (docs/SECURITY.md).
 */
export function onRequestError(
  error: unknown,
  request: { path: string; method: string; headers: Record<string, string> },
  context: { routePath?: string; routeType?: string },
): void {
  logEvent("error", "unhandled_request_error", {
    requestId: resolveRequestId(request.headers["x-request-id"] ?? null),
    method: request.method,
    path: request.path,
    status: 500,
    routePath: context.routePath,
    routeType: context.routeType,
    errorName: error instanceof Error ? error.name : "UnknownError",
  });
}
