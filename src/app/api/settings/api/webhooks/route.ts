import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { PublicApiError, createWebhookEndpoint } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** Create a webhook endpoint. Signing secret shown once. */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "api:manage");
  if (!guard.ok) return guard.response;
  try {
    const created = await createWebhookEndpoint(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      body,
    });
    return NextResponse.json(await localizePayload({
      webhook: created.endpoint,
      secret: created.secret,
      warning: "Zapisz sekret podpisu teraz — SALDO pokazuje go tylko raz.",
    }), { status: 201 });
  } catch (error) {
    if (error instanceof PublicApiError) return await jsonError(error.status, error.message, { code: error.code });
    throw error;
  }
});
