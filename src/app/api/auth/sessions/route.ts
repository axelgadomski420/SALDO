import { NextResponse } from "next/server";
import { listSessions } from "@/server/auth/account";
import { requireUser } from "@/server/auth/http";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET() {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  return NextResponse.json(await localizePayload({
    sessions: await listSessions(ctx.pool, ctx.user.id, ctx.user.sessionId),
  }));
});
