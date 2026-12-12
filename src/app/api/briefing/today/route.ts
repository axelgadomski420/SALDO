import { NextResponse } from "next/server";
import { getTodayBriefing } from "@/server/briefing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";

/** Today's briefing for the organization, or null when not generated yet. */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "briefing:read");
  if (!guard.ok) return guard.response;
  const briefing = await getTodayBriefing(pool, organizationId as string);
  return NextResponse.json({ briefing });
}
