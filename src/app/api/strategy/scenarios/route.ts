import { NextResponse } from "next/server";
import { validateScenarioParams } from "@/domain/strategy";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  simulateForOrganization,
  StrategyError,
} from "@/server/strategy/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * STRATEGIST what-if simulations on demand (server-side recomputation):
 * price increase, cost reduction, DSO, surplus buffer, grant pace —
 * each with assumptions, RED TEAM critique, ranking and GUARDIAN checks.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const validated = validateScenarioParams({
    priceIncreasePercent: params.get("priceIncreasePercent") ?? undefined,
    churnPercent: params.get("churnPercent") ?? undefined,
    costCategory: params.get("costCategory") ?? undefined,
    costReductionPercent: params.get("costReductionPercent") ?? undefined,
    dsoReductionDays: params.get("dsoReductionDays") ?? undefined,
    bufferMonths: params.get("bufferMonths") ?? undefined,
  });
  if (!validated.ok) return await jsonError(400, validated.error);
  try {
    const result = await simulateForOrganization(
      pool,
      organizationId as string,
      validated.value,
    );
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof StrategyError) {
      return await jsonError(error.status, error.message);
    }
    return await jsonError(
      500,
      error instanceof Error ? error.message : "Symulacja nie powiodła się.",
    );
  }
});
