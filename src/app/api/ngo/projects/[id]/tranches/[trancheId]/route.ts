import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { updateTranche } from "@/server/ngo/service";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; trancheId: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id, trancheId } = await context.params;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json({ error: "Nieprawidłowe dane JSON." }, { status: 400 });
  }
  try {
    const tranche = await updateTranche(
      guard.pool,
      guard.organizationId,
      id,
      trancheId,
      guard.userId,
      body,
    );
    if (!tranche) {
      return NextResponse.json(
        { error: "Nie znaleziono transzy." },
        { status: 404 },
      );
    }
    return NextResponse.json({ tranche });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
