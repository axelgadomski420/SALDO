import { NextResponse } from "next/server";
import { agentCatalog, decideFinding, listFindings } from "@/server/agents/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";

/** Agent catalog + findings of the organization. */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const status = params.get("status");
  if (status !== null && !["open", "acknowledged", "dismissed"].includes(status)) {
    return jsonError(400, "Nieznany status ustaleń.");
  }
  const findings = await listFindings(pool, organizationId as string, status);
  return NextResponse.json({ agents: agentCatalog(), findings });
}

/** Acknowledge / dismiss / reopen a finding. */
export async function PATCH(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;
  const status = body.status;
  if (status !== "acknowledged" && status !== "dismissed" && status !== "open") {
    return jsonError(400, "Status musi być: acknowledged, dismissed albo open.");
  }
  if (typeof body.findingId !== "string" || !body.findingId) {
    return jsonError(400, "Podaj findingId.");
  }
  const updated = await decideFinding(pool, {
    organizationId: body.organizationId as string,
    findingId: body.findingId,
    actorUserId: guard.user.id,
    status,
  });
  if (!updated) return jsonError(404, "Nie znaleziono ustalenia.");
  return NextResponse.json({ ok: true });
}
