/**
 * Structured JSON logging (observability minimum).
 *
 * One JSON object per line on stdout/stderr, ready for any log collector.
 * Fields are allow-listed by callers and additionally scrubbed here:
 * anything whose key looks like a credential is dropped, never logged.
 * Document contents, request bodies and financial data must never be
 * passed as fields — log identifiers and outcomes, not payloads.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogFields {
  readonly requestId?: string;
  readonly method?: string;
  readonly path?: string;
  readonly status?: number;
  readonly durationMs?: number;
  readonly organizationId?: string;
  readonly userId?: string;
  readonly errorName?: string;
  readonly [key: string]: unknown;
}

const SENSITIVE_KEY =
  /password|passwd|secret|token|cookie|authorization|api[_-]?key|credential|totp|nip|iban/i;

export function formatLogLine(
  level: LogLevel,
  event: string,
  fields: LogFields = {},
  now = new Date(),
): string {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (SENSITIVE_KEY.test(key)) continue;
    safe[key] = value;
  }
  return JSON.stringify({
    ts: now.toISOString(),
    level,
    event,
    service: "saldo",
    ...safe,
  });
}

export function logEvent(
  level: LogLevel,
  event: string,
  fields: LogFields = {},
): void {
  const line = formatLogLine(level, event, fields);
  if (level === "error" || level === "warn") {
    console.error(line);
  } else {
    console.log(line);
  }
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;

/** Accept a sane inbound request id (proxy/tracing), else generate one. */
export function resolveRequestId(inbound: string | null): string {
  if (inbound && REQUEST_ID_PATTERN.test(inbound)) return inbound;
  return crypto.randomUUID();
}
