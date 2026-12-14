import { NextResponse } from "next/server";
import { listJournalEntries } from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Journal entries with lines, optionally for one period (YYYY-MM). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  const entries = await listJournalEntries(
    pool,
    organizationId as string,
    params.get("period"),
  );
  return NextResponse.json(await localizePayload({ entries }));
});
