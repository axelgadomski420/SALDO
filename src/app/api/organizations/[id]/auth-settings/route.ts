import { NextResponse } from "next/server";
import { getAuthSettings, updateAuthSettings } from "@/server/auth/members";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { memberContext } from "../memberContext";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  return NextResponse.json(await localizePayload({ settings: await getAuthSettings(ctx.pool, ctx.organizationId) }));
});

export const PUT = withApiErrors(async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    const settings = await updateAuthSettings(
      ctx.pool, ctx.actor, ctx.organizationId, body, requestMetadata(request));
    return NextResponse.json(await localizePayload({ settings }));
  } catch (error) { return await authErrorResponse(error); }
});
