import { NextResponse } from "next/server";
import { LEGAL_DISCLAIMER, validateLegalChangeInput } from "@/domain/legal";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  ScoutLegalError,
  createLegalChange,
  listLegalChanges,
} from "@/server/scout-legal/service";
import { withApiErrors } from "@/server/apiErrors";

/** Legal-change registry: verified seed + organization entries. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get(
    "organizationId",
  );
  const guard = await guardOrganization(pool, organizationId, "legal:read");
  if (!guard.ok) return guard.response;
  const changes = await listLegalChanges(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ disclaimer: LEGAL_DISCLAIMER, changes }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  const organizationId = body?.organizationId;
  const guard = await guardOrganization(pool, organizationId, "legal:manage");
  if (!guard.ok) return guard.response;
  const validation = validateLegalChangeInput(body ?? {});
  if (!validation.ok) {
    return await jsonError(400, "Popraw dane zmiany prawnej.", {
      errors: validation.errors,
    });
  }
  try {
    const change = await createLegalChange(pool, {
      organizationId: organizationId as string,
      actorUserId: guard.user.id,
      value: validation.value,
    });
    return NextResponse.json(await localizePayload({ change }), { status: 201 });
  } catch (error) {
    if (error instanceof ScoutLegalError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
