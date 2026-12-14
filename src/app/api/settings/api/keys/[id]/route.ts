import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { revokeApiKey } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** Revoke an API key immediately. */
export const DELETE = withApiErrors(async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "api:manage");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const revoked = await revokeApiKey(pool, {
    organizationId: organizationId as string,
    actorUserId: guard.user.id,
    keyId: id,
  });
  if (!revoked) return await jsonError(404, "Nie znaleziono aktywnego klucza API.");
  return NextResponse.json(await localizePayload({ ok: true }));
});
