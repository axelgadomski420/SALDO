import { NextResponse } from "next/server";
import {
  AccountingError,
  approveProposal,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Approve a posting proposal: deterministic validation, then the journal
 * entry. The approver may override the cost account; that choice becomes
 * the learned counterparty rule.
 */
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
    const proposal = await approveProposal(pool, {
      organizationId: body.organizationId as string,
      proposalId: id,
      actorUserId: guard.user.id,
      costAccountCode:
        typeof body.costAccountCode === "string" && body.costAccountCode
          ? body.costAccountCode
          : null,
    });
    return NextResponse.json(await localizePayload({ proposal }));
  } catch (error) {
    if (error instanceof AccountingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
