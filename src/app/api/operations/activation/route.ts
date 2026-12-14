import { NextResponse } from "next/server";
import { requireUser } from "@/server/auth/http";
import { jsonError, localizePayload } from "@/server/http";
import {
  OperationsError,
  getActivationChecklist,
} from "@/server/operations/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Adaptive per-profile activation checklist:
 * GET ?organizationId= — steps depend on the organization profile
 * (PRIVATE/JDG/COMPANY/FOUNDATION) and completion is read from the
 * organization's real state.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const organizationId = new URL(request.url).searchParams.get("organizationId") ?? "";
  try {
    const checklist = await getActivationChecklist(
      context.pool,
      organizationId,
      context.user.id,
    );
    return NextResponse.json(await localizePayload({ checklist }));
  } catch (error) {
    if (error instanceof OperationsError) return await jsonError(error.status, error.message);
    throw error;
  }
});
