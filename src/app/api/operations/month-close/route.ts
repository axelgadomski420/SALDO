import { NextResponse } from "next/server";
import { requireUser } from "@/server/auth/http";
import { jsonError, localizePayload } from "@/server/http";
import {
  OperationsError,
  getMonthCloseChecklist,
} from "@/server/operations/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * One-click month-close checklist: GET ?organizationId=&period=YYYY-MM
 * derives every item from real rows (posting proposals, extractions,
 * bank matches, tax obligations, cases, period state). Unknown counts
 * are reported as unknown, never as done.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId") ?? "";
  const period =
    url.searchParams.get("period") ??
    new Date().toISOString().slice(0, 7);
  try {
    const checklist = await getMonthCloseChecklist(
      context.pool,
      organizationId,
      context.user.id,
      period,
    );
    return NextResponse.json(await localizePayload({ checklist }));
  } catch (error) {
    if (error instanceof OperationsError) return await jsonError(error.status, error.message);
    throw error;
  }
});
