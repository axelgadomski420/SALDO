import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { checkDatabaseHealth } from "@/server/health";
import { logEvent, resolveRequestId } from "@/server/logger";

export const dynamic = "force-dynamic";

/**
 * Readiness: verifies the database answers (SELECT 1 with timeout) and
 * reports the applied schema migration version. 503 when degraded so
 * load balancers and uptime monitors see the truth. Liveness without
 * the database lives at /api/health/live.
 */
export async function GET(request: Request) {
  const requestId = resolveRequestId(request.headers.get("x-request-id"));
  const report = await checkDatabaseHealth(getPool());
  if (report.status !== "ok") {
    logEvent("warn", "health_degraded", {
      requestId,
      path: "/api/health",
      status: 503,
      database: report.database,
    });
  }
  return NextResponse.json(
    { service: "saldo", ...report },
    { status: report.status === "ok" ? 200 : 503 },
  );
}
