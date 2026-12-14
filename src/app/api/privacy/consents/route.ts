import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { privacyErrorResponse } from "@/server/privacy/http";
import { updateConsent } from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/** Record a consent decision (terms/privacy acceptance, marketing toggle). */
export const POST = withApiErrors(async function POST(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const consents = await updateConsent(context.pool, {
      userId: context.user.id,
      kind: body.kind,
      granted: body.granted,
      metadata: requestMetadata(request),
    });
    return NextResponse.json(await localizePayload({ consents }));
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
