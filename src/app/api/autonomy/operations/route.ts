import { NextResponse } from "next/server";
import {
  AutonomyError,
  createOperation,
  listOperations,
} from "@/server/autonomy/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

const STATUSES = [
  "planned",
  "checked",
  "awaiting_approval",
  "approved",
  "executing",
  "evaluated",
  "failed",
  "blocked",
  "rejected",
  "needs_reconciliation",
  "cancelled",
];

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "autonomy:read");
  if (!guard.ok) return guard.response;
  const status = params.get("status");
  if (status !== null && !STATUSES.includes(status)) {
    return await jsonError(400, "Nieznany status operacji PCAFE.");
  }
  return NextResponse.json(await localizePayload({
    operations: await listOperations(pool, organizationId as string, status),
  }));
});

/**
 * Plan a PCAFE operation (Plan + Check, auto-approve inside a mandate).
 * Owner/admin/accountant may propose; approval rules live in the service.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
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
      "Twoja rola nie pozwala proponować operacji PCAFE w tej organizacji.",
    );
  }
  try {
    const result = await createOperation(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      createdByKind: "human",
      action: body.action,
      subjectId: body.subjectId,
      params:
        typeof body.params === "object" && body.params !== null
          ? (body.params as Record<string, unknown>)
          : {},
      justification:
        typeof body.justification === "string" ? body.justification : undefined,
      idempotencyKey:
        typeof body.idempotencyKey === "string" && body.idempotencyKey
          ? body.idempotencyKey
          : undefined,
    });
    return NextResponse.json(await localizePayload(result), { status: result.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof AutonomyError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
