import { NextResponse } from "next/server";
import { revokeOtherSessions } from "@/server/auth/account";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(request: Request) {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  const revoked = await revokeOtherSessions(
    ctx.pool, ctx.user.id, ctx.user.sessionId, requestMetadata(request));
  return NextResponse.json(await localizePayload({ ok: true, revoked }));
});
