import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { LearningError, decideTuningProposal } from "@/server/learning/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Human decision on a tuning proposal. Approval activates the bounded
 * priority parameter as a new version; a second decision is a 409.
 */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "learning:manage",
  );
  if (!guard.ok) return guard.response;
  if (body.decision !== "approved" && body.decision !== "rejected") {
    return await jsonError(400, "Decyzja musi być „approved” albo „rejected”.");
  }
  const { id } = await context.params;
  try {
    const result = await decideTuningProposal(pool, {
      organizationId: body.organizationId as string,
      proposalId: id,
      actorUserId: guard.user.id,
      decision: body.decision,
    });
    if (!result) return await jsonError(404, "Nie znaleziono propozycji.");
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof LearningError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
