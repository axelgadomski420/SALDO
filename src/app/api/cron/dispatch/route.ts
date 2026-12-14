import { NextResponse } from "next/server";
import { verifyCronSecret } from "@/domain/briefing";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { dispatchScheduler } from "@/server/scheduler/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Unified scheduler dispatcher (P0-12). Poke every minute from an
 * external scheduler (hosting cron, systemd timer, Vercel Cron) or run
 * scripts/worker.mjs:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" …/api/cron/dispatch
 * Due job slots are claimed idempotently in job_runs; extra pokes are
 * harmless. Without CRON_SECRET the endpoint answers an honest 503 —
 * SALDO never pretends it schedules itself in serverless.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const verdict = verifyCronSecret(provided, process.env.CRON_SECRET);
  if (verdict === "not-configured") {
    return await jsonError(
      503,
      "Scheduler nie jest skonfigurowany (brak CRON_SECRET). Zewnętrzny harmonogram albo worker musi wywoływać ten endpoint co minutę.",
    );
  }
  if (verdict === "mismatch") {
    return await jsonError(401, "Nieprawidłowy sekret harmonogramu.");
  }
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const result = await dispatchScheduler(pool);
  const failed = result.outcomes.filter((o) => o.action === "failed");
  return NextResponse.json(await localizePayload(result), { status: failed.length > 0 ? 500 : 200 });
});
