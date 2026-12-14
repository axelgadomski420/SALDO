import type { Pool } from "pg";
import type { Role } from "@/domain/organizations";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Membership is the tenant boundary: a user without a membership row gets
 * the same answer as for a nonexistent organization, so other tenants'
 * data is never revealed.
 */
export async function membershipRole(
  pool: Pool,
  userId: string,
  organizationId: string,
): Promise<Role | null> {
  if (!UUID_PATTERN.test(organizationId)) return null;
  const { rows } = await pool.query(
    "select role from memberships where organization_id = $1 and user_id = $2",
    [organizationId, userId],
  );
  return (rows[0] as { role: Role } | undefined)?.role ?? null;
}

export interface DocumentRow {
  id: string;
  organization_id: string;
  evidence_id: string;
  kind: string;
  original_filename: string | null;
  mime_type: string | null;
  size_bytes: string | number | null;
  status: string;
  sha256: string;
  source: string;
  received_at: string;
  extraction_status?: string | null;
  av_scan_status?: string;
  av_scanned_at?: string | null;
  av_engine?: string | null;
  av_detail?: string | null;
}

export const DOCUMENT_COLUMNS = `id, organization_id, evidence_id, kind,
  original_filename, mime_type, size_bytes, status, sha256, source, received_at,
  av_scan_status, av_scanned_at, av_engine, av_detail`;

export function documentMetadata(row: DocumentRow) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    evidenceId: row.evidence_id,
    kind: row.kind,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    status: row.status,
    sha256: row.sha256,
    source: row.source,
    receivedAt: row.received_at,
    extractionStatus: row.extraction_status ?? null,
    // SEC-06: scan proof travels with the document metadata; a file
    // that was never scanned says so ('not_configured' /
    // 'accepted_unscanned'), it is never presented as clean.
    avScanStatus: row.av_scan_status ?? "not_configured",
    avScannedAt: row.av_scanned_at ?? null,
    avEngine: row.av_engine ?? null,
    avDetail: row.av_detail ?? null,
  };
}
