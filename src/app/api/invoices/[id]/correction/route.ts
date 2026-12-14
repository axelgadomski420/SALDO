import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import {
  InvoiceError,
  correctionChain,
  createCorrection,
  getInvoice,
  invoiceView,
} from "@/server/invoices";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Create a corrective invoice (KOR) draft from an existing invoice or
 * any document in its correction chain. Amounts are signed
 * differences; the before-state is the latest effective state.
 * Requires documents:write (sending/issuing needs ledger:post).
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
  const guard = await guardOrganization(pool, body.organizationId, "documents:write");
  if (!guard.ok) return guard.response;
  if (!UUID_PATTERN.test(id)) return await jsonError(404, "Nie znaleziono faktury.");
  const text = (field: string) =>
    typeof body[field] === "string" ? (body[field] as string) : null;
  try {
    const row = await createCorrection(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      invoiceId: id,
      reason: text("reason") ?? "",
      typKorekty: typeof body.typKorekty === "number" ? body.typKorekty : null,
      issueDate: text("issueDate") ?? "",
      path: body.path === "ksef" || body.path === "offline" ? body.path : null,
      causeDate: text("causeDate"),
      buyerConfirmationDate: text("buyerConfirmationDate"),
      paymentDueDate: text("paymentDueDate"),
      afterLines: body.afterLines,
      afterGrossMinor:
        typeof body.afterGrossMinor === "number"
          ? Math.round(body.afterGrossMinor)
          : null,
      differenceLines: body.differenceLines,
      correctedBuyerName: text("correctedBuyerName"),
      correctedBuyerAddressLine1:
        body.correctedBuyerAddressLine1 === undefined
          ? undefined
          : text("correctedBuyerAddressLine1"),
      correctedBuyerAddressLine2:
        body.correctedBuyerAddressLine2 === undefined
          ? undefined
          : text("correctedBuyerAddressLine2"),
      correctedSellerName: text("correctedSellerName"),
      correctedSellerAddressLine1: text("correctedSellerAddressLine1"),
      correctedSellerAddressLine2:
        body.correctedSellerAddressLine2 === undefined
          ? undefined
          : text("correctedSellerAddressLine2"),
    });
    const found = await getInvoice(pool, body.organizationId as string, row.id);
    const chain = await correctionChain(pool, body.organizationId as string, row.id);
    return NextResponse.json(
      await localizePayload({
        invoice: invoiceView(row, found?.lines ?? []),
        chain,
      }),
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof InvoiceError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
