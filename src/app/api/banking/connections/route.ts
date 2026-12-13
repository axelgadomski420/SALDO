import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { appBaseUrl, bankingErrorResponse } from "@/server/banking/http";
import {
  bankingProviderConfigured,
  connectionView,
  listConnections,
  startConsent,
} from "@/server/banking/service";

/**
 * Bank connections (read-only AIS). GET lists connections and whether a
 * provider is configured on the server; POST starts the provider consent
 * flow and returns the redirect URL. No bank credentials ever pass
 * through SALDO — consent happens at the bank via the provider.
 */
export async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  const connections = await listConnections(pool, organizationId as string);
  return NextResponse.json(await localizePayload({
    providerConfigured: bankingProviderConfigured(),
    connections: connections.map(connectionView),
  }));
}

export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "organization:manage",
  );
  if (!guard.ok) return guard.response;
  try {
    const result = await startConsent(pool, {
      organizationId: body.organizationId as string,
      actorUserId: guard.user.id,
      returnToBase: appBaseUrl(request),
    });
    return NextResponse.json(await localizePayload(result), { status: 201 });
  } catch (error) {
    return await bankingErrorResponse(error);
  }
}
