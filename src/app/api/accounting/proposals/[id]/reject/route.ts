import { NextResponse } from "next/server";
import {
  AccountingError,
  rejectProposal,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Reject a proposal with a reason; the outcome feeds agent memory. */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ledger:post");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  try {
    const proposal = await rejectProposal(pool, {
      organizationId: body.organizationId as string,
      proposalId: id,
      actorUserId: guard.user.id,
      reason: typeof body.reason === "string" ? body.reason : "",
    });
    return NextResponse.json(await localizePayload({ proposal }));
  } catch (error) {
    if (error instanceof AccountingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
