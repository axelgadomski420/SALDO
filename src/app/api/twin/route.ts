import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { loadTwinBundle } from "@/server/twin/service";
import { withApiErrors } from "@/server/apiErrors";

/** Digital Twin of the organization, computed live from confirmed data. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const { twin } = await loadTwinBundle(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ twin }));
});
