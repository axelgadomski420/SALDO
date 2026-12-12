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
