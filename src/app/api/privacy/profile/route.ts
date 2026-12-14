import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { privacyErrorResponse } from "@/server/privacy/http";
import { updateDisplayName } from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * GDPR art. 16 rectification: correct the account holder's display name.
 * The e-mail address is the sign-in identifier and changes only through
 * the verified e-mail flow, never through this endpoint.
 */
export const PATCH = withApiErrors(async function PATCH(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const profile = await updateDisplayName(context.pool, {
      userId: context.user.id,
      displayName: body.displayName,
      metadata: requestMetadata(request),
    });
    return NextResponse.json(await localizePayload({ profile }));
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
