import { NextResponse } from "next/server";
import { listProposals } from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Posting proposals (dekretacja) awaiting a human decision. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const status = params.get("status");
  if (
    status !== null &&
    !["proposed", "approved", "posted", "rejected"].includes(status)
  ) {
    return await jsonError(400, "Nieznany status propozycji.");
  }
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  const proposals = await listProposals(
    pool,
    organizationId as string,
    status,
  );
  return NextResponse.json(await localizePayload({ proposals }));
});
