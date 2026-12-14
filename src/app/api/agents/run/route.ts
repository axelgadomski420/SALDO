import { NextResponse } from "next/server";
import { AGENTS, type AgentId } from "@/domain/agents";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { runAgents } from "@/server/agents/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Run rule-based agents over the Digital Twin. Agents only analyze and
 * warn — they never execute financial operations. Optional AI explanations
 * (explainWithAi) go through the AI Router with internal aggregates and
 * are skipped silently when no provider is configured.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;

  const known = new Set(AGENTS.map((a) => a.id));
  let agentIds: AgentId[] = AGENTS.map((a) => a.id);
  if (body.agents !== undefined) {
    if (
      !Array.isArray(body.agents) ||
      body.agents.some((a) => typeof a !== "string" || !known.has(a as AgentId))
    ) {
      return await jsonError(400, `Nieznany agent. Dostępni: ${AGENTS.map((a) => a.id).join(", ")}.`);
    }
    agentIds = [...new Set(body.agents as AgentId[])];
    if (agentIds.length === 0) {
      return await jsonError(400, "Wybierz co najmniej jednego agenta.");
    }
  }

  const runs = await runAgents(pool, {
    organizationId: body.organizationId as string,
    actorUserId: guard.user.id,
    agentIds,
    explainWithAi: body.explainWithAi === true,
  });
  return NextResponse.json(await localizePayload({ runs }));
});
