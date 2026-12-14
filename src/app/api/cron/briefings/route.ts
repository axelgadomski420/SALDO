import { NextResponse } from "next/server";
import { verifyCronSecret } from "@/domain/briefing";
import { runBriefingCron } from "@/server/briefing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

/**
 * External scheduler entry point (systemd timer, cron, Vercel Cron, …).
 * SALDO does not schedule itself in serverless — something must poke this
 * endpoint, e.g. every 15 minutes:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" …/api/cron/briefings
 * Without CRON_SECRET configured the endpoint answers an honest 503.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const verdict = verifyCronSecret(provided, process.env.CRON_SECRET);
  if (verdict === "not-configured") {
    return await jsonError(
      503,
      "Harmonogram briefingów nie jest skonfigurowany (brak CRON_SECRET).",
    );
  }
  if (verdict === "mismatch") {
    return await jsonError(401, "Nieprawidłowy sekret harmonogramu.");
  }
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const result = await runBriefingCron(pool);
  return NextResponse.json(await localizePayload(result));
});
