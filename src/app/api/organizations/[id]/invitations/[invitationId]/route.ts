import { NextResponse } from "next/server";
import { revokeInvitation } from "@/server/auth/members";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse } from "@/server/auth/http";
import { memberContext } from "../../memberContext";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const DELETE = withApiErrors(async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; invitationId: string }> },
) {
  const params = await context.params;
  const ctx = await memberContext(Promise.resolve({ id: params.id }));
  if (!ctx.ok) return ctx.response;
  try {
    await revokeInvitation(ctx.pool, ctx.actor, ctx.organizationId,
      params.invitationId, requestMetadata(request));
    return NextResponse.json(await localizePayload({ ok: true }));
  } catch (error) { return await authErrorResponse(error); }
});
