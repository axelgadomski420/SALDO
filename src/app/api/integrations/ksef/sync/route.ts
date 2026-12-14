import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { KsefSyncError, syncKsefPurchases } from "@/server/ksef/sync";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Download purchase invoices from the last N days into the document
 * pipeline. Idempotent by KSeF number; one bad invoice does not abort the
 * batch, an authentication failure does. The OPERATOR queue runs the
 * same read-only sync as a scheduled task.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "documents:write",
  );
  if (!guard.ok) return guard.response;
  try {
    const report = await syncKsefPurchases(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      days: Number(body.days ?? 30),
    });
    return NextResponse.json(await localizePayload({ report }));
  } catch (error) {
    if (error instanceof KsefSyncError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
