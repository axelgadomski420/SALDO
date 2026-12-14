import { NextResponse } from "next/server";
import {
  AutonomyError,
  decidePaymentPackage,
} from "@/server/autonomy/service";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Human accepts/rejects a prepared payment package. Acceptance reveals
 * the full IBAN to the decider so they can pay in their own bank;
 * SALDO executes no transfer.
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
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "payments:prepare",
  );
  if (!guard.ok) return guard.response;
  if (!UUID_PATTERN.test(id)) {
    return await jsonError(404, "Nie znaleziono pakietu płatności.");
  }
  if (body.decision !== "accept" && body.decision !== "reject") {
    return await jsonError(400, "Decyzja: accept albo reject.");
  }
  try {
    const paymentPackage = await decidePaymentPackage(pool, {
      organizationId: body.organizationId as string,
      packageId: id,
      actorUserId: guard.user.id,
      decision: body.decision,
    });
    if (!paymentPackage) {
      return await jsonError(404, "Nie znaleziono pakietu płatności.");
    }
    return NextResponse.json(await localizePayload({ paymentPackage }));
  } catch (error) {
    if (error instanceof AutonomyError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
