import { NextResponse } from "next/server";
import { getBillingStatus } from "@/server/billing/service";
import { billingErrorResponse } from "@/server/billing/http";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";


export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "billing:read");
  if (!guard.ok) return guard.response;
  try {
    return NextResponse.json(await localizePayload({
      billing: await getBillingStatus(pool, organizationId as string),
    }));
  } catch (error) {
    return await billingErrorResponse(error);
  }
});
