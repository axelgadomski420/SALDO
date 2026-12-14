import { NextResponse } from "next/server";
import {
  AutonomyError,
  decideOperation,
} from "@/server/autonomy/service";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Human decision on a PCAFE operation waiting for approval. */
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
    "autonomy:read",
  );
  if (!guard.ok) return guard.response;
  if (!["owner", "admin", "accountant"].includes(guard.role)) {
    return await jsonError(
      403,
      "Twoja rola nie pozwala decydować o operacjach PCAFE w tej organizacji.",
    );
  }
  if (!UUID_PATTERN.test(id)) {
    return await jsonError(404, "Nie znaleziono operacji PCAFE.");
  }
  if (body.decision !== "approve" && body.decision !== "reject") {
    return await jsonError(400, "Decyzja: approve albo reject.");
  }
  try {
    const operation = await decideOperation(pool, {
      organizationId: body.organizationId as string,
      operationId: id,
      actorUserId: guard.user.id,
      decision: body.decision,
      reason: typeof body.reason === "string" ? body.reason : undefined,
    });
    if (!operation) return await jsonError(404, "Nie znaleziono operacji PCAFE.");
    return NextResponse.json(await localizePayload({ operation }));
  } catch (error) {
    if (error instanceof AutonomyError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
