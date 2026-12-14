import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  ScoutLegalError,
  getLegalProfile,
  updateLegalProfile,
} from "@/server/scout-legal/service";
import { withApiErrors } from "@/server/apiErrors";

/** Legal profile: fiscal-year end month + OPP status (drives deadlines). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get(
    "organizationId",
  );
  const guard = await guardOrganization(pool, organizationId, "legal:read");
  if (!guard.ok) return guard.response;
  return NextResponse.json(await localizePayload({
    profile: await getLegalProfile(pool, organizationId as string),
  }));
});

export const PUT = withApiErrors(async function PUT(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  const organizationId = body?.organizationId;
  const guard = await guardOrganization(pool, organizationId, "legal:manage");
  if (!guard.ok) return guard.response;
  try {
    const profile = await updateLegalProfile(pool, {
      organizationId: organizationId as string,
      actorUserId: guard.user.id,
      fiscalYearEndMonth: Number(body?.fiscalYearEndMonth),
      oppStatus: body?.oppStatus === true,
    });
    return NextResponse.json(await localizePayload({ profile }));
  } catch (error) {
    if (error instanceof ScoutLegalError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
