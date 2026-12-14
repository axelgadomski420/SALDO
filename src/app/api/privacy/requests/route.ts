import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { privacyErrorResponse } from "@/server/privacy/http";
import {
  createPrivacyRequest,
  listPrivacyRequests,
} from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Data-subject requests (GDPR art. 12 register).
 * GET  — the signed-in user's requests with statuses and due dates.
 * POST — submit a request of any GDPR right type; the statutory 30-day
 *        response deadline is computed in the domain and stored.
 */
export const GET = withApiErrors(async function GET() {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const privacyRequests = await listPrivacyRequests(
    context.pool,
    context.user.id,
  );
  return NextResponse.json(await localizePayload({ privacyRequests }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const privacyRequests = await createPrivacyRequest(context.pool, {
      userId: context.user.id,
      type: body.type,
      note: body.note,
      organizationId: body.organizationId,
      metadata: requestMetadata(request),
    });
    return NextResponse.json(await localizePayload({ privacyRequests }), {
      status: 201,
    });
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
