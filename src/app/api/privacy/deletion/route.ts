import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { enqueueOperatorTask } from "@/server/operator/service";
import { privacyErrorResponse } from "@/server/privacy/http";
import {
  requestOrganizationDeletion,
  requestUserDeletion,
} from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Request account or organization deletion. Password (+MFA) confirmed,
 * grace period with cancellation, purge by OPERATOR purge-deleted.
 * Organization deletion requires typing the exact organization name.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const metadata = requestMetadata(request);
  try {
    const result =
      body.scope === "organization"
        ? await requestOrganizationDeletion(context.pool, {
            userId: context.user.id,
            organizationId: body.organizationId,
            confirmationName: body.confirmationName,
            password: body.password,
            code: body.code,
            metadata,
          })
        : body.scope === "user"
          ? await requestUserDeletion(context.pool, {
              userId: context.user.id,
              password: body.password,
              code: body.code,
              metadata,
            })
          : null;
    if (!result) {
      return await jsonError(400, "Zakres usunięcia musi być organization albo user.");
    }
    if (result.anchorOrganizationId) {
      await enqueueOperatorTask(context.pool, {
        organizationId: result.anchorOrganizationId,
        kind: "purge-deleted",
        payload: { deletionRequestId: result.requestId, scope: result.scope },
        scheduledFor: new Date(result.scheduledFor),
        idempotencyKey: `purge-deleted:${result.requestId}`,
        createdByKind: "human",
        actorUserId: context.user.id,
      });
    }
    return NextResponse.json(await localizePayload({ deletion: result }), { status: 201 });
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
