import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { checkReadiness } from "@/server/health";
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
  const report = await checkReadiness(getPool());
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
  return NextResponse.json(
    await localizePayload({ service: "saldo", ...report }),
    { status: report.status === "down" ? 503 : 200 },
  );
});
