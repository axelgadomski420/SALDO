/**
 * Uniform API error boundary core (audit API-01), framework-free so it
 * is unit-testable. src/server/apiErrors.ts binds it to the localized
 * JSON error responder and the structured logger.
 *
 * Mapping:
 * - domain/service errors carrying a numeric `status` in 400–599 keep
 *   their status and (Polish, localizable) message — the same contract
 *   handlers previously produced by hand in their own try/catch;
 * - anything else is a 500 with a generic message. The original error
 *   message is never sent to the client and never logged (it may embed
 *   credentials or personal data); only the error class name, method
 *   and path reach the log.
 */

export interface ApiErrorShape {
  readonly status: number;
  readonly message: string;
  readonly code: string;
}

const GENERIC_500 =
  "Wystąpił nieoczekiwany błąd serwera. Spróbuj ponownie za chwilę.";

export function apiErrorShape(error: unknown): ApiErrorShape {
  if (error instanceof Error) {
    const status = (error as { status?: unknown }).status;
    if (
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 400 &&
      status <= 599 &&
      error.message.trim().length > 0
    ) {
      return { status, message: error.message, code: "error.domain" };
    }
  }
  return { status: 500, message: GENERIC_500, code: "error.internal" };
}

export type RouteHandler<Args extends unknown[]> = (
  ...args: Args
) => Promise<Response> | Response;

export interface ApiErrorLogEntry {
  readonly method?: string;
  readonly path?: string;
  readonly status: number;
  readonly errorName: string;
}

export function createApiErrorWrapper(
  respond: (shape: ApiErrorShape) => Promise<Response> | Response,
  log: (entry: ApiErrorLogEntry) => void,
): <Args extends unknown[]>(handler: RouteHandler<Args>) => RouteHandler<Args> {
  return (handler) =>
    async (...args) => {
      try {
        return await handler(...args);
      } catch (error) {
        const shape = apiErrorShape(error);
        const request = args[0] as Request | undefined;
        let path: string | undefined;
        try {
          path = request?.url ? new URL(request.url).pathname : undefined;
        } catch {
          path = undefined;
        }
        log({
          method: request?.method,
          path,
          status: shape.status,
          errorName: error instanceof Error ? error.name : typeof error,
        });
        return respond(shape);
      }
    };
}
