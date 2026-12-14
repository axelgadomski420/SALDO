import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import { revokeConnection } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

/** Revoke consent at the provider and locally; sync stops immediately. */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "organization:manage",
  );
  if (!guard.ok) return guard.response;
  try {
    const { id } = await context.params;
    const result = await revokeConnection(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      connectionId: id,
    });
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});
