import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  PurchaseCorrectionError,
  confirmPurchaseCorrection,
  listPurchaseCorrections,
  rejectPurchaseCorrection,
} from "@/server/tax/purchaseCorrections";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Purchase corrective invoices: confirmation queue. Pending KOR
 * documents do not move input VAT until confirmed with a receipt date
 * (art. 86 ust. 19a VAT Act).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  const corrections = await listPurchaseCorrections(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ corrections }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  const documentId = typeof body.documentId === "string" ? body.documentId : "";
  if (!UUID_PATTERN.test(documentId)) {
    return await jsonError(404, "Nie znaleziono korekty zakupowej.");
  }
  try {
    const correction =
      body.action === "reject"
        ? await rejectPurchaseCorrection(pool, {
            organizationId: body.organizationId as string,
            actorUserId: guard.user.id,
            documentId,
          })
        : await confirmPurchaseCorrection(pool, {
            organizationId: body.organizationId as string,
            actorUserId: guard.user.id,
            documentId,
            receivedDate:
              typeof body.receivedDate === "string" ? body.receivedDate : null,
          });
    return NextResponse.json(await localizePayload({ correction }));
  } catch (error) {
    if (error instanceof PurchaseCorrectionError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
