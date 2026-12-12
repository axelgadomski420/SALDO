import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { getProject, updateProject } from "@/server/ngo/service";

export async function GET(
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
        { error: "Nie znaleziono projektu." },
        { status: 404 },
      );
    }
    return NextResponse.json({ project });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}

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
    const project = await updateProject(
      guard.pool,
      guard.organizationId,
      id,
      guard.userId,
      body,
    );
    if (!project) {
      return NextResponse.json(
        { error: "Nie znaleziono projektu." },
        { status: 404 },
      );
    }
    return NextResponse.json({ project });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
