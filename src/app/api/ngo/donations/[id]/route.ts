import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { updateDonation } from "@/server/ngo/service";

export async function PATCH(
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
    const donation = await updateDonation(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body,
    );
    if (!donation) {
      return NextResponse.json(
        { error: "Nie znaleziono darowizny." },
        { status: 404 },
      );
    }
    return NextResponse.json({ donation });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
