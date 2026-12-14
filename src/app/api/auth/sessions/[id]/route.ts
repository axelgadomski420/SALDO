import { NextResponse } from "next/server";
import { revokeSession } from "@/server/auth/account";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { clearSessionCookie, jsonError, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const DELETE = withApiErrors(async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  const { id } = await context.params;
  const revoked = await revokeSession(ctx.pool, ctx.user.id, id, requestMetadata(request));
  if (!revoked) return await jsonError(404, "Nie znaleziono sesji.");
  const response = NextResponse.json(await localizePayload({ ok: true }));
  if (id === ctx.user.sessionId) clearSessionCookie(response);
  return response;
});
