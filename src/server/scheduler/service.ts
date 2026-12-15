import type { Pool, PoolClient } from "pg";
import { scrubMessage } from "@/domain/monitoring";
import {
  SYSTEM_JOBS,
  dueSlots,
  nextSlotAfter,
  planDispatch,
  scheduleLabel,
  systemJob,
  type SystemJob,
} from "@/domain/scheduler";
import { evaluateForecasts } from "@/server/agents/experiences";
import { refreshCatalog } from "@/server/ai/service";
import { loadBackupAlert, runDatabaseBackup } from "@/server/backup/service";
import { runBriefingCron } from "@/server/briefing/service";
import { logEvent } from "@/server/logger";
import { captureError, monitoringStatus, raiseAlert } from "@/server/monitoring/service";
import { processOperatorTasks } from "@/server/operator/service";
import { reapStuckOperatorTasks } from "@/server/operator/reaper";
import { generateWeeklyValueReports } from "@/server/briefing/weeklyValue";
import { runRetentionCleanup } from "@/server/privacy/retention";
import { purgeDueDeletions } from "@/server/privacy/service";
import { runMonthlyReportsCron } from "@/server/reports/service";
import { processDueWebhookDeliveries } from "@/server/publicApi/service";
import { refreshAllBrainOrganizations } from "@/server/coreBrain/service";
import { coreBrainConfig } from "@/server/coreBrain/client";
import {
  runDigestCron,
  runEscalationCron,
} from "@/server/notifications/service";
import {
  prepareMonthClosePackage,
  previousPeriod,
  runOfficeChase,
  runReverification,
  runWatchChecks,
} from "@/server/mainstream/service";
import {
  runDelegatedAutonomy,
  runProactiveDetection,
} from "@/server/scaling/service";

/**
 * Unified scheduler dispatcher (P0-12). An external scheduler (hosting
 * cron, systemd timer, Vercel Cron) or scripts/worker.mjs pokes
 * POST /api/cron/dispatch every minute; this module decides which job
 * slots are due, claims them idempotently in job_runs under a per-job
 * advisory lock, executes handlers with timeouts, records outcomes and
 * raises alerts on failure.
 *
 * Handlers are the existing idempotent cron passes — the scheduler adds
 * timing, claiming and observability, not new business behavior. The
 * legacy /api/cron/* endpoints remain as compatible manual pokes.
 */

type JobHandler = (pool: Pool, now: Date) => Promise<Record<string, unknown>>;

async function firstOrganizationOwner(
  pool: Pool,
): Promise<{ organizationId: string; userId: string } | null> {
  const { rows } = await pool.query(
    `select m.organization_id, m.user_id
       from organization_members m
      where m.role = 'owner'
      order by m.created_at asc
      limit 1`,
  );
  const row = rows[0] as
    | { organization_id: string; user_id: string }
    | undefined;
  return row
    ? { organizationId: row.organization_id, userId: row.user_id }
    : null;
}

