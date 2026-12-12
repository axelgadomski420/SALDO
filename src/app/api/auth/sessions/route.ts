import { NextResponse } from "next/server";
import { listSessions } from "@/server/auth/account";
import { requireUser } from "@/server/auth/http";

export async function GET() {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  return NextResponse.json({
    sessions: await listSessions(ctx.pool, ctx.user.id, ctx.user.sessionId),
  });
}
