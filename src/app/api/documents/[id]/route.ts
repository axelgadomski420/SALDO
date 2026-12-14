import { NextResponse } from "next/server";
import { can, type Role } from "@/domain/organizations";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import {
  UUID_PATTERN,
  documentMetadata,
  type DocumentRow,
} from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Nie jesteś zalogowany.");

  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return await jsonError(404, "Nie znaleziono dokumentu.");
  }
  // The membership join is the tenant boundary: another organization's
  // document answers exactly like a nonexistent one.
  const { rows } = await pool.query(
    `select d.id, d.organization_id, d.evidence_id, d.kind,
            d.original_filename, d.mime_type, d.size_bytes, d.status,
            d.sha256, d.source, d.received_at, m.role
       from documents d
       join memberships m
         on m.organization_id = d.organization_id and m.user_id = $2
      where d.id = $1`,
    [id, user.id],
  );
  const row = rows[0] as (DocumentRow & { role: Role }) | undefined;
  if (!row || !can(row.role, "documents:read")) {
    return await jsonError(404, "Nie znaleziono dokumentu.");
  }
  return NextResponse.json(await localizePayload({ document: documentMetadata(row) }));
});
