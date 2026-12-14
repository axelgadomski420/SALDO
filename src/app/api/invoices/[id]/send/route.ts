import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { InvoiceError, invoiceView, sendInvoiceToKsef } from "@/server/invoices";
import { KsefError } from "@/server/ksef/client";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Send the invoice to KSeF. Requires ledger:post (owner/accountant):
 * issuing an invoice is an accounting act. Idempotent — an accepted or
 * in-flight invoice is returned as-is, never submitted twice.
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
    const row = await sendInvoiceToKsef(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      invoiceId: id,
    });
    return NextResponse.json(await localizePayload({ invoice: invoiceView(row) }));
  } catch (error) {
    if (error instanceof InvoiceError || error instanceof KsefError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
