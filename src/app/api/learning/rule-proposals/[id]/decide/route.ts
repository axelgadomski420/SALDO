import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  LearningError,
  decideRuleProposal,
} from "@/server/learning/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Human decision on a rule proposal. Approving a categorisation
 * proposal creates the explicit rule; advisory proposals only record
 * the decision (owner still creates the mandate / changes sequence).
 */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (
    !body ||
    (body.decision !== "approved" && body.decision !== "rejected")
  ) {
    return await jsonError(400, "Decyzja: approved albo rejected.");
  }
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "learning:manage",
  );
  if (!guard.ok) return guard.response;
  try {
    const { id } = await context.params;
    const proposal = await decideRuleProposal(pool, {
      organizationId: body.organizationId as string,
      proposalId: id,
      actorUserId: guard.user.id,
      decision: body.decision,
    });
    if (!proposal) {
      return await jsonError(404, "Nie znaleziono propozycji reguły.");
    }
    return NextResponse.json(await localizePayload({ proposal }));
  } catch (error) {
    if (error instanceof LearningError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
