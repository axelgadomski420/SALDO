import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard } from "@/server/ngo/guard";
import { deleteAllocation } from "@/server/ngo/service";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const DELETE = withApiErrors(async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; allocationId: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id, allocationId } = await context.params;
  try {
    const deleted = await deleteAllocation(
      guard.pool,
      guard.organizationId,
      id,
      allocationId,
      guard.userId,
    );
    if (!deleted) {
      return NextResponse.json(
        await localizePayload({ error: "Nie znaleziono alokacji." }),
        { status: 404 },
      );
    }
    return NextResponse.json(await localizePayload({ deleted: true }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
