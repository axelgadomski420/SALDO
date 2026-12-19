import type { Pool } from "pg";

/**
 * Readiness probe logic: SELECT 1 with a hard timeout plus the applied
 * schema migration version. Kept separate from the route so it is unit
 * testable with a fake pool.
 */
export interface HealthReport {
  readonly status: "ok" | "degraded";
  readonly database: "ok" | "not_configured" | "unreachable" | "timeout";
  readonly migrationVersion: number | null;
  /**
   * Which migration ledger produced migrationVersion: PostgreSQL
   * `schema_migrations` ("pg") or the D1 ledger `saldo_d1_migrations`
   * ("d1"). The two scales are NOT comparable — the D1 baseline is a
   * generated snapshot of the PG schema, versioned separately in db/d1.
   */
  readonly migrationScale: "pg" | "d1" | null;
  readonly latencyMs: number | null;
}

export async function checkDatabaseHealth(
  pool: Pool | null,
  timeoutMs = 2000,
): Promise<HealthReport> {
  if (!pool) {
    return {
      status: "degraded",
      database: "not_configured",
      migrationVersion: null,
      migrationScale: null,
      latencyMs: null,
    };
  }
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = (async (): Promise<{
      version: number | null;
      scale: "pg" | "d1" | null;
    }> => {
      await pool.query("select 1");
      // The version probe must never poison the reachability result:
      // `select 1` above is the reachability test. The PG ledger query
      // uses to_regclass, which does not exist on D1 (SQLite) — before
      // this fallback existed, a healthy D1 database was reported
      // "unreachable" on production (2026-12-15 deploy).
      try {
        const { rows } = await pool.query(
          `select case when to_regclass('public.schema_migrations') is null
             then null
             else (select max(version) from schema_migrations)
           end as version`,
        );
        return {
          version: (rows[0] as { version: number | null }).version,
          scale: "pg",
        };
      } catch {
        try {
          const { rows } = await pool.query(
            "select max(version) as version from saldo_d1_migrations",
          );
          return {
            version: (rows[0] as { version: number | null }).version,
            scale: "d1",
          };
        } catch {
          return { version: null, scale: null };
        }
      }
    })();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("health_timeout")),
        timeoutMs,
      );
    });
    const probe = await Promise.race([query, timeout]);
    return {
      status: "ok",
      database: "ok",
      migrationVersion: probe.version,
      migrationScale: probe.scale,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    const timedOut =
      error instanceof Error && error.message === "health_timeout";
    return {
      status: "degraded",
      database: timedOut ? "timeout" : "unreachable",
      migrationVersion: null,
      migrationScale: null,
      latencyMs: Date.now() - started,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* --------------------- component readiness (P0-7) ------------------ */

export type ComponentStatus = "ok" | "degraded" | "down";

export interface ComponentHealth {
  readonly status: ComponentStatus;
  readonly detail: string;
}

export interface ReadinessReport {
  readonly status: "ok" | "degraded" | "down";
  readonly database: HealthReport["database"];
  readonly migrationVersion: number | null;
  readonly migrationScale: HealthReport["migrationScale"];
  readonly latencyMs: number | null;
  readonly components: {
    readonly database: ComponentHealth;
    readonly migrations: ComponentHealth;
    readonly storage: ComponentHealth;
    readonly scheduler: ComponentHealth;
    readonly backup: ComponentHealth;
    /** Etap E: OPERATOR queue depth / oldest queued age / stuck runs. */
    readonly queue: ComponentHealth;
    /** Etap E: proactive detection freshness (detection_events). */
    readonly detection: ComponentHealth;
  };
}

/** Expected schema version shipped with this build. */
export const EXPECTED_MIGRATION_VERSION = 59;

/** Expected D1 ledger version (db/d1) shipped with this build. */
export const EXPECTED_D1_MIGRATION_VERSION = 2;

/** Scheduler is stale when no job run was recorded for this long. */
export const SCHEDULER_STALE_MINUTES = 20;
/** Backup is stale past this age (matches the briefing alert limit). */
export const BACKUP_STALE_HOURS = 26;
/** Oldest queued OPERATOR task older than this degrades the queue. */
export const QUEUE_OLDEST_QUEUED_MINUTES = 30;
/** A task 'running' longer than this is considered stuck. */
export const QUEUE_RUNNING_STUCK_MINUTES = 30;
/** Proactive detection runs every 15 min; no event for this long degrades. */
export const DETECTION_STALE_MINUTES = 60;

/**
 * Full readiness: database, migration version vs this build, document
 * storage configuration, scheduler liveness (last recorded job run)
 * and backup age. No secrets, no client data — statuses and ages only.
 * "down" is reserved for the database; other components degrade.
 */
export async function checkReadiness(
  pool: Pool | null,
  now: Date = new Date(),
): Promise<ReadinessReport> {
  const db = await checkDatabaseHealth(pool);
  const storageBackend = (process.env.STORAGE_BACKEND ?? "local")
    .trim()
    .toLowerCase();
  const storage: ComponentHealth =
    storageBackend === "local"
      ? { status: "ok", detail: "magazyn lokalny (dev/staging)" }
      : storageBackend === "s3"
        ? process.env.S3_BUCKET?.trim()
          ? { status: "ok", detail: "magazyn S3 skonfigurowany" }
          : { status: "down", detail: "STORAGE_BACKEND=s3 bez S3_BUCKET" }
        : {
            status: "down",
            detail: `nieznany STORAGE_BACKEND „${storageBackend}”`,
          };

  let scheduler: ComponentHealth = {
    status: "degraded",
    detail: "brak przebiegów schedulera (dispatcher nie był jeszcze wywołany)",
  };
  let backup: ComponentHealth = {
    status: "degraded",
    detail: "brak udanej kopii zapasowej",
  };
  let queue: ComponentHealth = {
    status: "degraded",
    detail: "stan kolejki OPERATORA nieznany",
  };
  let detection: ComponentHealth = {
    status: "degraded",
    detail: "brak wykryć proaktywnych (detekcja nie była jeszcze uruchomiona)",
  };
  if (pool && db.database === "ok") {
    try {
      const { rows } = await pool.query(
        `select
           (select max(created_at) from job_runs) as last_job_run,
           (select max(finished_at) from backup_runs where status = 'done')
             as last_backup`,
      );
      const row = rows[0] as {
        last_job_run: string | Date | null;
        last_backup: string | Date | null;
      };
      if (row.last_job_run) {
        const ageMinutes =
          (now.getTime() - new Date(row.last_job_run).getTime()) / 60_000;
        scheduler =
          ageMinutes <= SCHEDULER_STALE_MINUTES
            ? {
                status: "ok",
                detail: `ostatni przebieg ${Math.floor(ageMinutes)} min temu`,
              }
            : {
                status: "degraded",
                detail: `ostatni przebieg ${Math.floor(ageMinutes)} min temu (limit ${SCHEDULER_STALE_MINUTES} min) — sprawdź zewnętrzny scheduler/worker`,
              };
      }
      if (row.last_backup) {
        const ageHours =
          (now.getTime() - new Date(row.last_backup).getTime()) / 3_600_000;
        backup =
          ageHours <= BACKUP_STALE_HOURS
            ? {
                status: "ok",
                detail: `ostatnia kopia ${Math.floor(ageHours)} h temu`,
              }
            : {
                status: "degraded",
                detail: `ostatnia kopia ${Math.floor(ageHours)} h temu (limit ${BACKUP_STALE_HOURS} h)`,
              };
      }
    } catch {
      scheduler = { status: "degraded", detail: "nie udało się odczytać stanu schedulera" };
      backup = { status: "degraded", detail: "nie udało się odczytać stanu backupów" };
    }
    // Etap E components are read separately: before migration 0041 the
    // detection_events table does not exist, and that must degrade only
    // the detection component, not mask scheduler/backup state.
    try {
      const { rows } = await pool.query(
        `select
           count(*) filter (where status = 'queued') as queued,
           count(*) filter (where status = 'running') as running,
           count(*) filter (
             where status = 'running'
               and claimed_at is not null
               and claimed_at < $1::timestamptz
                     - ($2 || ' minutes')::interval
           ) as stuck_running,
           min(created_at) filter (
             where status = 'queued' and scheduled_for <= $1::timestamptz
           ) as oldest_queued_at
           from operator_tasks`,
        [now.toISOString(), String(QUEUE_RUNNING_STUCK_MINUTES)],
      );
      const row = rows[0] as {
        queued: string;
        running: string;
        stuck_running: string;
        oldest_queued_at: string | Date | null;
      };
      const queued = Number(row.queued);
      const running = Number(row.running);
      const stuck = Number(row.stuck_running);
      const oldestAgeMinutes = row.oldest_queued_at
        ? (now.getTime() - new Date(row.oldest_queued_at).getTime()) / 60_000
        : null;
      const base = `oczekujące ${queued}, w trakcie ${running}` +
        (oldestAgeMinutes === null
          ? ""
          : `, najstarsze oczekujące ${Math.floor(oldestAgeMinutes)} min`);
      queue =
        stuck > 0
          ? {
              status: "degraded",
              detail: `${base}; ${stuck} zadań w stanie running ponad ${QUEUE_RUNNING_STUCK_MINUTES} min (zawieszone?)`,
            }
          : oldestAgeMinutes !== null &&
              oldestAgeMinutes > QUEUE_OLDEST_QUEUED_MINUTES
            ? {
                status: "degraded",
                detail: `${base} (limit ${QUEUE_OLDEST_QUEUED_MINUTES} min) — sprawdź worker/backpressure OPERATORA`,
              }
            : { status: "ok", detail: base };
    } catch {
      queue = {
        status: "degraded",
        detail: "nie udało się odczytać stanu kolejki OPERATORA",
      };
    }
    try {
      const { rows } = await pool.query(
        `select max(detected_at) as last_detection,
                (select max(coalesce(finished_at, created_at))
                   from job_runs
                  where job_id = 'proactive-detection' and status = 'done')
                  as last_detection_run
           from detection_events`,
      );
      const row = rows[0] as {
        last_detection: string | Date | null;
        last_detection_run?: string | Date | null;
      };
      const last = row.last_detection;
      if (last) {
        const ageMinutes =
          (now.getTime() - new Date(last).getTime()) / 60_000;
        detection =
          ageMinutes <= DETECTION_STALE_MINUTES
            ? {
                status: "ok",
                detail: `ostatnie wykrycie ${Math.floor(ageMinutes)} min temu`,
              }
            : {
                status: "degraded",
                detail: `ostatnie wykrycie ${Math.floor(ageMinutes)} min temu (limit ${DETECTION_STALE_MINUTES} min) — sprawdź job proactive-detection`,
              };
      } else if (row.last_detection_run) {
        // Detekcja przebiegła (job_runs: proactive-detection/done), ale
        // nie znalazła żadnych sygnałów — np. brak organizacji albo
        // brak terminów/umów do wykrycia. To NIE jest „nigdy nie
        // uruchomiona": brak zdarzeń jest uczciwym wynikiem pustego
        // przebiegu, a świeżość mierzymy czasem tego przebiegu.
        const ageMinutes =
          (now.getTime() - new Date(row.last_detection_run).getTime()) /
          60_000;
        detection =
          ageMinutes <= DETECTION_STALE_MINUTES
            ? {
                status: "ok",
                detail: `detekcja działa, brak sygnałów (ostatni przebieg ${Math.floor(ageMinutes)} min temu, 0 wykryć)`,
              }
            : {
                status: "degraded",
                detail: `brak wykryć; ostatni przebieg detekcji ${Math.floor(ageMinutes)} min temu (limit ${DETECTION_STALE_MINUTES} min) — sprawdź job proactive-detection`,
              };
      }
    } catch {
      detection = {
        status: "degraded",
        detail:
          "tabela detection_events niedostępna (migracja 0041 niezaaplikowana?)",
      };
    }
  }

  const migrations: ComponentHealth =
    db.migrationVersion === null
      ? { status: "degraded", detail: "wersja migracji nieznana" }
      : db.migrationScale === "d1"
        ? db.migrationVersion >= EXPECTED_D1_MIGRATION_VERSION
          ? { status: "ok", detail: `schemat D1 v${db.migrationVersion}` }
          : {
              status: "degraded",
              detail: `schemat D1 v${db.migrationVersion}, build oczekuje D1 v${EXPECTED_D1_MIGRATION_VERSION} — zastosuj migracje z db/d1`,
            }
        : db.migrationVersion >= EXPECTED_MIGRATION_VERSION
          ? { status: "ok", detail: `schemat v${db.migrationVersion}` }
          : {
              status: "degraded",
              detail: `schemat v${db.migrationVersion}, build oczekuje v${EXPECTED_MIGRATION_VERSION} — uruchom db:migrate`,
            };

  const components = {
    database: {
      status: (db.database === "ok" ? "ok" : "down") as ComponentStatus,
      detail:
        db.database === "ok"
          ? `odpowiada (${db.latencyMs ?? "?"} ms)`
          : db.database,
    },
    migrations,
    storage,
    scheduler,
    backup,
    queue,
    detection,
  };
  const status =
    components.database.status === "down" || storage.status === "down"
      ? "down"
      : Object.values(components).some((c) => c.status !== "ok")
        ? "degraded"
        : "ok";
  return {
    status,
    database: db.database,
    migrationVersion: db.migrationVersion,
    migrationScale: db.migrationScale,
    latencyMs: db.latencyMs,
    components,
  };
}
