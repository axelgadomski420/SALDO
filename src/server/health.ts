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
      latencyMs: null,
    };
  }
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = (async () => {
      await pool.query("select 1");
      const { rows } = await pool.query(
        `select case when to_regclass('public.schema_migrations') is null
           then null
           else (select max(version) from schema_migrations)
         end as version`,
      );
      return (rows[0] as { version: number | null }).version;
    })();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("health_timeout")),
        timeoutMs,
      );
    });
    const migrationVersion = await Promise.race([query, timeout]);
    return {
      status: "ok",
      database: "ok",
      migrationVersion,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    const timedOut =
      error instanceof Error && error.message === "health_timeout";
    return {
      status: "degraded",
      database: timedOut ? "timeout" : "unreachable",
      migrationVersion: null,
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
  readonly latencyMs: number | null;
  readonly components: {
    readonly database: ComponentHealth;
    readonly migrations: ComponentHealth;
    readonly storage: ComponentHealth;
    readonly scheduler: ComponentHealth;
    readonly backup: ComponentHealth;
  };
}

/** Expected schema version shipped with this build. */
export const EXPECTED_MIGRATION_VERSION = 10;

/** Scheduler is stale when no job run was recorded for this long. */
export const SCHEDULER_STALE_MINUTES = 20;
/** Backup is stale past this age (matches the briefing alert limit). */
export const BACKUP_STALE_HOURS = 26;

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
  }

  const migrations: ComponentHealth =
    db.migrationVersion === null
      ? { status: "degraded", detail: "wersja migracji nieznana" }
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
    latencyMs: db.latencyMs,
    components,
  };
}
