import { NextResponse } from "next/server";
import { getBillingStatus } from "@/server/billing/service";
import { billingErrorResponse } from "@/server/billing/http";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";


export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "billing:read");
  if (!guard.ok) return guard.response;
  try {
    return NextResponse.json({
      billing: await getBillingStatus(pool, organizationId as string),
    });
  } catch (error) {
    return billingErrorResponse(error);
  }
}
