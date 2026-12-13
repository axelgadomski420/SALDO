import { NextResponse } from "next/server";
import { actorInOrganization, type ActorContext } from "@/server/auth/members";
import { requireUser } from "@/server/auth/http";
import { jsonError } from "@/server/http";
import type { Pool } from "pg";

type Ctx =
  | { ok: true; pool: Pool; actor: ActorContext; organizationId: string }
  | { ok: false; response: NextResponse };

export async function memberContext(
  params: Promise<{ id: string }>,
): Promise<Ctx> {
  const ctx = await requireUser();
  if (!ctx.ok) return ctx;
  const { id } = await params;
  const actor = await actorInOrganization(ctx.pool, ctx.user.id, id);
  if (!actor) {
    return { ok: false, response: await jsonError(404, "Nie znaleziono organizacji.") };
  }
  return { ok: true, pool: ctx.pool, actor, organizationId: id };
}
