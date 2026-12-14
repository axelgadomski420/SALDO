import { NextResponse } from "next/server";
import {
  AutonomyError,
  setMandateStatus,
} from "@/server/autonomy/service";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Pause / resume / revoke a mandate: owner only, immediate, audited. */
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
    "autonomy:manage",
  );
  if (!guard.ok) return guard.response;
  if (!UUID_PATTERN.test(id)) return await jsonError(404, "Nie znaleziono mandatu.");
  const status = body.status;
  if (status !== "active" && status !== "paused" && status !== "revoked") {
    return await jsonError(400, "Status mandatu: active, paused albo revoked.");
  }
  try {
    const mandate = await setMandateStatus(pool, {
      organizationId: body.organizationId as string,
      mandateId: id,
      actorUserId: guard.user.id,
      status,
      reason: typeof body.reason === "string" ? body.reason : null,
    });
    if (!mandate) return await jsonError(404, "Nie znaleziono mandatu.");
    return NextResponse.json(await localizePayload({ mandate }));
  } catch (error) {
    if (error instanceof AutonomyError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
