import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { listFxDifferences } from "@/server/fxDifferences";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Realized FX difference proposals (Etap V). Posting goes through the
 * normal accounting proposal approval — this endpoint only lists. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  const fxDifferences = await listFxDifferences(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ fxDifferences }));
});
