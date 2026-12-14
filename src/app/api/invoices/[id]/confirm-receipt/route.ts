import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { InvoiceError, confirmCorrectionReceipt, invoiceView } from "@/server/invoices";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Record buyer receipt confirmation for an offline in-minus
 * correction; only then does the VAT reduction enter settlement
 * (art. 29a ust. 13a VAT Act).
 */
export const POST = withApiErrors(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const { id } = await params;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ledger:post");
  if (!guard.ok) return guard.response;
  if (!UUID_PATTERN.test(id)) return await jsonError(404, "Nie znaleziono faktury.");
  try {
    const row = await confirmCorrectionReceipt(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      invoiceId: id,
      confirmationDate:
        typeof body.confirmationDate === "string" ? body.confirmationDate : "",
    });
    return NextResponse.json(await localizePayload({ invoice: invoiceView(row) }));
  } catch (error) {
    if (error instanceof InvoiceError) return await jsonError(error.status, error.message);
    throw error;
  }
});
