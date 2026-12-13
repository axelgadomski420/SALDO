import { NextResponse } from "next/server";
import type { Pool } from "pg";
import type { Permission } from "@/domain/organizations";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { NgoError } from "@/server/ngo/service";

export { readJsonBody };

/**
 * Shared guard for /api/ngo/* — configured database (honest 503), session,
 * tenant boundary (unknown or foreign organization → 404) and the
 * ngo:read / ngo:manage permission.
 */
export async function ngoGuard(
  request: Request,
  permission: Permission,
): Promise<
  | { ok: true; pool: Pool; userId: string; organizationId: string }
  | { ok: false; response: NextResponse }
> {
  const pool = getPool();
  if (!pool) return { ok: false, response: await databaseNotConfigured() };
  const organizationId = new URL(request.url).searchParams.get(
    "organizationId",
  );
  const guard = await guardOrganization(pool, organizationId, permission);
  if (!guard.ok) return { ok: false, response: guard.response };
  return {
    ok: true,
    pool,
    userId: guard.user.id,
    organizationId: organizationId as string,
  };
}

export async function ngoErrorResponse(error: unknown): Promise<NextResponse> {
  if (error instanceof NgoError) {
    return await jsonError(error.status, error.message, {
      ...(error.errors ? { errors: error.errors } : {}),
    });
  }
  throw error;
}
