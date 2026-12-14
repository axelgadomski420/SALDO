import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { getProject, updateProject } from "@/server/ngo/service";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  try {
    const project = await getProject(guard.pool, guard.organizationId, id);
    if (!project) {
      return NextResponse.json(
        await localizePayload({ error: "Nie znaleziono projektu." }),
        { status: 404 },
      );
    }
    return NextResponse.json(await localizePayload({ project }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});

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
    const project = await updateProject(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body,
    );
    if (!project) {
      return NextResponse.json(
        await localizePayload({ error: "Nie znaleziono projektu." }),
        { status: 404 },
      );
    }
    return NextResponse.json(await localizePayload({ project }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
