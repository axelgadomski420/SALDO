import type { Pool } from "pg";
import { appendAudit } from "@/server/audit";
import { KsefClient, KsefError, planSync } from "./client.ts";
import { getConnection, ingestKsefInvoice } from "./connections.ts";
import { credentialKey, decryptCredential } from "./credentials.ts";

const MAX_SYNC_DAYS = 90; // KSeF caps the metadata date range at 100 days.
const MAX_SYNC_INVOICES = 100; // download limit is 16/min, 64/h per context

export class KsefSyncError extends Error {
  readonly status: number;
  /** True when retrying cannot help until a human configures KSeF. */
  readonly blocked: boolean;
  constructor(status: number, message: string, blocked = false) {
    super(message);
    this.status = status;
    this.blocked = blocked;
  }
}

export interface KsefSyncReport {
  days: number;
  found: number;
  downloaded: number;
  stored: number;
  duplicates: number;
  errors: { ksefNumber: string; error: string }[];
  truncated: boolean;
}

/**
 * Download purchase invoices from the last N days into the document
 * pipeline (read-only against KSeF). Idempotent by KSeF number; one bad
 * invoice does not abort the batch, an authentication failure does.
 * Shared by the manual endpoint and the OPERATOR queue.
 */
export async function syncKsefPurchases(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; days?: number },
): Promise<KsefSyncReport> {
  const { organizationId } = input;
  const requestedDays = Number(input.days ?? 30);
  const days = Number.isFinite(requestedDays)
    ? Math.min(MAX_SYNC_DAYS, Math.max(1, Math.floor(requestedDays)))
    : 30;

  const connection = await getConnection(pool, organizationId);
  if (!connection || connection.status !== "connected") {
    throw new KsefSyncError(
      409,
      "KSeF nie jest połączony dla tej organizacji. Najpierw podłącz token KSeF.",
      true,
    );
  }

  let token: string;
  try {
    token = decryptCredential(connection.encrypted_token, credentialKey());
  } catch (error) {
    if (error instanceof KsefError) {
      throw new KsefSyncError(error.status, error.message, true);
    }
    throw error;
  }

  const client = new KsefClient({ environment: connection.environment });
  let accessToken: string;
  try {
    accessToken = await client.authenticate(connection.nip, token);
  } catch (error) {
    if (error instanceof KsefError) {
      await pool.query(
        `update ksef_connections
            set status = 'error', last_error = $2, updated_at = now()
          where organization_id = $1`,
        [organizationId, error.message],
      );
      throw new KsefSyncError(error.status, error.message);
    }
    throw error;
  }

  const report: KsefSyncReport = {
    days,
    found: 0,
    downloaded: 0,
    stored: 0,
    duplicates: 0,
    errors: [],
    truncated: false,
  };
  try {
    const { invoices, truncated } = await client.queryPurchaseInvoices(
      accessToken,
      days,
    );
    report.found = invoices.length;
    report.truncated = truncated;

    const { rows } = await pool.query(
      `select ksef_number from documents
        where organization_id = $1 and ksef_number is not null`,
      [organizationId],
    );
    const known = new Set(
      (rows as { ksef_number: string }[]).map((row) => row.ksef_number),
    );
    const plan = planSync(invoices, known);
    report.duplicates = plan.duplicates;
    const batch = plan.toDownload.slice(0, MAX_SYNC_INVOICES);
    if (plan.toDownload.length > batch.length) report.truncated = true;

    for (const metadata of batch) {
      try {
        const xml = await client.downloadInvoiceXml(
          accessToken,
          metadata.ksefNumber,
        );
        report.downloaded += 1;
        const result = await ingestKsefInvoice(pool, {
          organizationId,
          actorUserId: input.actorUserId,
          metadata,
          xml,
        });
        if (result === "stored") report.stored += 1;
        else report.duplicates += 1;
      } catch (error) {
        report.errors.push({
          ksefNumber: metadata.ksefNumber,
          error:
            error instanceof Error
              ? error.message
              : "Nieznany błąd pobierania faktury.",
        });
      }
    }
  } catch (error) {
    if (error instanceof KsefError) {
      await pool.query(
        `update ksef_connections set last_error = $2, updated_at = now()
          where organization_id = $1`,
        [organizationId, error.message],
      );
      throw new KsefSyncError(error.status, error.message);
    }
    throw error;
  }

  const dbClient = await pool.connect();
  try {
    await dbClient.query("begin");
    await dbClient.query(
      `update ksef_connections
          set last_sync_at = now(), last_verified_at = now(),
              status = 'connected', last_error = null, updated_at = now()
        where organization_id = $1`,
      [organizationId],
    );
    await appendAudit(dbClient, {
      organizationId,
      actor: input.actorUserId,
      action: "integration.ksef.synced",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: {
        days: String(report.days),
        found: String(report.found),
        stored: String(report.stored),
        duplicates: String(report.duplicates),
        errors: String(report.errors.length),
      },
    });
    await dbClient.query("commit");
  } catch (error) {
    await dbClient.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    dbClient.release();
  }

  return report;
}
