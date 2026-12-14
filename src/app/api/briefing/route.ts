import { NextResponse } from "next/server";
import { listBriefings } from "@/server/briefing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Briefing history for the organization, newest first. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "briefing:read");
  if (!guard.ok) return guard.response;
  const limit = Number(params.get("limit") ?? "14");
  const briefings = await listBriefings(
    pool,
    organizationId as string,
    Number.isFinite(limit) ? limit : 14,
  );
  return NextResponse.json(await localizePayload({ briefings }));
});
