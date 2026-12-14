import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  MemoryError,
  createMemory,
  createProposal,
  listMemory,
  transitionProposal,
  updateMemory,
} from "@/server/memory/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * EXPERIENCE & MEMORY ENGINE (Etap A, prompt 3.0).
 * GET  ?organizationId=&q=&type=  records, conflicts, quality, proposals
 * POST actions: create | update | proposal-create | proposal-transition
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "memory:read");
  if (!guard.ok) return guard.response;
  try {
    const data = await listMemory(
      pool,
      organizationId as string,
      params.get("q") ?? "",
      params.get("type") ?? "",
    );
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof MemoryError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "memory:manage");
  if (!guard.ok) return guard.response;
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (body.action) {
      case "create":
        return NextResponse.json(
          await localizePayload(await createMemory(pool, orgId, userId, body)),
          { status: 201 },
        );
      case "update":
        return NextResponse.json(
          await localizePayload(await updateMemory(pool, orgId, userId, body)),
        );
      case "proposal-create":
        return NextResponse.json(
          await localizePayload(await createProposal(pool, orgId, userId, body)),
          { status: 201 },
        );
      case "proposal-transition":
        return NextResponse.json(
          await localizePayload(
            await transitionProposal(pool, orgId, userId, body),
          ),
        );
      default:
        return await jsonError(400, "Nieznana akcja pamięci.");
    }
  } catch (error) {
    if (error instanceof MemoryError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
