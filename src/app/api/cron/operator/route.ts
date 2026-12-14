import { NextResponse } from "next/server";
import { verifyCronSecret } from "@/domain/briefing";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { processOperatorTasks } from "@/server/operator/service";
import { purgeDueDeletions } from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * OPERATOR queue worker entry point. Poke it every few minutes from an
 * external scheduler:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" …/api/cron/operator
 * Materializes due schedules and processes due tasks for all
 * organizations; atomic claim + idempotency make extra pokes harmless.
 * Without CRON_SECRET the endpoint answers an honest 503.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const verdict = verifyCronSecret(provided, process.env.CRON_SECRET);
  if (verdict === "not-configured") {
    return await jsonError(
      503,
      "Kolejka OPERATORA nie jest skonfigurowana (brak CRON_SECRET).",
    );
  }
  if (verdict === "mismatch") {
    return await jsonError(401, "Nieprawidłowy sekret harmonogramu.");
  }
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const result = await processOperatorTasks(pool, { limit: 50 });
  // Privacy purge sweep also covers accounts without an organization
  // anchor for an OPERATOR task; claims make double runs harmless.
  const privacyPurge = await purgeDueDeletions(pool, {});
  return NextResponse.json(await localizePayload({ ...result, privacyPurge }));
});
