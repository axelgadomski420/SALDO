import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { PublicApiError, createApiKey } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** Create an API key (owner/admin + MFA code). Secret shown once. */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "api:manage");
  if (!guard.ok) return guard.response;
  if (guard.role !== "owner" && guard.role !== "admin") {
    return await jsonError(403, "Klucze API może tworzyć tylko właściciel albo administrator.");
  }
  try {
    const created = await createApiKey(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      body,
      request,
    });
    return NextResponse.json(await localizePayload({
      key: created.key,
      secret: created.secret,
      warning: "Zapisz sekret teraz — SALDO pokazuje go tylko raz i przechowuje wyłącznie hash.",
    }), { status: 201 });
  } catch (error) {
    if (error instanceof PublicApiError) return await jsonError(error.status, error.message, { code: error.code });
    throw error;
  }
});
