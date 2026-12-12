import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import {
  decideMatch,
  listMatches,
  proposeMatches,
} from "@/server/banking/service";

/**
 * Match proposals between bank transactions and invoices. GET lists
 * proposals; POST with {action:"propose"} (re)generates them for
 * unmatched transactions, POST with {matchId, decision} confirms or
 * rejects one. Nothing is booked automatically.
 */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  const status = url.searchParams.get("status") ?? "proposed";
  if (!["proposed", "confirmed", "rejected"].includes(status)) {
    return jsonError(400, "Nieznany status dopasowań.");
  }
  const matches = await listMatches(pool, organizationId as string, status);
  return NextResponse.json({ matches });
}

export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "documents:write",
  );
  if (!guard.ok) return guard.response;
  try {
    if (body.action === "propose") {
      const proposed = await proposeMatches(pool, {
        organizationId: body.organizationId as string,
      });
      return NextResponse.json({ proposed });
    }
    if (
      typeof body.matchId === "string" &&
      (body.decision === "confirmed" || body.decision === "rejected")
    ) {
      await decideMatch(pool, {
        organizationId: body.organizationId as string,
        actorUserId: guard.user.id,
        matchId: body.matchId,
        decision: body.decision,
      });
      return NextResponse.json({ ok: true });
    }
    return jsonError(
      400,
      "Podaj action=propose albo matchId i decision (confirmed/rejected).",
    );
  } catch (error) {
    return bankingErrorResponse(error);
  }
}
