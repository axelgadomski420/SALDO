import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  listTuningProposals,
  refreshTuningProposals,
} from "@/server/learning/service";

const STATUSES = ["proposed", "approved", "rejected"];

/** Tuning proposals with shadow backtests, awaiting a human decision. */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "learning:read");
  if (!guard.ok) return guard.response;
  const status = params.get("status");
  if (status !== null && !STATUSES.includes(status)) {
    return jsonError(400, "Nieznany status propozycji.");
  }
  const proposals = await listTuningProposals(
    pool,
    organizationId as string,
    status,
  );
  return NextResponse.json({ proposals });
}

/** Run a LEARNING review now: fresh proposals from decided findings. */
export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "learning:manage",
  );
  if (!guard.ok) return guard.response;
  const review = await refreshTuningProposals(pool, {
    organizationId: body.organizationId as string,
    actorUserId: guard.user.id,
  });
  const proposals = await listTuningProposals(
    pool,
    body.organizationId as string,
    null,
  );
  return NextResponse.json({ ...review, proposals });
}
