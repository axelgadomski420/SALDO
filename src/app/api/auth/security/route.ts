import { NextResponse } from "next/server";
import { validateSessionIdleTimeout } from "@/domain/auth";
import { securityStatus } from "@/server/auth/account";
import { appendAuthAudit } from "@/server/auth/audit";
import { authErrorResponse, requireUser } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET() {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  try {
    return NextResponse.json(await localizePayload({ security: await securityStatus(ctx.pool, ctx.user.id) }));
  } catch (error) { return await authErrorResponse(error); }
});

export const PUT = withApiErrors(async function PUT(request: Request) {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  const validation = validateSessionIdleTimeout(body.sessionIdleTimeoutMinutes);
  if (!validation.ok) return await jsonError(400, validation.error ?? "Nieprawidłowy limit.");
  await ctx.pool.query(
    "update users set session_idle_timeout_minutes = $2 where id = $1",
    [ctx.user.id, validation.minutes],
  );
  await appendAuthAudit(ctx.pool, {
    userId: ctx.user.id,
    action: "session.idle_timeout_updated",
    subject: ctx.user.id,
    details: { minutes: validation.minutes },
  });
  return NextResponse.json(await localizePayload({ security: await securityStatus(ctx.pool, ctx.user.id) }));
});
