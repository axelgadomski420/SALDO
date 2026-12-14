import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { deleteWebhookEndpoint } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** Delete a webhook endpoint and its delivery log. */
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
  const deleted = await deleteWebhookEndpoint(pool, {
    organizationId: organizationId as string,
    actorUserId: guard.user.id,
    endpointId: id,
  });
  if (!deleted) return await jsonError(404, "Nie znaleziono webhooka.");
  return NextResponse.json(await localizePayload({ ok: true }));
});
