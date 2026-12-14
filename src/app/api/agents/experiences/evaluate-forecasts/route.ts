import { NextResponse } from "next/server";
import { evaluateForecasts } from "@/server/agents/experiences";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Score matured forecast predictions against the actual minimum balance
 * from bank transactions. Optional `asOf` (YYYY-MM-DD) sets the
 * evaluation date — useful to simulate the passage of time in tests;
 * actuals always come from recorded transactions only.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;

  let asOf: string | undefined;
  if (body.asOf !== undefined && body.asOf !== null) {
    if (typeof body.asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.asOf)) {
      return await jsonError(400, "asOf musi mieć format RRRR-MM-DD.");
    }
    asOf = body.asOf;
  }

  const result = await evaluateForecasts(pool, {
    organizationId: body.organizationId as string,
    actorUserId: guard.user.id,
    asOf,
  });
  return NextResponse.json(await localizePayload(result));
});
