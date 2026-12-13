import { NextResponse } from "next/server";
import { collectiveMetrics } from "@/server/agents/experiences";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";

/**
 * Effectiveness metrics per agent: false intervention rate, error
 * recurrence, forecast calibration and collective learning gain.
 * Missing data is reported as null, never as zero.
 */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const metrics = await collectiveMetrics(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ metrics }));
}
