import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { updateTranche } from "@/server/ngo/service";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const PATCH = withApiErrors(async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; trancheId: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id, trancheId } = await context.params;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(await localizePayload({ error: "Nieprawidłowe dane JSON." }), { status: 400 });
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
        await localizePayload({ error: "Nie znaleziono transzy." }),
        { status: 404 },
      );
    }
    return NextResponse.json(await localizePayload({ tranche }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
