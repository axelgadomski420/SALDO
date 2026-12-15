import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  alertSuppressed,
  buildSentryEnvelope,
  parseSentryDsn,
  renderPrometheus,
  scrubMessage,
  shouldSample,
  type AlertInput,
  type MetricSample,
} from "@/domain/monitoring";
import { phraseFor, translatePhrase } from "@/domain/phrase";
import { smtpConfig } from "@/server/briefing/email";
import { logEvent } from "@/server/logger";
import { registrySnapshot } from "./registry.ts";
import { sendPushToPlatformAdmins } from "@/server/push/service";
import { d1BackendSelected } from "@/server/db";

/**
 * Monitoring transport (P0-7): Sentry-compatible error reporting,
 * generic webhook + e-mail alerts with dedupe/cooldown persisted in
 * alert_events, and Prometheus metrics collection.
 *
 * Every channel reports an honest status: without SENTRY_DSN /
 * ALERT_WEBHOOK_URL / SMTP+ALERT_EMAIL_TO the channel is
 * "not_configured", never silently pretended. Delivery failures are
 * recorded and logged, and never throw into the caller — monitoring
 * must not break the product it watches.
 */

export interface MonitoringStatus {
  readonly sentry: "configured" | "not_configured" | "invalid_dsn";
  readonly alertWebhook: "configured" | "not_configured";
  readonly alertEmail: "configured" | "not_configured";
  readonly metricsToken: "configured" | "not_configured";
}

export function monitoringStatus(
  env: NodeJS.ProcessEnv = process.env,
): MonitoringStatus {
  const dsnRaw = env.SENTRY_DSN?.trim();
  return {
    sentry: !dsnRaw
      ? "not_configured"
      : parseSentryDsn(dsnRaw)
        ? "configured"
        : "invalid_dsn",
    alertWebhook: env.ALERT_WEBHOOK_URL?.trim()
      ? "configured"
      : "not_configured",
    alertEmail:
      smtpConfig(env) && env.ALERT_EMAIL_TO?.trim()
        ? "configured"
        : "not_configured",
    metricsToken: env.METRICS_TOKEN?.trim() ? "configured" : "not_configured",
  };
}

/* ------------------------- error reporting ------------------------ */

export async function captureError(input: {
  error: unknown;
  requestId?: string;
  method?: string;
  path?: string;
  routePath?: string;
}): Promise<"sent" | "not_configured" | "sampled_out" | "failed"> {
  const dsn = parseSentryDsn(process.env.SENTRY_DSN);
  if (!dsn) return "not_configured";
  const eventId = randomUUID().replace(/-/g, "");
  const rateRaw = Number(process.env.SENTRY_SAMPLE_RATE ?? "1");
  const rate = Number.isFinite(rateRaw)
    ? Math.min(1, Math.max(0, rateRaw))
    : 1;
  if (!shouldSample(eventId, rate)) return "sampled_out";
  const error =
    input.error instanceof Error ? input.error : new Error(String(input.error));
  const envelope = buildSentryEnvelope(
    dsn,
    {
      errorName: error.name,
      message: error.message,
      stack: error.stack,
      requestId: input.requestId,
      method: input.method,
      path: input.path,
      routePath: input.routePath,
      environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? "development",
      release: process.env.SENTRY_RELEASE || undefined,
    },
    eventId,
    new Date(),
  );
  try {
    const response = await fetch(dsn.envelopeUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth":
          `Sentry sentry_version=7, sentry_client=saldo/1.0, ` +
          `sentry_key=${dsn.publicKey}`,
      },
      body: envelope,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      logEvent("warn", "sentry_delivery_failed", { status: response.status });
      return "failed";
    }
    return "sent";
  } catch {
    logEvent("warn", "sentry_delivery_failed", { status: 0 });
    return "failed";
  }
}

/* ------------------------------ alerts ---------------------------- */

export type ChannelStatus = "sent" | "failed" | "not_configured" | "suppressed";

export interface AlertResult {
  readonly suppressed: boolean;
  readonly channels: Readonly<Record<string, ChannelStatus>>;
}

