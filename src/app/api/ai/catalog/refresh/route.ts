import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { AiServiceError, refreshCatalog } from "@/server/ai/service";
import { withApiErrors } from "@/server/apiErrors";

/** Refresh the OpenRouter model catalog snapshot (ai:manage). */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ai:manage");
  if (!guard.ok) return guard.response;
  try {
    const result = await refreshCatalog(
      pool,
      body.organizationId as string,
      guard.user.id,
    );
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof AiServiceError) {
      return await jsonError(error.status, error.message);
    }
    return await jsonError(
      502,
      error instanceof Error ? error.message : "Odświeżenie katalogu nie powiodło się.",
    );
  }
});
