import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  decideDecisionPackage,
  StrategyError,
} from "@/server/strategy/service";

const DECISIONS = ["accepted", "rejected", "deferred"] as const;

/**
 * Human decision on a CEO package. Audited and recorded as a verified
 * strategy_outcome experience for the collective memory.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "agents:run");
  if (!guard.ok) return guard.response;
  const decision = body.decision;
  if (
    typeof decision !== "string" ||
    !(DECISIONS as readonly string[]).includes(decision)
  ) {
    return jsonError(
      400,
      "Decyzja musi być jedną z: accepted, rejected, deferred.",
    );
  }
  const reason =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 1000)
      : null;
  const { id } = await context.params;
  try {
    const pkg = await decideDecisionPackage(pool, {
      organizationId: body.organizationId as string,
      packageId: id,
      actorUserId: guard.user.id,
      decision: decision as (typeof DECISIONS)[number],
      reason,
    });
    if (!pkg) return jsonError(404, "Nie znaleziono pakietu decyzyjnego.");
    return NextResponse.json({ package: pkg });
  } catch (error) {
    if (error instanceof StrategyError) {
      return jsonError(error.status, error.message);
    }
    return jsonError(
      500,
      error instanceof Error ? error.message : "Decyzja nie została zapisana.",
    );
  }
}
