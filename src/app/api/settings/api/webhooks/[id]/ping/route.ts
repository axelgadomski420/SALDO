import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { pingWebhookEndpoint } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** Send a signed test ping to a webhook endpoint. */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "api:manage");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const sent = await pingWebhookEndpoint(pool, {
    organizationId: body.organizationId as string,
    endpointId: id,
  });
  if (!sent) return await jsonError(404, "Nie znaleziono webhooka.");
  return NextResponse.json(await localizePayload({ ok: true }));
});
