import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { rollbackLearningParameter } from "@/server/learning/service";
import { withApiErrors } from "@/server/apiErrors";

/** Roll a tuning parameter back to its previous version's value. */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "learning:manage",
  );
  if (!guard.ok) return guard.response;
  if (typeof body.parameterKey !== "string" || !body.parameterKey) {
    return await jsonError(400, "Podaj parameterKey.");
  }
  const parameter = await rollbackLearningParameter(pool, {
    organizationId: body.organizationId as string,
    parameterKey: body.parameterKey,
    actorUserId: guard.user.id,
  });
  if (!parameter) return await jsonError(404, "Nie znaleziono parametru.");
  return NextResponse.json(await localizePayload({ parameter }));
});
