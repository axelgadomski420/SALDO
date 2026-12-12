import { NextResponse } from "next/server";
import {
  AccountingError,
  generateProposals,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";

/**
 * Generate posting proposals from confirmed source events (idempotent).
 * With salesInvoiceId, targets one invoice explicitly — also a draft,
 * whose proposal carries a visible KSeF warning.
 */
export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ledger:post");
  if (!guard.ok) return guard.response;
  const salesInvoiceId =
    typeof body.salesInvoiceId === "string" && body.salesInvoiceId
      ? body.salesInvoiceId
      : null;
  try {
    const result = await generateProposals(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      salesInvoiceId,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AccountingError) {
      return jsonError(error.status, error.message);
    }
    throw error;
  }
}
