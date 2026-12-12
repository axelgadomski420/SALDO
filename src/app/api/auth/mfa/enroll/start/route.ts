import { NextResponse } from "next/server";
import { startMfaEnrollment } from "@/server/auth/account";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse, requireUser, str } from "@/server/auth/http";
import { jsonError, readJsonBody } from "@/server/http";

export async function POST(request: Request) {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    return NextResponse.json({ enrollment: await startMfaEnrollment(ctx.pool, ctx.user.id, { password: str(body.password), code: str(body.code) || undefined }, requestMetadata(request)) });
  } catch (error) { return authErrorResponse(error); }
}
