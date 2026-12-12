import { NextResponse } from "next/server";
import { listMembers } from "@/server/auth/members";
import { authErrorResponse } from "@/server/auth/http";
import { memberContext } from "../memberContext";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await memberContext(context.params);
  if (!ctx.ok) return ctx.response;
  try {
    return NextResponse.json(await listMembers(ctx.pool, ctx.organizationId));
  } catch (error) { return authErrorResponse(error); }
}