const HANDLERS: Record<string, JobHandler> = {
  "operator-due": async (pool, now) => {
    const result = await processOperatorTasks(pool, { limit: 50, now });
    return { ...result, tasks: result.tasks.length };
  },
  briefings: async (pool, now) => {
    const result = await runBriefingCron(pool, now);
    if (result.errors.length > 0) {
      throw new Error(
        `Briefingi: ${result.errors.length} błędów organizacji (${result.errors[0]})`,
      );
    }
    return { generated: result.generated.length, skipped: result.skipped };
  },
  "monthly-reports": async (pool, now) => {
    const result = await runMonthlyReportsCron(pool, now);
    if (result.failed > 0) {
      throw new Error(
        `Raporty miesięczne: ${result.failed} organizacji z błędem.`,
      );
    }
    return {
      period: result.period.label,
      organizations: result.organizations,
      created: result.created,
      skipped: result.skipped,
    };
  },
  backup: async (pool) => {
    const result = await runDatabaseBackup({ pool, trigger: "scheduler" });
    return { ...result };
  },
  "privacy-purge": async (pool, now) => {
    const result = await purgeDueDeletions(pool, { now });
    if (result.failed > 0) {
      throw new Error(`Purge RODO: ${result.failed} żądań z błędem.`);
    }
    return {
      processed: result.processed,
      completed: result.completed,
      completedWithLegalHold: result.completedWithLegalHold,
      expiredExportsCleaned: result.expiredExportsCleaned,
    };
  },
  "forecast-evaluation": async (pool) => {
    const { rows } = await pool.query(
      `select o.id as organization_id,
              (select m.user_id from organization_members m
                where m.organization_id = o.id and m.role = 'owner'
                order by m.created_at asc limit 1) as owner_id
         from organizations o`,
    );
    let evaluated = 0;
    let organizations = 0;
    for (const row of rows as {
      organization_id: string;
      owner_id: string | null;
    }[]) {
      if (!row.owner_id) continue;
      const result = await evaluateForecasts(pool, {
        organizationId: row.organization_id,
        actorUserId: row.owner_id,
      });
      evaluated += result.evaluated;
      organizations += 1;
    }
    return { organizations, evaluated };
  },
  "webhook-deliveries": async (pool) => {
    const result = await processDueWebhookDeliveries(pool);
    return { ...result };
  },
  "ai-catalog-refresh": async (pool) => {
    const anchor = await firstOrganizationOwner(pool);
    if (!anchor) return { skipped: "brak organizacji" };
    const result = await refreshCatalog(
      pool,
      anchor.organizationId,
      anchor.userId,
    );
    return { models: result.models, fetchedAt: result.fetchedAt };
  },
  // Etap E: detection writes deduped detection_events + notifications;
  // delegated autonomy only queues PCAFE execution inside mandates.
  "proactive-detection": async (pool, now) => {
    const result = await runProactiveDetection(pool, now);
    return { ...result };
  },
  "task-reaper": async (pool, now) => {
    const result = await reapStuckOperatorTasks(pool, now);
    return { ...result };
  },
  "retention-cleanup": async (pool) => {
    const result = await runRetentionCleanup(pool, {
      mode: "execute",
      initiatedBy: null,
      trigger: "scheduler",
    });
    return {
      runId: result.runId,
      deleted: result.results.reduce((a, r) => a + r.deleted, 0),
      categories: result.results.length,
    };
  },
  "weekly-value-report": async (pool, now) => {
    const result = await generateWeeklyValueReports(pool, now);
    return { ...result };
  },
  // Mainstream automation (0053): KRS change monitoring — alerts only
  // from diffs of real extracts; failures record watch errors.
  "counterparty-watch": async (pool) => {
    const result = await runWatchChecks(pool);
    return { ...result };
  },
  // Monthly re-verification: organizations already verified in the
  // current period are skipped (the run row is the evidence).
  "registry-reverification": async (pool, now) => {
    const period = now.toISOString().slice(0, 7);
    const { rows } = await pool.query(
      `select o.id from organizations o
        where o.deleted_at is null
          and not exists (
            select 1 from reverification_runs r
             where r.organization_id = o.id and r.period = $1
          )`,
      [period],
    );
    let verified = 0;
    let alerts = 0;
    for (const row of rows as { id: string }[]) {
      const run = await runReverification(pool, row.id, null, "scheduler")
        .catch(() => null);
      if (run) {
        verified += 1;
        alerts += run.alertsCount;
      }
    }
    return { period, organizations: verified, alerts };
  },
  // Month-close packages for the previous month, prepared only —
  // approval (and the actual close) stays with a human.
  "month-close-prepare": async (pool, now) => {
    const period = previousPeriod(now);
    const { rows } = await pool.query(
      `select o.id from organizations o
        where o.deleted_at is null
          and not exists (
            select 1 from month_close_packages p
             where p.organization_id = o.id and p.period = $1
          )`,
      [period],
    );
    let prepared = 0;
    for (const row of rows as { id: string }[]) {
      const pack = await prepareMonthClosePackage(pool, row.id, null, period)
        .catch(() => null);
      if (pack) prepared += 1;
    }
    return { period, prepared };
  },
  "office-document-chase": async (pool, now) => {
    const result = await runOfficeChase(pool, now);
    return { ...result };
  },
  "delegated-autonomy": async (pool, now) => {
    const result = await runDelegatedAutonomy(pool, now);
    return { ...result };
  },
  "core-brain-sync": async (pool) => {
    const result = await refreshAllBrainOrganizations(pool);
    return { ...result };
  },
  "notification-digest": async (pool, now) => {
    const result = await runDigestCron(pool, now);
    return { ...result };
  },
  "escalation-watch": async (pool, now) => {
    const result = await runEscalationCron(pool, now);
    return { ...result };
  },
};

