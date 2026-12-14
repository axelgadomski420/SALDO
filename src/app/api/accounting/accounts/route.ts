import { NextResponse } from "next/server";
import {
  AccountingError,
  createAccount,
  listAccounts,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Chart of accounts (template seeded idempotently on first read). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  const accounts = await listAccounts(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ accounts }));
});

/** Add a custom account. System accounts are never deletable. */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "ledger:post");
  if (!guard.ok) return guard.response;
  try {
    const account = await createAccount(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      code: body.code,
      name: body.name,
      kind: body.kind,
    });
    return NextResponse.json(await localizePayload({ account }), { status: 201 });
  } catch (error) {
    if (error instanceof AccountingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
