import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { checkReadiness } from "@/server/health";
import { currentUser } from "@/server/currentUser";
import { logEvent, resolveRequestId } from "@/server/logger";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const dynamic = "force-dynamic";

/**
 * Readiness with components (P0-7): database, migration version vs
 * this build, document storage configuration, scheduler liveness and
 * backup age. HTTP 503 only when the instance cannot serve (database
 * or storage down); a degraded component (stale backup, scheduler not
 * poked yet) returns 200 with status "degraded" in the body so load
 * balancers do not pull a working instance out of rotation while
 * uptime monitors can still alert on the body. Liveness without the
 * database lives at /api/health/live.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const requestId = resolveRequestId(request.headers.get("x-request-id"));
  const pool = getPool();
  const report = await checkReadiness(pool);
  if (report.status !== "ok") {
    logEvent("warn", "health_degraded", {
      requestId,
      path: "/api/health",
      status: report.status === "down" ? 503 : 200,
      database: report.database,
      scheduler: report.components.scheduler.status,
      backup: report.components.backup.status,
    });
  }
  // W-9 (audyt 2026-12-16): anonymous callers get only the overall status.
  // Component details (storage backend, scheduler/backup state) are an
  // information exposure and are returned solely to a signed-in session,
  // the same convention HALO and LUMLIST apply to their health details.
  // A failed session lookup must never break the health contract itself.
  const user = pool
    ? await currentUser(pool).catch(() => null)
    : null;
  const payload = user
    ? { service: "saldo", ...report }
    : { service: "saldo", status: report.status };
  return NextResponse.json(await localizePayload(payload), {
    status: report.status === "down" ? 503 : 200,
  });
});
