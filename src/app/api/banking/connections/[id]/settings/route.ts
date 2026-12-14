import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import { setSyncInterval } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

/** OPERATOR sync schedule interval per connection (6–168 h, PSD2 limit). */
export const PATCH = withApiErrors(async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body || typeof body.syncIntervalHours !== "number") {
    return await jsonError(400, "Podaj interwał synchronizacji w godzinach.");
  }
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "organization:manage",
  );
  if (!guard.ok) return guard.response;
  try {
    const { id } = await context.params;
    const connection = await setSyncInterval(pool, {
      organizationId: body.organizationId as string,
      connectionId: id,
      syncIntervalHours: body.syncIntervalHours,
    });
    return NextResponse.json(await localizePayload({ connection }));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});
