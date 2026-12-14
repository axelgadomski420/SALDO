import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  ScalingError,
  getScalingOverview,
  runDelegatedAutonomy,
  runProactiveDetection,
  updateMandateDelegation,
} from "@/server/scaling/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Etap E: proaktywna detekcja schedulerem, autonomia delegowana
 * w mandatach (limity dzienne/miesięczne, tylko bezpieczne akcje,
 * poziom 4-5, kill switch nadrzędny) oraz skalowanie (kolejka
 * z priorytetami i backpressure, cache, paginacja kursorowa).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "autonomy:read");
  if (!guard.ok) return guard.response;
  try {
    const data = await getScalingOverview(pool, organizationId as string, {
      cursor: params.get("cursor") ?? undefined,
      limit: params.get("limit") ? Number(params.get("limit")) : undefined,
    });
    return NextResponse.json(
      await localizePayload({ ...data, role: guard.role }),
    );
  } catch (error) {
    if (error instanceof ScalingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

function optionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(
    pool,
    organizationId,
    "autonomy:manage",
  );
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  try {
    switch (body.action) {
      case "run-detection": {
        const result = await runProactiveDetection(pool);
        return NextResponse.json(await localizePayload({ result }));
      }
      case "run-delegated": {
        const result = await runDelegatedAutonomy(pool);
        return NextResponse.json(await localizePayload({ result }));
      }
      case "update-mandate-delegation": {
        const mandate = await updateMandateDelegation(pool, {
          organizationId: orgId,
          mandateId: String(body.mandateId ?? ""),
          actorUserId: guard.user.id,
          dailyLimitMinor: optionalInt(body.dailyLimitMinor),
          dailyExecutionLimit: optionalInt(body.dailyExecutionLimit),
          autoExecute: body.autoExecute === true,
        });
        return NextResponse.json(await localizePayload({ mandate }));
      }
      default:
        return await jsonError(400, "Nieznana akcja Etapu E.");
    }
  } catch (error) {
    if (error instanceof ScalingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
