import type { Pool } from "pg";
import type { OrganizationKind } from "@/domain/organizations";

export interface ActiveProfileRow {
  kind: OrganizationKind;
  legalName: string;
  autonomyLevel: number | string | null;
}

/**
 * The user's active organization row (kind, legal name and the
 * autonomy level from autonomy_settings, when a settings row exists).
 * Kept in a server module so ProfileBar.tsx carries no SQL literals.
 */
export async function getActiveProfileRow(
  pool: Pool,
  userId: string,
): Promise<ActiveProfileRow | null> {
  const { rows } = await pool.query(
    `select o.kind, o.legal_name,
            (select s.autonomy_level from autonomy_settings s
              where s.organization_id = o.id) as autonomy_level
       from user_active_organization a
       join organizations o on o.id = a.organization_id
      where a.user_id = $1`,
    [userId],
  );
  const row = rows[0] as
    | { kind: OrganizationKind; legal_name: string; autonomy_level: number | string | null }
    | undefined;
  if (!row) return null;
  return {
    kind: row.kind,
    legalName: row.legal_name,
    autonomyLevel: row.autonomy_level,
  };
}