async function sendWebhookAlert(alert: AlertInput): Promise<ChannelStatus> {
  const url = process.env.ALERT_WEBHOOK_URL?.trim();
  if (!url) return "not_configured";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service: "saldo",
        kind: alert.kind,
        severity: alert.severity,
        title: alert.title,
        detail: scrubMessage(alert.detail),
        dedupeKey: alert.dedupeKey,
        at: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/** Platform alert language (SALDO_ALERT_LANGUAGE=en for English alerts). */
export function alertLanguage(env: NodeJS.ProcessEnv = process.env): "pl" | "en" {
  return env.SALDO_ALERT_LANGUAGE?.trim().toLowerCase() === "en" ? "en" : "pl";
}

function localizedAlert(alert: AlertInput): AlertInput {
  const language = alertLanguage();
  if (language === "pl") return alert;
  return {
    ...alert,
    title: translatePhrase(language, alert.title),
    detail: translatePhrase(language, alert.detail),
  };
}

async function sendEmailAlert(alert: AlertInput): Promise<ChannelStatus> {
  const to = process.env.ALERT_EMAIL_TO?.trim();
  const config = smtpConfig();
  if (!to || !config) return "not_configured";
  try {
    const nodemailer = (await import("nodemailer")).default;
    const transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth:
        config.user && config.pass
          ? { user: config.user, pass: config.pass }
          : undefined,
    });
    await transport.sendMail({
      from: config.from,
      to: to.split(",").map((entry) => entry.trim()).filter(Boolean),
      subject: `[SALDO ${alert.severity}] ${alert.title}`,
      text: `${alert.detail}\n\n${phraseFor(alertLanguage(), "Rodzaj: {0}", alert.kind)}\n${phraseFor(alertLanguage(), "Klucz: {0}", alert.dedupeKey)}\n${phraseFor(alertLanguage(), "Czas: {0}", new Date().toISOString())}`,
    });
    return "sent";
  } catch {
    return "failed";
  }
}

/**
 * Raise an alert with dedupe/cooldown. The event is always persisted
 * (including suppressed ones) so /settings/system shows the truth.
 * Test alerts bypass cooldown.
 */
