import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import {
  generateEvidenceId,
  storageKeyFor,
  validateDocumentBytes,
} from "@/domain/documents";
import { appendAudit } from "@/server/audit";
import { isUniqueViolation } from "@/server/db";
import { getDocumentStorage } from "./storage.ts";

export interface StoredDocument {
  readonly id: string;
  readonly evidenceId: string;
  readonly sha256: string;
  readonly duplicate: boolean;
}

/**
 * Accept XML bytes generated or received by SALDO itself (sales-invoice
 * FA(3) XML, KSeF UPO) through the same pipeline as uploads: validation,
 * SHA-256 dedupe per organization, Evidence ID, storage, audit.
 */
export async function storeXmlDocument(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    kind: string;
    source: string;
    filename: string;
    xml: Uint8Array;
    auditAction: string;
    auditDetails?: Record<string, string>;
  },
): Promise<StoredDocument> {
  const validation = validateDocumentBytes(input.xml);
  if (!validation.ok || validation.detected.type !== "xml") {
    throw new Error("Dokument XML jest nieprawidłowy i nie został zapisany.");
  }
  const sha256 = createHash("sha256").update(input.xml).digest("hex");
  const existing = await pool.query(
    "select id, evidence_id from documents where organization_id = $1 and sha256 = $2",
    [input.organizationId, sha256],
  );
  if (existing.rows.length > 0) {
    const row = existing.rows[0] as { id: string; evidence_id: string };
    return { id: row.id, evidenceId: row.evidence_id, sha256, duplicate: true };
  }

  const storage = getDocumentStorage();
  const storageKey = storageKeyFor(input.organizationId, sha256, "xml");
  const createdFile = await storage.put(storageKey, input.xml);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const evidenceId = generateEvidenceId(new Date().getFullYear(), randomBytes(10));
    const client = await pool.connect();
    try {
      await client.query("begin");
      const { rows } = await client.query(
        `insert into documents
           (organization_id, evidence_id, kind, original_filename, mime_type,
            size_bytes, status, storage_key, sha256, source, uploaded_by)
         values ($1, $2, $3, $4, 'application/xml', $5, 'received',
                 $6, $7, $8, $9)
         returning id`,
        [
          input.organizationId,
          evidenceId,
          input.kind,
          input.filename,
          validation.sizeBytes,
          storageKey,
          sha256,
          input.source,
          input.actorUserId,
        ],
      );
      const id = (rows[0] as { id: string }).id;
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: input.actorUserId,
        action: input.auditAction,
        subject: evidenceId,
        occurredAt: new Date().toISOString(),
        details: {
          documentId: id,
          sha256,
          source: input.source,
          ...(input.auditDetails ?? {}),
        },
      });
      await client.query("commit");
      return { id, evidenceId, sha256, duplicate: false };
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error)) {
        const raced = await pool.query(
          "select id, evidence_id from documents where organization_id = $1 and sha256 = $2",
          [input.organizationId, sha256],
        );
        if (raced.rows.length > 0) {
          const row = raced.rows[0] as { id: string; evidence_id: string };
          return { id: row.id, evidenceId: row.evidence_id, sha256, duplicate: true };
        }
        continue; // Evidence ID collision
      }
      if (createdFile) await storage.delete(storageKey).catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  if (createdFile) await storage.delete(storageKey).catch(() => undefined);
  throw new Error("Nie udało się nadać Evidence ID dokumentowi XML.");
}
