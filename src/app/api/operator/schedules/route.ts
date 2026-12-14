import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  OperatorError,
  listOperatorSchedules,
  upsertOperatorSchedule,
} from "@/server/operator/service";
import { withApiErrors } from "@/server/apiErrors";

/** Recurring OPERATOR schedules per organization (Europe/Warsaw hour). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "operator:read");
  if (!guard.ok) return guard.response;
  const schedules = await listOperatorSchedules(
    pool,
    organizationId as string,
  );
  return NextResponse.json(await localizePayload({ schedules }));
});

export const PUT = withApiErrors(async function PUT(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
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
    return NextResponse.json(await localizePayload({ schedule }));
  } catch (error) {
    if (error instanceof OperatorError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
