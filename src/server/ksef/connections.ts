import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import {
  generateEvidenceId,
  storageKeyFor,
  validateDocumentBytes,
} from "@/domain/documents";
import { appendAudit } from "@/server/audit";
import { isUniqueViolation } from "@/server/db";
import { getDocumentStorage } from "@/server/documents/storage";
import { extractPurchaseInvoiceForDocument } from "@/server/tax/extraction";
import type { InvoiceMetadata, KsefEnvironment } from "./client.ts";

export interface KsefConnectionRow {
  organization_id: string;
  nip: string;
  encrypted_token: string;
  environment: KsefEnvironment;
  status: string;
  last_verified_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
}

export async function getConnection(
  pool: Pool,
  organizationId: string,
): Promise<KsefConnectionRow | null> {
  const { rows } = await pool.query(
    `select organization_id, nip, encrypted_token, environment, status,
            last_verified_at, last_sync_at, last_error
       from ksef_connections where organization_id = $1`,
    [organizationId],
  );
  return (rows[0] as KsefConnectionRow | undefined) ?? null;
}

/** Public status: never includes the token, encrypted or otherwise. */
export function connectionStatus(row: KsefConnectionRow | null) {
  if (!row) return { connected: false as const };
  return {
    connected: row.status === "connected",
    status: row.status,
    nip: row.nip,
    environment: row.environment,
    lastVerifiedAt: row.last_verified_at,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
  };
}

export async function organizationNip(
  pool: Pool,
  organizationId: string,
): Promise<string | null> {
  const { rows } = await pool.query(
    "select nip from organizations where id = $1",
    [organizationId],
  );
  return (rows[0] as { nip: string | null } | undefined)?.nip ?? null;
}

export type IngestResult = "stored" | "duplicate";

/**
 * Receipt date of a structured invoice = day the KSeF number was
 * assigned (art. 106na ust. 3 VAT Act), Europe/Warsaw. Drives the
 * input-VAT settlement period of purchase corrections (art. 86
 * ust. 19a). Falls back to permanent-storage / invoicing timestamps.
 */
function receivedDateOf(metadata: InvoiceMetadata): string | null {
  const raw =
    metadata.acquisitionDate ?? metadata.permanentStorageDate ?? metadata.invoicingDate;
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Accept one downloaded invoice XML through the same pipeline as uploads:
 * validation, SHA-256 dedupe, Evidence ID, storage, audit. Idempotent by
 * KSeF number first, then by content hash.
 */
export async function ingestKsefInvoice(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    metadata: InvoiceMetadata;
    xml: Uint8Array;
  },
): Promise<IngestResult> {
  const { organizationId, metadata } = input;
  const existing = await pool.query(
    `select id from documents
      where organization_id = $1 and ksef_number = $2`,
    [organizationId, metadata.ksefNumber],
  );
  if (existing.rows.length > 0) {
    await extractPurchaseInvoiceForDocument(
      pool, organizationId, (existing.rows[0] as { id: string }).id, input.xml,
      { receivedDate: receivedDateOf(metadata) },
    ).catch(() => undefined);
    return "duplicate";
  }

  const validation = validateDocumentBytes(input.xml);
  if (!validation.ok || validation.detected.type !== "xml") {
    throw new Error(
      `Faktura ${metadata.ksefNumber}: KSeF zwrócił treść, która nie jest poprawnym XML.`,
    );
  }
  const sha256 = createHash("sha256").update(input.xml).digest("hex");
  const byHash = await pool.query(
    "select id, ksef_number from documents where organization_id = $1 and sha256 = $2",
    [organizationId, sha256],
  );
  if (byHash.rows.length > 0) {
    // Same content already held (e.g. manual upload): link the KSeF number
    // so future syncs short-circuit, without creating a second document.
    await pool.query(
      `update documents set ksef_number = $3
        where organization_id = $1 and sha256 = $2 and ksef_number is null`,
      [organizationId, sha256, metadata.ksefNumber],
    );
    await extractPurchaseInvoiceForDocument(
      pool, organizationId, (byHash.rows[0] as { id: string }).id, input.xml,
      { receivedDate: receivedDateOf(metadata) },
    ).catch(() => undefined);
    return "duplicate";
  }

  const storage = getDocumentStorage();
  const storageKey = storageKeyFor(organizationId, sha256, "xml");
  const createdFile = await storage.put(storageKey, input.xml);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const evidenceId = generateEvidenceId(
      new Date().getFullYear(),
      randomBytes(10),
    );
    const client = await pool.connect();
    try {
      await client.query("begin");
      const { rows } = await client.query(
        `insert into documents
           (organization_id, evidence_id, kind, original_filename, mime_type,
            size_bytes, status, storage_key, sha256, source, uploaded_by,
            ksef_number)
         values ($1, $2, 'ksef-invoice', $3, 'application/xml', $4, 'received',
                 $5, $6, 'ksef', $7, $8)
         returning id`,
        [
          organizationId,
          evidenceId,
          `${metadata.ksefNumber}.xml`,
          validation.sizeBytes,
          storageKey,
          sha256,
          input.actorUserId,
          metadata.ksefNumber,
        ],
      );
      await appendAudit(client, {
        organizationId,
        actor: input.actorUserId,
        action: "document.received",
        subject: evidenceId,
        occurredAt: new Date().toISOString(),
        details: {
          documentId: (rows[0] as { id: string }).id,
          sha256,
          source: "ksef",
          ksefNumber: metadata.ksefNumber,
          invoiceNumber: metadata.invoiceNumber,
        },
      });
      const storedId = (rows[0] as { id: string }).id;
      await client.query("commit");
      await extractPurchaseInvoiceForDocument(
        pool, organizationId, storedId, input.xml,
        { receivedDate: receivedDateOf(metadata) },
      ).catch(() => undefined);
      return "stored";
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error)) {
        const raced = await pool.query(
          `select id from documents
            where organization_id = $1 and (ksef_number = $2 or sha256 = $3)`,
          [organizationId, metadata.ksefNumber, sha256],
        );
        if (raced.rows.length > 0) return "duplicate";
        continue; // Evidence ID collision
      }
      if (createdFile) await storage.delete(storageKey).catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  if (createdFile) await storage.delete(storageKey).catch(() => undefined);
  throw new Error(
    `Faktura ${metadata.ksefNumber}: nie udało się nadać Evidence ID.`,
  );
}
