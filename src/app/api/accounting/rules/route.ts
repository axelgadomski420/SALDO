import { NextResponse } from "next/server";
import {
  deletePostingRule,
  listPostingRules,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";

/** Learned counterparty → cost account rules (explicit and deletable). */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  const rules = await listPostingRules(pool, organizationId as string);
  return NextResponse.json({ rules });
}

export async function DELETE(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ledger:post");
  if (!guard.ok) return guard.response;
  if (typeof body.counterpartyKey !== "string" || !body.counterpartyKey) {
    return jsonError(400, "Podaj counterpartyKey reguły.");
  }
  const deleted = await deletePostingRule(pool, {
    organizationId: body.organizationId as string,
    counterpartyKey: body.counterpartyKey,
    actorUserId: guard.user.id,
  });
  if (!deleted) return jsonError(404, "Nie znaleziono reguły dekretacji.");
  return NextResponse.json({ deleted: true });
}
