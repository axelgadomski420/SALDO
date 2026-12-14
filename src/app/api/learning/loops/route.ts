import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { loadLoopStats } from "@/server/learning/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Six feedback loops (categorisation, matching, extraction, forecast,
 * collections, offers) measured from real outcomes, 30 days vs prior 30.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "learning:read");
  if (!guard.ok) return guard.response;
  const loops = await loadLoopStats(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ loops }));
});
