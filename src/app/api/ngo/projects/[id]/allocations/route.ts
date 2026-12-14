import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { allocateCost } from "@/server/ngo/service";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Allocates a cost to a grant project. Eligibility is deterministic:
 * an ineligible cost is recorded as rejected (for the NGO agent) and the
 * endpoint answers 422 with the reasons.
 */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(await localizePayload({ error: "Nieprawidłowe dane JSON." }), { status: 400 });
  }
  try {
    const allocation = await allocateCost(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body,
    );
    return NextResponse.json(await localizePayload({ allocation }), { status: 201 });
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
