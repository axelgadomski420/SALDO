import { NextResponse } from "next/server";
import { changeMemberRole, removeMember } from "@/server/auth/members";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { memberContext } from "../../memberContext";
import { withApiErrors } from "@/server/apiErrors";

export const PATCH = withApiErrors(async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; userId: string }> },
) {
  const params = await context.params;
  const ctx = await memberContext(Promise.resolve({ id: params.id }));
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    await changeMemberRole(ctx.pool, ctx.actor, ctx.organizationId,
      params.userId, body.role, requestMetadata(request));
    return NextResponse.json(await localizePayload({ ok: true }));
  } catch (error) { return await authErrorResponse(error); }
});

export const DELETE = withApiErrors(async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; userId: string }> },
) {
  const params = await context.params;
  const ctx = await memberContext(Promise.resolve({ id: params.id }));
  if (!ctx.ok) return ctx.response;
  try {
    await removeMember(ctx.pool, ctx.actor, ctx.organizationId,
      params.userId, requestMetadata(request));
    return NextResponse.json(await localizePayload({ ok: true }));
  } catch (error) { return await authErrorResponse(error); }
});
