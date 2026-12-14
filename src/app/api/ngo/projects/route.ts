import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { createProject, listProjects } from "@/server/ngo/service";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  try {
    const projects = await listProjects(guard.pool, guard.organizationId);
    return NextResponse.json(await localizePayload({ projects }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(await localizePayload({ error: "Nieprawidłowe dane JSON." }), { status: 400 });
  }
  try {
    const created = await createProject(
      guard.pool,
      guard.organizationId,
      guard.userId,
      body,
    );
    return NextResponse.json(await localizePayload({ project: created }), { status: 201 });
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
