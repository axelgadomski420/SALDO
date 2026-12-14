import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { loadTwinBundle, saveTwinSnapshot } from "@/server/twin/service";
import { recordForecastPrediction } from "@/server/agents/experiences";
import { withApiErrors } from "@/server/apiErrors";

/** Persist a Digital Twin snapshot (payload with provenance + health). */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;
  const { twin, forecast } = await loadTwinBundle(pool, body.organizationId as string);
  const snapshot = await saveTwinSnapshot(
    pool,
    body.organizationId as string,
    guard.user.id,
    twin,
  );
  // Collective learning: snapshot also records the forecast prediction
  // for later calibration scoring (idempotent per date).
  await recordForecastPrediction(pool, body.organizationId as string, forecast);
  return NextResponse.json(await localizePayload({ snapshot, healthScore: twin.health.score }), { status: 201 });
});
