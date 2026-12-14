import { NextResponse } from "next/server";
import { agentCatalog, agentEffectiveness, decideFinding, listFindings } from "@/server/agents/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Agent catalog + findings of the organization. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const status = params.get("status");
  if (status !== null && !["open", "acknowledged", "dismissed"].includes(status)) {
    return await jsonError(400, "Nieznany status ustaleń.");
  }
  const findings = await listFindings(pool, organizationId as string, status);
  const effectiveness = await agentEffectiveness(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ agents: agentCatalog(), findings, effectiveness }));
});

/** Acknowledge / dismiss / reopen a finding. */
export const PATCH = withApiErrors(async function PATCH(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;
  const status = body.status;
  if (status !== "acknowledged" && status !== "dismissed" && status !== "open") {
    return await jsonError(400, "Status musi być: acknowledged, dismissed albo open.");
  }
  if (typeof body.findingId !== "string" || !body.findingId) {
    return await jsonError(400, "Podaj findingId.");
  }
  const updated = await decideFinding(pool, {
    organizationId: body.organizationId as string,
    findingId: body.findingId,
    actorUserId: guard.user.id,
    status,
  });
  if (!updated) return await jsonError(404, "Nie znaleziono ustalenia.");
  return NextResponse.json(await localizePayload({ ok: true }));
});
