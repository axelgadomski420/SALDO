import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { listSavedReports } from "@/server/reports/service";
import { withApiErrors } from "@/server/apiErrors";

/** Saved reports history (monthly autonomous + generated on demand). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "reports:read");
  if (!guard.ok) return guard.response;
  const reports = await listSavedReports(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ reports }));
});