/** Optional jobs run only when their integration is configured. */
export function jobConfigured(job: SystemJob): boolean {
  if (job.id === "ai-catalog-refresh") {
    return Boolean(process.env.OPENROUTER_API_KEY?.trim());
  }
  if (job.id === "core-brain-sync") {
    return coreBrainConfig().configured;
  }
  return true;
}

export interface JobOutcome {
  readonly jobId: string;
  readonly action:
    | "ran"
    | "failed"
    | "skipped-missed"
    | "not-due"
    | "locked"
    | "disabled"
    | "duplicate";
  readonly slotAt: string | null;
  readonly skippedSlots: number;
  readonly durationMs: number | null;
  readonly error: string | null;
  readonly reason: string;
}

async function withJobLock<T>(
  pool: Pool,
  jobId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(
      "select pg_try_advisory_lock(hashtext($1)) as locked",
      [`saldo-job:${jobId}`],
    );
    if (!(rows[0] as { locked: boolean }).locked) return null;
    try {
      return await fn(client);
    } finally {
      await client
        .query("select pg_advisory_unlock(hashtext($1))", [
          `saldo-job:${jobId}`,
        ])
        .catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

async function executeSlot(
  pool: Pool,
  job: SystemJob,
  slotAt: Date,
  trigger: "dispatch" | "catch-up" | "manual",
  now: Date,
): Promise<JobOutcome> {
  const { rows } = await pool.query(
    `insert into job_runs (job_id, slot_at, status, trigger, started_at)
     values ($1, $2, 'running', $3, $4)
     on conflict (job_id, slot_at) do nothing
     returning id`,
    [job.id, slotAt.toISOString(), trigger, now.toISOString()],
  );
  const runId = (rows[0] as { id: string } | undefined)?.id;
  if (!runId) {
    return {
      jobId: job.id,
      action: "duplicate",
      slotAt: slotAt.toISOString(),
      skippedSlots: 0,
      durationMs: null,
      error: null,
      reason: "slot już obsłużony przez inny dispatcher (idempotencja)",
    };
  }
  const started = Date.now();
  const handler = HANDLERS[job.id];
  try {
    const result = await Promise.race([
      handler(pool, now),
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                `Zadanie ${job.id} przekroczyło limit ${job.timeoutSeconds} s.`,
              ),
            ),
          job.timeoutSeconds * 1000,
        ),
      ),
    ]);
    const durationMs = Date.now() - started;
    await pool.query(
      `update job_runs
          set status = 'done', finished_at = now(), duration_ms = $2,
              result = $3
        where id = $1`,
      [runId, durationMs, JSON.stringify(result)],
    );
    logEvent("info", "scheduler_job_done", {
      jobId: job.id,
      slotAt: slotAt.toISOString(),
      durationMs,
    });
    return {
      jobId: job.id,
      action: "ran",
      slotAt: slotAt.toISOString(),
      skippedSlots: 0,
      durationMs,
      error: null,
      reason: trigger === "manual" ? "uruchomienie ręczne" : "slot wykonany",
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    const message = scrubMessage(
      error instanceof Error ? error.message : "Nieznany błąd zadania.",
    );
    await pool.query(
      `update job_runs
          set status = 'failed', finished_at = now(), duration_ms = $2,
              error = $3
        where id = $1`,
      [runId, durationMs, message],
    );
    logEvent("error", "scheduler_job_failed", {
      jobId: job.id,
      slotAt: slotAt.toISOString(),
      durationMs,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    void captureError({ error, routePath: `scheduler/${job.id}` });
    await raiseAlert(pool, {
      kind: "job-failed",
      dedupeKey: `job-failed:${job.id}`,
      title: `Zadanie harmonogramu nie powiodło się: ${job.label}`,
      detail: message,
      severity: "critical",
    }).catch(() => undefined);
    return {
      jobId: job.id,
      action: "failed",
      slotAt: slotAt.toISOString(),
      skippedSlots: 0,
      durationMs,
      error: message,
      reason: "handler zwrócił błąd albo przekroczył limit czasu",
    };
  }
}

async function dispatchJob(
  pool: Pool,
  job: SystemJob,
  now: Date,
): Promise<JobOutcome> {
  if (!jobConfigured(job)) {
    return {
      jobId: job.id,
      action: "disabled",
      slotAt: null,
      skippedSlots: 0,
      durationMs: null,
      error: null,
      reason: "integracja opcjonalna nieskonfigurowana (brak klucza)",
    };
  }
  const outcome = await withJobLock(pool, job.id, async () => {
    // A previous dispatcher may have died mid-run: fail stale rows so
    // the slot history stays truthful and the job can move on.
    await pool.query(
      `update job_runs
          set status = 'failed', finished_at = now(),
              error = 'Przebieg porzucony (dispatcher przerwany); oznaczony jako failed przez kolejny dispatch.'
        where job_id = $1 and status = 'running'
          and started_at < $2::timestamptz - ($3 || ' seconds')::interval`,
      [job.id, now.toISOString(), String(job.timeoutSeconds + 120)],
    );
    const { rows } = await pool.query(
      `select max(slot_at) as last_slot from job_runs where job_id = $1`,
      [job.id],
    );
    const lastRaw = (rows[0] as { last_slot: string | Date | null }).last_slot;
    const last = lastRaw ? new Date(lastRaw) : null;
    const { slots } = dueSlots(job, last, now);
    const plan = planDispatch(job, slots, now);
    for (const skipped of plan.skippedSlots) {
      await pool.query(
        `insert into job_runs (job_id, slot_at, status, trigger, error)
         values ($1, $2, 'skipped', 'skipped', $3)
         on conflict (job_id, slot_at) do nothing`,
        [job.id, skipped.toISOString(), plan.reason],
      );
    }
    if (!plan.runSlot) {
      return {
        jobId: job.id,
        action: plan.skippedSlots.length > 0 ? "skipped-missed" : "not-due",
        slotAt: null,
        skippedSlots: plan.skippedSlots.length,
        durationMs: null,
        error: null,
        reason: plan.reason,
      } satisfies JobOutcome;
    }
    const late =
      now.getTime() - plan.runSlot.getTime() > 180_000 ? "catch-up" : "dispatch";
    const executed = await executeSlot(pool, job, plan.runSlot, late, now);
    return { ...executed, skippedSlots: plan.skippedSlots.length };
  });
  if (outcome === null) {
    return {
      jobId: job.id,
      action: "locked",
      slotAt: null,
      skippedSlots: 0,
      durationMs: null,
      error: null,
      reason: "inny dispatcher trzyma blokadę zadania",
    };
  }
  return outcome;
}

/** Post-dispatch operational checks that raise deduped alerts. */
async function operationalAlerts(pool: Pool, now: Date): Promise<void> {
  try {
    const backupAlert = await loadBackupAlert(pool, now);
    if (backupAlert) {
      await raiseAlert(
        pool,
        {
          kind: "backup-stale",
          dedupeKey: "backup-stale",
          title: "Kopia zapasowa wymaga uwagi",
          detail: backupAlert.text,
          severity: backupAlert.severity,
        },
        now,
      );
    }
    const { rows } = await pool.query(
      `select count(*) as failed from operator_tasks
        where status = 'failed' and updated_at > $1::timestamptz - interval '65 minutes'`,
      [now.toISOString()],
    );
    const failed = Number((rows[0] as { failed: string }).failed);
    if (failed > 0) {
      await raiseAlert(
        pool,
        {
          kind: "operator-dead-letter",
          dedupeKey: "operator-dead-letter",
          title: "Zadania OPERATORA w dead-letter",
          detail: `${failed} zadań OPERATORA zakończyło się statusem failed w ostatniej godzinie. Szczegóły: /operator.`,
          severity: "warning",
        },
        now,
      );
    }
  } catch (error) {
    logEvent("warn", "operational_alerts_failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

export interface DispatchResult {
  readonly dispatchedAt: string;
  readonly outcomes: readonly JobOutcome[];
}

/** One dispatcher pass over every registered job. */
export async function dispatchScheduler(
  pool: Pool,
  now: Date = new Date(),
): Promise<DispatchResult> {
  const outcomes: JobOutcome[] = [];
  for (const job of SYSTEM_JOBS) {
    outcomes.push(await dispatchJob(pool, job, now));
  }
  await operationalAlerts(pool, now);
  return { dispatchedAt: now.toISOString(), outcomes };
}

/** Manual run from /settings/system (platform admin only at the route). */
export async function runJobNow(
  pool: Pool,
  jobId: string,
  now: Date = new Date(),
): Promise<JobOutcome> {
  const job = systemJob(jobId);
  if (!job) throw new Error(`Nieznane zadanie „${jobId}”.`);
  if (!jobConfigured(job)) {
    return {
      jobId: job.id,
      action: "disabled",
      slotAt: null,
      skippedSlots: 0,
      durationMs: null,
      error: null,
      reason: "integracja opcjonalna nieskonfigurowana (brak klucza)",
    };
  }
  const outcome = await withJobLock(pool, job.id, () =>
    executeSlot(pool, job, now, "manual", now),
  );
  if (outcome === null) {
    return {
      jobId: job.id,
      action: "locked",
      slotAt: null,
      skippedSlots: 0,
      durationMs: null,
      error: null,
      reason: "zadanie jest właśnie wykonywane przez dispatcher",
    };
  }
  return outcome;
}

/* ------------------------------ status ----------------------------- */

export interface SchedulerStatus {
  readonly jobs: readonly {
    id: string;
    label: string;
    schedule: string;
    missedPolicy: string;
    timeoutSeconds: number;
    configured: boolean;
    nextSlotAt: string;
    lastRun: {
      slotAt: string;
      status: string;
      trigger: string;
      startedAt: string | null;
      finishedAt: string | null;
      durationMs: number | null;
      error: string | null;
    } | null;
  }[];
  readonly recentRuns: readonly Record<string, unknown>[];
  readonly recentAlerts: readonly Record<string, unknown>[];
  readonly lastDispatchAt: string | null;
  readonly monitoring: ReturnType<typeof monitoringStatus>;
}

export async function schedulerStatus(
  pool: Pool,
  now: Date = new Date(),
): Promise<SchedulerStatus> {
  const { rows: lastRuns } = await pool.query(
    // distinct on → row_number(): przenośne między PostgreSQL a D1
    // (port D1, docs/D1_PORT.md) — ostatni przebieg per zadanie.
    `select job_id, slot_at, status, trigger, started_at, finished_at,
            duration_ms, error
       from (select job_id, slot_at, status, trigger, started_at,
                    finished_at, duration_ms, error,
                    row_number() over (
                      partition by job_id order by slot_at desc) as rn
               from job_runs) latest
      where rn = 1
      order by job_id`,
  );
  const byJob = new Map(
    (lastRuns as Record<string, unknown>[]).map((row) => [
      String(row.job_id),
      row,
    ]),
  );
  const { rows: recentRuns } = await pool.query(
    `select job_id, slot_at, status, trigger, started_at, finished_at,
            duration_ms, error
       from job_runs order by created_at desc limit 30`,
  );
  const { rows: recentAlerts } = await pool.query(
    `select kind, dedupe_key, severity, title, detail, channels,
            suppressed, created_at
       from alert_events order by created_at desc limit 20`,
  );
  const { rows: dispatchRows } = await pool.query(
    `select max(created_at) as last_dispatch from job_runs`,
  );
  const lastDispatch = (
    dispatchRows[0] as { last_dispatch: string | Date | null }
  ).last_dispatch;
  return {
    jobs: SYSTEM_JOBS.map((job) => {
      const last = byJob.get(job.id);
      return {
        id: job.id,
        label: job.label,
        schedule: scheduleLabel(job),
        missedPolicy: job.missedPolicy,
        timeoutSeconds: job.timeoutSeconds,
        configured: jobConfigured(job),
        nextSlotAt: nextSlotAfter(job, now).toISOString(),
        lastRun: last
          ? {
              slotAt: new Date(last.slot_at as string).toISOString(),
              status: String(last.status),
              trigger: String(last.trigger),
              startedAt: last.started_at
                ? new Date(last.started_at as string).toISOString()
                : null,
              finishedAt: last.finished_at
                ? new Date(last.finished_at as string).toISOString()
                : null,
              durationMs:
                last.duration_ms === null ? null : Number(last.duration_ms),
              error: (last.error as string | null) ?? null,
            }
          : null,
      };
    }),
    recentRuns: recentRuns as Record<string, unknown>[],
    recentAlerts: recentAlerts as Record<string, unknown>[],
    lastDispatchAt: lastDispatch
      ? new Date(lastDispatch).toISOString()
      : null,
    monitoring: monitoringStatus(),
  };
}
