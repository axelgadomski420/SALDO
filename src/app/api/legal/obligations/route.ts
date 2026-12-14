import { NextResponse } from "next/server";
import { LEGAL_DISCLAIMER } from "@/domain/legal";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { loadLegalObligations } from "@/server/scout-legal/service";
import { withApiErrors } from "@/server/apiErrors";

/** LEGAL compliance calendar (informational, not legal advice). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get(
    "organizationId",
  );
  const guard = await guardOrganization(pool, organizationId, "legal:read");
  if (!guard.ok) return guard.response;
  const asOf = new Date().toISOString().slice(0, 10);
  const result = await loadLegalObligations(
    pool,
    organizationId as string,
    asOf,
  );
  return NextResponse.json(await localizePayload({ asOf, disclaimer: LEGAL_DISCLAIMER, ...result }));
});
