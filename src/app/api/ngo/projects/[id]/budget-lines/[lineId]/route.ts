import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { deleteBudgetLine, updateBudgetLine } from "@/server/ngo/service";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; lineId: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id, lineId } = await context.params;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json({ error: "Nieprawidłowe dane JSON." }, { status: 400 });
  }
  try {
    const line = await updateBudgetLine(
      guard.pool,
      guard.organizationId,
      id,
      lineId,
      guard.userId,
      body,
    );
    if (!line) {
      return NextResponse.json(
        { error: "Nie znaleziono linii budżetowej." },
        { status: 404 },
      );
    }
    return NextResponse.json({ budgetLine: line });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; lineId: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id, lineId } = await context.params;
  try {
    const deleted = await deleteBudgetLine(
      guard.pool,
      guard.organizationId,
      id,
      lineId,
      guard.userId,
    );
    if (!deleted) {
      return NextResponse.json(
        { error: "Nie znaleziono linii budżetowej." },
        { status: 404 },
      );
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
