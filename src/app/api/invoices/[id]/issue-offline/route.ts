import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { InvoiceError, invoiceView, issueCorrectionOffline } from "@/server/invoices";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Issue an offline-path correction outside KSeF (original without a
 * KSeF number). Stores the KOR XML with an Evidence ID; the correction
 * is explicitly marked issued_offline and never resent to KSeF.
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
    const row = await issueCorrectionOffline(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      invoiceId: id,
    });
    return NextResponse.json(await localizePayload({ invoice: invoiceView(row) }));
  } catch (error) {
    if (error instanceof InvoiceError) return await jsonError(error.status, error.message);
    throw error;
  }
});
