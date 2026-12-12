import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { loadTwinBundle, saveTwinSnapshot } from "@/server/twin/service";

/** Persist a Digital Twin snapshot (payload with provenance + health). */
export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;
  const { twin } = await loadTwinBundle(pool, body.organizationId as string);
  const snapshot = await saveTwinSnapshot(
    pool,
    body.organizationId as string,
    guard.user.id,
    twin,
  );
  return NextResponse.json({ snapshot, healthScore: twin.health.score }, { status: 201 });
}
