import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { createProject, listProjects } from "@/server/ngo/service";

export async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  try {
    const projects = await listProjects(guard.pool, guard.organizationId);
    return NextResponse.json({ projects });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json({ error: "Nieprawidłowe dane JSON." }, { status: 400 });
  }
  try {
    const created = await createProject(
      guard.pool,
      guard.organizationId,
      guard.userId,
      body,
    );
    return NextResponse.json({ project: created }, { status: 201 });
  } catch (error) {
    return ngoErrorResponse(error);
  }
}
