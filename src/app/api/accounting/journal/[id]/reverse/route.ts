import { NextResponse } from "next/server";
import {
  AccountingError,
  reverseJournalEntry,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Correct an entry with a reversing entry. A closed period is never
 * edited — the reversal then lands in the current open period.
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
    const result = await reverseJournalEntry(pool, {
      organizationId: body.organizationId as string,
      entryId: id,
      actorUserId: guard.user.id,
      reason: typeof body.reason === "string" ? body.reason : "",
    });
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof AccountingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
