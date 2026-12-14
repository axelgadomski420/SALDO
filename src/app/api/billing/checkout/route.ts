import { NextResponse } from "next/server";
import { appBaseUrl } from "@/server/auth/email";
import { createCheckoutSession } from "@/server/billing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { billingErrorResponse } from "@/server/billing/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  const guard = await guardOrganization(pool, body?.organizationId, "billing:manage");
  if (!guard.ok) return guard.response;
  try {
    const result = await createCheckoutSession(pool, {
      organizationId: body?.organizationId as string,
      actorUserId: guard.user.id,
      actorEmail: guard.user.email,
      baseUrl: appBaseUrl(request),
    });
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    return await billingErrorResponse(error);
  }
});
