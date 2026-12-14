import { NextResponse } from "next/server";
import { verifyCronSecret } from "@/domain/briefing";
import { BackupError, runDatabaseBackup } from "@/server/backup/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Daily database backup entry point (P0-3). Poke it from an external
 * scheduler (or schedule the OPERATOR backup-database task instead):
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" …/api/cron/backup
 * Runs pg_dump → optional encryption → backup bucket with manifest and
 * retention pruning; the run is recorded in backup_runs for the
 * briefing freshness alert. Without CRON_SECRET: honest 503.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const verdict = verifyCronSecret(provided, process.env.CRON_SECRET);
  if (verdict === "not-configured") {
    return await jsonError(
      503,
      "Backup harmonogramowy nie jest skonfigurowany (brak CRON_SECRET).",
    );
  }
  if (verdict === "mismatch") {
    return await jsonError(401, "Nieprawidłowy sekret harmonogramu.");
  }
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  try {
    const result = await runDatabaseBackup({ pool, trigger: "cron" });
    return NextResponse.json(await localizePayload({ ok: true, ...result }));
  } catch (error) {
    if (error instanceof BackupError) {
      return await jsonError(error.blocked ? 503 : 500, error.message);
    }
    return await jsonError(500, "Backup bazy danych nie powiódł się.");
  }
});
