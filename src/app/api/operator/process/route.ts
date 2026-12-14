import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { processOperatorTasks } from "@/server/operator/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Process due OPERATOR tasks for one organization now (the cron endpoint
 * does the same for all organizations). Atomic claim makes concurrent
 * processing safe.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "operator:manage",
  );
  if (!guard.ok) return guard.response;
  const result = await processOperatorTasks(pool, {
    organizationId: body.organizationId as string,
    limit: typeof body.limit === "number" ? body.limit : 20,
  });
  return NextResponse.json(await localizePayload(result));
});
