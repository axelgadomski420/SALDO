import { NextResponse } from "next/server";
import { getTodayBriefing } from "@/server/briefing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Today's briefing for the organization, or null when not generated yet. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "briefing:read");
  if (!guard.ok) return guard.response;
  const briefing = await getTodayBriefing(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ briefing }));
});
