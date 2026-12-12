import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { allocateDonation } from "@/server/ngo/service";

/** Explicitly allocates (part of) a donation to a grant project. */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json({ error: "Nieprawidłowe dane JSON." }, { status: 400 });
  }
  try {
    const donation = await allocateDonation(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body,
    );
    return NextResponse.json({ donation });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
