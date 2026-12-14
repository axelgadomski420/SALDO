import { createApiErrorWrapper } from "../domain/apiErrors.ts";
import { jsonError } from "./http.ts";
import { logEvent } from "./logger.ts";

/**
 * Every API route handler is wrapped with withApiErrors (audit
 * API-01), so an unexpected throw can no longer escape as Next.js'
 * HTML 500 page: clients always get `{ error, code, locale }`.
 * Core mapping lives in src/domain/apiErrors.ts.
 */
export const withApiErrors = createApiErrorWrapper(
  (shape) => jsonError(shape.status, shape.message, { code: shape.code }),
  (entry) =>
    logEvent(entry.status >= 500 ? "error" : "warn", "api.error", {
      method: entry.method,
      path: entry.path,
      status: entry.status,
      errorName: entry.errorName,
    }),
);
