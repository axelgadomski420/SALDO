import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import { completeConsent, connectionView } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Consent callback: the banking page calls this after the provider
 * redirect back to SALDO, with the one-time state from the return URL.
 * The connection activates only on provider confirmation.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body || typeof body.state !== "string") {
    return NextResponse.json(
      await localizePayload({ error: "Brak parametru zgody (state)." }),
      { status: 400 },
    );
  }
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "organization:manage",
  );
  if (!guard.ok) return guard.response;
  try {
    const callbackParams: Record<string, string> = {};
    for (const key of ["redirectionId"]) {
      if (typeof body[key] === "string") callbackParams[key] = body[key];
    }
    const { connection, sync } = await completeConsent(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      state: body.state,
      callbackParams,
    });
    return NextResponse.json(await localizePayload({ connection: connectionView(connection), sync }));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});
