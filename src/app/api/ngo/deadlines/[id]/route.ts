import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { setDeadlineDone } from "@/server/ngo/service";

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
    const deadline = await setDeadlineDone(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body.done === true,
    );
    if (!deadline) {
      return NextResponse.json(
        { error: "Nie znaleziono terminu." },
        { status: 404 },
      );
    }
    return NextResponse.json({ deadline });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
