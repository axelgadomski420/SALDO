import { NextResponse } from "next/server";
import { AGENTS } from "@/domain/agents";
import { listExperiences } from "@/server/agents/experiences";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

const KINDS = [
  "finding_outcome",
  "forecast_outcome",
  "match_outcome",
  "extraction_correction",
  "tax_outcome",
  "posting_outcome",
  "strategy_outcome",
  "operator_outcome",
  "learning_outcome",
  "pcafe_outcome",
];
const OUTCOMES = ["pending", "confirmed", "refuted", "partial"];

/** Collective-learning experiences of the organization, with filters. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;

  const agentId = params.get("agentId");
  const kind = params.get("kind");
  const outcome = params.get("outcome");
  if (agentId !== null && !AGENTS.some((a) => a.id === agentId)) {
    return await jsonError(400, "Nieznany agent.");
  }
  if (kind !== null && !KINDS.includes(kind)) {
    return await jsonError(400, "Nieznany rodzaj doświadczenia.");
  }
  if (outcome !== null && !OUTCOMES.includes(outcome)) {
    return await jsonError(400, "Nieznany wynik doświadczenia.");
  }

  const experiences = await listExperiences(pool, organizationId as string, {
    agentId,
    kind,
    outcome,
  });
  return NextResponse.json(await localizePayload({ experiences }));
});
