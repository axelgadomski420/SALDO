import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { listVerifications } from "@/server/redteam/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * RED TEAM verification registry (audit F-04): independent
 * recalculations of forecasts, tax calculations, payroll, payment
 * packages, statements and annual returns, with discrepancies and
 * the evidence of both paths.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const verifications = await listVerifications(
    pool, organizationId as string);
  return NextResponse.json(await localizePayload({ verifications }));
});
