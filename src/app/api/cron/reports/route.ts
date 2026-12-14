import { NextResponse } from "next/server";
import { verifyCronSecret } from "@/domain/briefing";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { runMonthlyReportsCron } from "@/server/reports/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Monthly autonomous reporting entry point. Poke it daily (or on the 1st)
 * from an external scheduler:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" …/api/cron/reports
 * Generation is idempotent per organization+month, so extra pokes are
 * harmless. Without CRON_SECRET the endpoint answers an honest 503.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const verdict = verifyCronSecret(provided, process.env.CRON_SECRET);
  if (verdict === "not-configured") {
    return await jsonError(
      503,
      "Harmonogram raportów miesięcznych nie jest skonfigurowany (brak CRON_SECRET).",
    );
  }
  if (verdict === "mismatch") {
    return await jsonError(401, "Nieprawidłowy sekret harmonogramu.");
  }
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const result = await runMonthlyReportsCron(pool);
  return NextResponse.json(await localizePayload(result));
});
