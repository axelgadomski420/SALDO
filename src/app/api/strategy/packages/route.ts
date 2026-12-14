import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { listDecisionPackages } from "@/server/strategy/service";
import { withApiErrors } from "@/server/apiErrors";

const STATUSES = ["proposed", "accepted", "rejected", "deferred"];

/** CEO decision packages with options, RED TEAM critique and GUARDIAN checks. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const status = params.get("status");
  if (status !== null && !STATUSES.includes(status)) {
    return await jsonError(400, "Nieznany status pakietu decyzyjnego.");
  }
  const packages = await listDecisionPackages(
    pool,
    organizationId as string,
    status,
  );
  return NextResponse.json(await localizePayload({ packages }));
});
