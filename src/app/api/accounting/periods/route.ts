import { NextResponse } from "next/server";
import {
  AccountingError,
  closePeriod,
  listPeriods,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";

/** Accounting periods with entry/proposal counts. */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  const periods = await listPeriods(pool, organizationId as string);
  return NextResponse.json({ periods });
}

/**
 * Close a period. Pending proposals block closing unless force=true is a
 * conscious decision; an unbalanced period can never close.
 */
export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ledger:post");
  if (!guard.ok) return guard.response;
  try {
    const period = await closePeriod(pool, {
      organizationId: body.organizationId as string,
      period: typeof body.period === "string" ? body.period : "",
      actorUserId: guard.user.id,
      force: body.force === true,
    });
    return NextResponse.json({ period });
  } catch (error) {
    if (error instanceof AccountingError) {
      return jsonError(error.status, error.message);
    }
    throw error;
  }
}
