import { NextResponse } from "next/server";
import { validateScenarioParams } from "@/domain/strategy";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { runCeoCollective, StrategyError } from "@/server/strategy/service";

/**
 * Full collective cycle: analyst agents refresh findings, STRATEGIST
 * simulates scenarios, RED TEAM criticizes, GUARDIAN verifies the package,
 * CEO deduplicates, flags conflicts, sets Top 3 priorities and prepares
 * decision packages for a human. Agents execute nothing financially.
 */
export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;
  const params = validateScenarioParams(
    (body.params as Record<string, unknown> | undefined) ?? {},
  );
  if (!params.ok) return jsonError(400, params.error);
  try {
    const result = await runCeoCollective(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      params: params.value,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof StrategyError) {
      return jsonError(error.status, error.message);
    }
    return jsonError(
      500,
      error instanceof Error ? error.message : "Cykl CEO nie powiódł się.",
    );
  }
}
