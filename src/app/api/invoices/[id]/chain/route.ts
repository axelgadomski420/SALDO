import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { UUID_PATTERN } from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { correctionChain } from "@/server/invoices";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Correction chain: root original + all corrections in order. */
export const GET = withApiErrors(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const { id } = await params;
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  if (!UUID_PATTERN.test(id)) return await jsonError(404, "Nie znaleziono faktury.");
  const chain = await correctionChain(pool, organizationId as string, id);
  if (!chain) return await jsonError(404, "Nie znaleziono faktury.");
  return NextResponse.json(await localizePayload({ chain }));
});
