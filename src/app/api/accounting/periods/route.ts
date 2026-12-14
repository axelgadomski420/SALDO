import { NextResponse } from "next/server";
import {
  AccountingError,
  closePeriod,
  listPeriods,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Accounting periods with entry/proposal counts. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  const periods = await listPeriods(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ periods }));
});

/**
 * Close a period. Pending proposals block closing unless force=true is a
 * conscious decision; an unbalanced period can never close.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ledger:post");
  if (!guard.ok) return guard.response;
  try {
    const period = await closePeriod(pool, {
      organizationId: body.organizationId as string,
      period: typeof body.period === "string" ? body.period : "",
      actorUserId: guard.user.id,
      force: body.force === true,
    });
    return NextResponse.json(await localizePayload({ period }));
  } catch (error) {
    if (error instanceof AccountingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
