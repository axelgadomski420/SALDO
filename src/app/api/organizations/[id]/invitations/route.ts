import { NextResponse } from "next/server";
import { inviteMember } from "@/server/auth/members";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse, str } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { memberContext } from "../memberContext";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    const result = await inviteMember(
      ctx.pool, ctx.actor, ctx.organizationId,
      { email: str(body.email), role: body.role },
      request, requestMetadata(request),
    );
    return NextResponse.json(
      await localizePayload({ ok: true, invitationId: result.invitationId, deliveryStatus: result.delivery.status }),
      { status: 201 },
    );
  } catch (error) { return await authErrorResponse(error); }
});
