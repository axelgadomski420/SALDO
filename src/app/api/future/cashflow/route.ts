import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { loadTwinBundle } from "@/server/twin/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Deterministic cash-flow forecast with explicit scenario assumptions.
 * This is a projection, not a fact: the response carries the assumptions
 * and the uncertainty range alongside the numbers.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const daysRaw = Number(params.get("days") ?? "90");
  if (!Number.isFinite(daysRaw) || daysRaw < 7 || daysRaw > 365) {
    return await jsonError(400, "Parametr days musi być liczbą od 7 do 365.");
  }
  const { forecast, forecastVerification } = await loadTwinBundle(
    pool, organizationId as string, {
      forecastDays: Math.floor(daysRaw),
      recordVerification: true,
      actorUserId: guard.user.id,
    });
  return NextResponse.json(
    await localizePayload({ forecast, redTeam: forecastVerification }));
});
