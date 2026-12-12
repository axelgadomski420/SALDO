import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { createBudgetLine } from "@/server/ngo/service";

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
    const line = await createBudgetLine(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body,
    );
    return NextResponse.json({ budgetLine: line }, { status: 201 });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
