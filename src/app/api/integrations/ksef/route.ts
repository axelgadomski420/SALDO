import { NextResponse } from "next/server";
import { appendAudit } from "@/server/audit";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { connectionStatus, getConnection } from "@/server/ksef/connections";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  return NextResponse.json(await localizePayload({
    connection: connectionStatus(
      await getConnection(pool, organizationId as string),
    ),
  }));
});

export const DELETE = withApiErrors(async function DELETE(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(
    pool,
    organizationId,
    "organization:manage",
  );
  if (!guard.ok) return guard.response;

  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rowCount } = await client.query(
      "delete from ksef_connections where organization_id = $1",
      [organizationId],
    );
    if (rowCount) {
      await appendAudit(client, {
        organizationId: organizationId as string,
        actor: guard.user.id,
        action: "integration.ksef.disconnected",
        subject: organizationId as string,
        occurredAt: new Date().toISOString(),
      });
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return NextResponse.json(await localizePayload({ connection: { connected: false } }));
});
