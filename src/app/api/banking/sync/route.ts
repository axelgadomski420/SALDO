import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import { listConnections, syncConnection } from "@/server/banking/service";
import { BankingError } from "@/server/banking/provider";
import { withApiErrors } from "@/server/apiErrors";

/** Refresh accounts/transactions from the provider (read-only). */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "documents:write",
  );
  if (!guard.ok) return guard.response;
  try {
    const connections = await listConnections(
      pool,
      body.organizationId as string,
    );
    const connection =
      typeof body.connectionId === "string"
        ? connections.find((row) => row.id === body.connectionId)
        : connections.find((row) => row.status === "active");
    if (!connection) {
      throw new BankingError(
        404,
        "banking_connection_not_found",
        "Nie znaleziono aktywnego połączenia bankowego.",
      );
    }
    const sync = await syncConnection(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      connection,
    });
    return NextResponse.json(await localizePayload({ sync }));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});
