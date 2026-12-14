import { NextResponse } from "next/server";
import { isValidNip } from "@/domain/organizations";
import { appendAudit } from "@/server/audit";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { KsefClient, KsefError, isKsefEnvironment } from "@/server/ksef/client";
import {
  connectionStatus,
  getConnection,
  organizationNip,
} from "@/server/ksef/connections";
import { credentialKey, encryptCredential } from "@/server/ksef/credentials";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Connect KSeF: the token is verified by a real authentication against the
 * chosen environment before anything is stored; status "connected" is set
 * only after that succeeds. The token is stored AES-256-GCM encrypted.
 */
export const POST = withApiErrors(async function POST(request: Request) {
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
  const organizationId = body.organizationId as string;

  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token) return await jsonError(400, "Podaj token KSeF.");
  const environment = isKsefEnvironment(body.environment)
    ? body.environment
    : null;
  if (!environment) {
    return await jsonError(400, "Wybierz środowisko KSeF: test, demo albo prod.");
  }
  const nip = await organizationNip(pool, organizationId);
  if (!nip || !isValidNip(nip)) {
    return await jsonError(
      400,
      "Organizacja nie ma poprawnego NIP — KSeF uwierzytelnia w kontekście NIP. Uzupełnij NIP organizacji.",
    );
  }

  let encryptedToken: string;
  try {
    encryptedToken = encryptCredential(token, credentialKey());
  } catch (error) {
    if (error instanceof KsefError) return await jsonError(error.status, error.message);
    throw error;
  }

  try {
    await new KsefClient({ environment }).authenticate(nip, token);
  } catch (error) {
    if (error instanceof KsefError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into ksef_connections
         (organization_id, nip, encrypted_token, environment, status,
          last_verified_at, last_error, created_by)
       values ($1, $2, $3, $4, 'connected', now(), null, $5)
       on conflict (organization_id) do update set
         nip = excluded.nip,
         encrypted_token = excluded.encrypted_token,
         environment = excluded.environment,
         status = 'connected',
         last_verified_at = now(),
         last_error = null,
         updated_at = now()`,
      [organizationId, nip, encryptedToken, environment, guard.user.id],
    );
    await appendAudit(client, {
      organizationId,
      actor: guard.user.id,
      action: "integration.ksef.connected",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: { environment, nip },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return NextResponse.json(await localizePayload({
    connection: connectionStatus(await getConnection(pool, organizationId)),
  }));
});
