import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { setDeadlineDone } from "@/server/ngo/service";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const PATCH = withApiErrors(async function PATCH(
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
    const deadline = await setDeadlineDone(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body.done === true,
    );
    if (!deadline) {
      return NextResponse.json(
        await localizePayload({ error: "Nie znaleziono terminu." }),
        { status: 404 },
      );
    }
    return NextResponse.json(await localizePayload({ deadline }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
