import { NextResponse } from "next/server";
import { getAuthSettings, updateAuthSettings } from "@/server/auth/members";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse } from "@/server/auth/http";
import { jsonError, readJsonBody } from "@/server/http";
import { memberContext } from "../memberContext";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  return NextResponse.json({ settings: await getAuthSettings(ctx.pool, ctx.organizationId) });
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    const settings = await updateAuthSettings(
      ctx.pool, ctx.actor, ctx.organizationId, body, requestMetadata(request));
    return NextResponse.json({ settings });
  } catch (error) { return authErrorResponse(error); }
}
