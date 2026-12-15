import { NextResponse } from "next/server";
import { withApiErrors } from "@/server/apiErrors";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { searchOrganization } from "@/server/search/service";

/**
 * Global search for the Command Palette (Premium Masterpiece).
 * GET ?organizationId=&q= — org-scoped ILIKE search over invoices,
 * counterparties, cases, tasks and documents. Guarded by command:read
 * (every role that can open the Command Center can search it); the
 * organization guard is what keeps results inside the user's tenant.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "command:read");
  if (!guard.ok) return guard.response;
  const data = await searchOrganization(
    pool,
    organizationId as string,
    params.get("q") ?? "",
  );
  return NextResponse.json(await localizePayload(data));
});