export async function raiseAlert(
  pool: Pool,
  alert: AlertInput,
  now: Date = new Date(),
): Promise<AlertResult> {
  alert = localizedAlert(alert);
  let suppressed = false;
  if (alert.kind !== "test") {
    const { rows } = await pool.query(
      `select max(created_at) as last_sent from alert_events
        where dedupe_key = $1 and suppressed = false`,
      [alert.dedupeKey],
    );
    const last = (rows[0] as { last_sent: string | Date | null }).last_sent;
    suppressed = alertSuppressed({
      lastSentAt: last ? new Date(last) : null,
      now,
    });
  }
  const channels: Record<string, ChannelStatus> = suppressed
    ? { webhook: "suppressed", email: "suppressed" }
    : {
        webhook: await sendWebhookAlert(alert),
        email: await sendEmailAlert(alert),
      };
  await pool.query(
    `insert into alert_events
       (kind, dedupe_key, severity, title, detail, channels, suppressed)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      alert.kind,
      alert.dedupeKey,
      alert.severity,
      alert.title,
      scrubMessage(alert.detail),
      JSON.stringify(channels),
      suppressed,
    ],
  );
  if (!suppressed && alert.severity === "critical") {
    // Critical platform alerts also go to platform admins' devices
    // (Web Push, only where they consented). Best-effort by design.
    await sendPushToPlatformAdmins(pool, {
      title: alert.title,
      body: scrubMessage(alert.detail).slice(0, 240),
      url: "/settings/system",
      tag: `saldo-alert-${alert.dedupeKey}`,
      urgency: "high",
    }).catch(() => undefined);
  }
  logEvent(suppressed ? "info" : "warn", "alert_raised", {
    kind: alert.kind,
    severity: alert.severity,
    suppressed,
    webhook: channels.webhook,
    email: channels.email,
  });
  return { suppressed, channels };
}

/* ----------------------------- metrics ---------------------------- */

export async function collectMetrics(pool: Pool | null): Promise<string> {
  const samples: MetricSample[] = [];
  const snapshot = registrySnapshot();
  for (const request of snapshot.requests) {
    samples.push({
      name: "saldo_http_requests_total",
      help: "HTTP requests handled by this instance",
      type: "counter",
      labels: { method: request.method, status_class: request.statusClass },
      value: request.count,
    });
  }
  for (const error of snapshot.errors) {
    samples.push({
      name: "saldo_http_errors_total",
      help: "Unhandled request errors by route",
      type: "counter",
      labels: { route: error.route },
      value: error.count,
    });
  }
  for (const bucket of snapshot.durationBuckets) {
    samples.push({
      name: "saldo_http_request_duration_seconds_bucket",
      help: "HTTP request duration histogram (middleware-observed)",
      type: "histogram",
      labels: { le: bucket.le },
      value: bucket.count,
    });
  }
  samples.push(
    {
      name: "saldo_http_request_duration_seconds_bucket",
      help: "HTTP request duration histogram (middleware-observed)",
      type: "histogram",
      labels: { le: "+Inf" },
      value: snapshot.durationCount,
    },
    {
      name: "saldo_http_request_duration_seconds_sum",
      help: "Sum of HTTP request durations",
      type: "histogram",
      value: snapshot.durationSumSeconds,
    },
    {
      name: "saldo_http_request_duration_seconds_count",
      help: "Count of HTTP request durations",
      type: "histogram",
      value: snapshot.durationCount,
    },
    {
      name: "saldo_process_uptime_seconds",
      help: "Process uptime",
      type: "gauge",
      value: snapshot.uptimeSeconds,
    },
    {
      name: "saldo_process_memory_rss_bytes",
      help: "Process resident set size",
      type: "gauge",
      value: process.memoryUsage().rss,
    },
  );

  if (!pool) {
    samples.push({
      name: "saldo_database_up",
      help: "Database configured and reachable (1) or not (0)",
      type: "gauge",
      value: 0,
    });
    return renderPrometheus(samples);
  }

  try {
    // pg_stat_activity istnieje tylko na PostgreSQL; na D1 metryka
    // połączeń nie ma odpowiednika — jawne null (konsument liczy 0),
    // zamiast zapytania, które na D1 by się wysypało (port D1).
    const dbConnectionsSql = d1BackendSelected()
      ? "null"
      : `(select count(*) from pg_stat_activity
           where datname = current_database())`;
    const { rows } = await pool.query(
      `select
         (${dbConnectionsSql}) as db_connections,
         (select max(finished_at) from backup_runs where status = 'done')
           as last_backup_at,
         (select count(*) from operator_tasks where status = 'queued')
           as operator_queued,
         (select count(*) from operator_tasks where status = 'failed')
           as operator_failed,
         (select count(*) from operator_tasks where status = 'blocked')
           as operator_blocked,
         (select max(created_at) from job_runs) as last_job_run_at`,
    );
    const row = rows[0] as Record<string, unknown>;
    const lastBackup = row.last_backup_at
      ? new Date(row.last_backup_at as string).getTime()
      : null;
    const lastJobRun = row.last_job_run_at
      ? new Date(row.last_job_run_at as string).getTime()
      : null;
    samples.push(
      {
        name: "saldo_database_up",
        help: "Database configured and reachable (1) or not (0)",
        type: "gauge",
        value: 1,
      },
      {
        name: "saldo_database_connections",
        help: "Open connections to this database",
        type: "gauge",
        value: Number(row.db_connections ?? 0),
      },
      {
        name: "saldo_backup_age_seconds",
        help: "Seconds since last successful backup (-1 = never)",
        type: "gauge",
        value:
          lastBackup === null ? -1 : Math.max(0, (Date.now() - lastBackup) / 1000),
      },
      {
        name: "saldo_operator_tasks",
        help: "OPERATOR tasks by status",
        type: "gauge",
        labels: { status: "queued" },
        value: Number(row.operator_queued ?? 0),
      },
      {
        name: "saldo_operator_tasks",
        help: "OPERATOR tasks by status",
        type: "gauge",
        labels: { status: "failed" },
        value: Number(row.operator_failed ?? 0),
      },
      {
        name: "saldo_operator_tasks",
        help: "OPERATOR tasks by status",
        type: "gauge",
        labels: { status: "blocked" },
        value: Number(row.operator_blocked ?? 0),
      },
      {
        name: "saldo_scheduler_last_run_age_seconds",
        help: "Seconds since last scheduler job run (-1 = never)",
        type: "gauge",
        value:
          lastJobRun === null ? -1 : Math.max(0, (Date.now() - lastJobRun) / 1000),
      },
    );

    const { rows: jobRows } = await pool.query(
      `select job_id, status, count(*) as runs,
              coalesce(avg(duration_ms), 0) as avg_duration_ms
         from job_runs
        where created_at > now() - interval '7 days'
        group by job_id, status`,
    );
    for (const jobRow of jobRows as Record<string, unknown>[]) {
      samples.push({
        name: "saldo_scheduler_job_runs_total",
        help: "Scheduler job runs in the last 7 days by job and status",
        type: "counter",
        labels: {
          job: String(jobRow.job_id),
          status: String(jobRow.status),
        },
        value: Number(jobRow.runs ?? 0),
      });
      samples.push({
        name: "saldo_scheduler_job_duration_ms_avg",
        help: "Average scheduler job duration in the last 7 days",
        type: "gauge",
        labels: {
          job: String(jobRow.job_id),
          status: String(jobRow.status),
        },
        value: Number(jobRow.avg_duration_ms ?? 0),
      });
    }
  } catch (error) {
    logEvent("warn", "metrics_collection_failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    samples.push({
      name: "saldo_database_up",
      help: "Database configured and reachable (1) or not (0)",
      type: "gauge",
      value: 0,
    });
  }
  return renderPrometheus(samples);
}
