import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  ScoutLegalError,
  listCachedFxRates,
  refreshFxRates,
} from "@/server/scout-legal/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Explicit NBP table-A refresh. Fetching happens only here, on user
 * request; failures are explicit 502s and never fabricate rates.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  const organizationId = body?.organizationId;
  const guard = await guardOrganization(pool, organizationId, "agents:run");
  if (!guard.ok) return guard.response;
  try {
    const result = await refreshFxRates(pool, {
      organizationId: organizationId as string,
      actorUserId: guard.user.id,
    });
    return NextResponse.json(await localizePayload({
      ...result,
      fxRates: await listCachedFxRates(pool),
    }));
  } catch (error) {
    if (error instanceof ScoutLegalError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
