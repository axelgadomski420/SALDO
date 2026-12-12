import { NextResponse } from "next/server";
import { changeMemberRole, removeMember } from "@/server/auth/members";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse } from "@/server/auth/http";
import { jsonError, readJsonBody } from "@/server/http";
import { memberContext } from "../../memberContext";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; userId: string }> },
) {
  const params = await context.params;
  const ctx = await memberContext(Promise.resolve({ id: params.id }));
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    await changeMemberRole(ctx.pool, ctx.actor, ctx.organizationId,
      params.userId, body.role, requestMetadata(request));
    return NextResponse.json({ ok: true });
  } catch (error) { return authErrorResponse(error); }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; userId: string }> },
) {
  const params = await context.params;
  const ctx = await memberContext(Promise.resolve({ id: params.id }));
  if (!ctx.ok) return ctx.response;
  try {
    await removeMember(ctx.pool, ctx.actor, ctx.organizationId,
      params.userId, requestMetadata(request));
    return NextResponse.json({ ok: true });
  } catch (error) { return authErrorResponse(error); }
}
