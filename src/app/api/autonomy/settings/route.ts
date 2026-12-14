import { NextResponse } from "next/server";
import {
  AutonomyError,
  setAutonomySettings,
} from "@/server/autonomy/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Kill switch: owner only (autonomy:manage), effective immediately. */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "autonomy:manage",
  );
  if (!guard.ok) return guard.response;
  try {
    const settings = await setAutonomySettings(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      enabled: body.enabled,
      pausedUntil: body.pausedUntil,
      pauseReason: body.pauseReason,
    });
    return NextResponse.json(await localizePayload({ settings }));
  } catch (error) {
    if (error instanceof AutonomyError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
