import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { accountView, listAccounts } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  const accounts = await listAccounts(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ accounts: accounts.map(accountView) }));
});
