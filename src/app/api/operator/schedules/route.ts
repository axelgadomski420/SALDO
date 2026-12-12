import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  OperatorError,
  listOperatorSchedules,
  upsertOperatorSchedule,
} from "@/server/operator/service";

/** Recurring OPERATOR schedules per organization (Europe/Warsaw hour). */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "operator:read");
  if (!guard.ok) return guard.response;
  const schedules = await listOperatorSchedules(
    pool,
    organizationId as string,
  );
  return NextResponse.json({ schedules });
}

export async function PUT(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "operator:manage",
  );
  if (!guard.ok) return guard.response;
  try {
    const schedule = await upsertOperatorSchedule(pool, {
      organizationId: body.organizationId as string,
      kind: body.kind,
      cadence: body.cadence,
      hour: body.hour,
      enabled: body.enabled,
      actorUserId: guard.user.id,
    });
    return NextResponse.json({ schedule });
  } catch (error) {
    if (error instanceof OperatorError) {
      return jsonError(error.status, error.message);
    }
    throw error;
  }
}
