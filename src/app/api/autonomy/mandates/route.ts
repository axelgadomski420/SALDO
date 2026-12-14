import { NextResponse } from "next/server";
import {
  AutonomyError,
  createMandate,
  listMandates,
} from "@/server/autonomy/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "autonomy:read");
  if (!guard.ok) return guard.response;
  return NextResponse.json(await localizePayload({
    mandates: await listMandates(pool, organizationId as string),
  }));
});

/** Create a mandate: owner only, password + MFA verified in the service. */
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
    const mandate = await createMandate(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      body,
    });
    return NextResponse.json(await localizePayload({ mandate }), { status: 201 });
  } catch (error) {
    if (error instanceof AutonomyError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
