import { NextResponse } from "next/server";
import { generateBriefing } from "@/server/briefing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Generate today's briefing now. Idempotent per local date: a repeat call
 * returns the existing briefing unless force=true (audited regeneration).
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "briefing:manage",
  );
  if (!guard.ok) return guard.response;
  const result = await generateBriefing(pool, {
    organizationId: body.organizationId as string,
    actorUserId: guard.user.id,
    force: body.force === true,
    explainWithAi: body.explainWithAi === true,
  });
  return NextResponse.json(await localizePayload(result), { status: result.created ? 201 : 200 });
});
