import { NextResponse } from "next/server";
import { startMfaEnrollment } from "@/server/auth/account";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse, requireUser, str } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(request: Request) {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    return NextResponse.json(await localizePayload({ enrollment: await startMfaEnrollment(ctx.pool, ctx.user.id, { password: str(body.password), code: str(body.code) || undefined }, requestMetadata(request)) }));
  } catch (error) { return await authErrorResponse(error); }
});
