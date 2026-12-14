import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import { correctTransactionCategory } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Human category correction — the teaching signal. With a counterparty
 * it creates/updates an explicit active rule so the next transaction
 * from that counterparty is classified automatically.
 */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body || typeof body.category !== "string") {
    return await jsonError(400, "Podaj kategorię transakcji.");
  }
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "documents:write",
  );
  if (!guard.ok) return guard.response;
  try {
    const { id } = await context.params;
    const result = await correctTransactionCategory(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      transactionId: id,
      category: body.category,
    });
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});
