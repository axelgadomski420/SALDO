/**
 * SALDO monitoring primitives (P0-7 remainder): Prometheus text format,
 * Sentry envelope construction with scrubbing, and alert deduplication
 * policy. Pure functions — transport lives in src/server/monitoring.
 *
 * Privacy rule: error reports and alerts carry identifiers and outcomes,
 * never document contents, request bodies or financial payloads. The
 * scrubber is defense in depth on top of allow-listed callers.
 */

const SENSITIVE_KEY =
  /password|passwd|secret|token|cookie|authorization|api[_-]?key|credential|totp|nip|iban|dsn/i;

/** Recursively drop sensitive keys and cap string sizes. */
export function scrubForMonitoring(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => scrubForMonitoring(item, depth + 1));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) continue;
      out[key] = scrubForMonitoring(entry, depth + 1);
    }
    return out;
  }
  return value;
}

/** Remove likely secrets embedded in free-text error messages. */
export function scrubMessage(message: string): string {
  return message
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]")
    .replace(
      /((?:password|secret|token|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi,
      "$1[redacted]",
    )
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "postgresql://[redacted]")
    .slice(0, 1000);
}

/* --------------------------- Prometheus --------------------------- */

export interface MetricSample {
  readonly name: string;
  readonly help: string;
  readonly type: "counter" | "gauge" | "histogram";
  readonly labels?: Readonly<Record<string, string>>;
  readonly value: number;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

/** Render samples in Prometheus text exposition format (0.0.4). */
export function renderPrometheus(samples: readonly MetricSample[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const sample of samples) {
    if (!seen.has(sample.name)) {
      seen.add(sample.name);
      lines.push(`# HELP ${sample.name} ${sample.help}`);
      lines.push(`# TYPE ${sample.name} ${sample.type}`);
    }
    const labels = sample.labels
      ? Object.entries(sample.labels)
          .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
          .join(",")
      : "";
    const value = Number.isFinite(sample.value) ? sample.value : 0;
    lines.push(
      labels ? `${sample.name}{${labels}} ${value}` : `${sample.name} ${value}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/* ----------------------------- Sentry ----------------------------- */

export interface SentryDsn {
  readonly publicKey: string;
  readonly host: string;
  readonly projectId: string;
  readonly envelopeUrl: string;
}

/** Parse a Sentry DSN; null when absent or malformed (honest status). */
export function parseSentryDsn(raw: string | undefined): SentryDsn | null {
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    const publicKey = url.username;
    const projectId = url.pathname.replace(/\//g, "");
    if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
    return {
      publicKey,
      host: url.host,
      projectId,
      envelopeUrl: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
    };
  } catch {
    return null;
  }
}

export interface ErrorReportInput {
  readonly errorName: string;
  readonly message: string;
  readonly stack?: string;
  readonly requestId?: string;
  readonly method?: string;
  readonly path?: string;
  readonly routePath?: string;
  readonly environment: string;
  readonly release?: string;
}

/**
 * Build a Sentry envelope (header line, item header, event payload).
 * A hand-rolled client is deliberate: SALDO needs exactly one operation
 * (capture exception) and the official SDK pulls a large dependency
 * tree with its own instrumentation opinions. The envelope format is
 * Sentry's documented ingestion protocol.
 */
export function buildSentryEnvelope(
  dsn: SentryDsn,
  input: ErrorReportInput,
  eventId: string,
  now: Date,
): string {
  const frames = (input.stack ?? "")
    .split("\n")
    .slice(1, 30)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ filename: scrubMessage(line) }));
  const event = {
    event_id: eventId,
    timestamp: now.toISOString(),
    platform: "node",
    level: "error",
    environment: input.environment,
    ...(input.release ? { release: input.release } : {}),
    exception: {
      values: [
        {
          type: input.errorName,
          value: scrubMessage(input.message),
          ...(frames.length > 0
            ? { stacktrace: { frames: [...frames].reverse() } }
            : {}),
        },
      ],
    },
    tags: scrubForMonitoring({
      requestId: input.requestId,
      method: input.method,
      routePath: input.routePath,
    }) as Record<string, unknown>,
    request: input.path
      ? { method: input.method ?? "GET", url: scrubMessage(input.path) }
      : undefined,
  };
  const payload = JSON.stringify(event);
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: now.toISOString(),
    dsn: `https://${dsn.publicKey}@${dsn.host}/${dsn.projectId}`,
  });
  const itemHeader = JSON.stringify({
    type: "event",
    length: new TextEncoder().encode(payload).length,
    content_type: "application/json",
  });
  return `${header}\n${itemHeader}\n${payload}\n`;
}

/** Deterministic sampling: keep `rate` fraction by event id hash. */
export function shouldSample(eventId: string, rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  let hash = 0;
  for (const char of eventId) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash % 10_000 < rate * 10_000;
}

/* ----------------------------- Alerts ----------------------------- */

export type AlertKind =
  | "job-failed"
  | "backup-stale"
  | "health-degraded"
  | "operator-dead-letter"
  | "autonomy-suspended"
  | "test";

export interface AlertInput {
  readonly kind: AlertKind;
  /** Stable identity for deduplication, e.g. "job-failed:backup". */
  readonly dedupeKey: string;
  readonly title: string;
  readonly detail: string;
  readonly severity: "warning" | "critical";
}

export const ALERT_COOLDOWN_MINUTES = 60;

/**
 * Cooldown decision: suppress when the same dedupe key was alerted
 * within the cooldown window. Pure so the policy is unit-testable;
 * persistence of last-sent lives in alert_events.
 */
export function alertSuppressed(input: {
  lastSentAt: Date | null;
  now: Date;
  cooldownMinutes?: number;
}): boolean {
  if (!input.lastSentAt) return false;
  const cooldownMs =
    (input.cooldownMinutes ?? ALERT_COOLDOWN_MINUTES) * 60_000;
  return input.now.getTime() - input.lastSentAt.getTime() < cooldownMs;
}
