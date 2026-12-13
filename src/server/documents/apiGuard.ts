import type { Pool } from "pg";
import { can, type Permission, type Role } from "@/domain/organizations";
import { currentUser, type CurrentUser } from "@/server/currentUser";
import { mfaPolicyBlock } from "@/server/auth/policy";
import { permissionRequiresBilling } from "@/domain/billing";
import { billingAccessForOrganization } from "@/server/billing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";
import { UUID_PATTERN } from "./documents.ts";
import { legalAcceptanceBlock } from "@/server/privacy/service";

export interface DocumentGuard {
  pool: Pool;
  user: CurrentUser;
  organizationId: string;
  role: Role;
}

type GuardResult =
  | { ok: true; guard: DocumentGuard }
  | { ok: false; response: Response };

/**
 * Shared guard for document extraction endpoints. The membership join is
 * the tenant boundary: another organization's document answers 404,
 * exactly like a nonexistent one.
 */
export async function guardDocument(
  documentId: string,
  permission: Permission,
): Promise<GuardResult> {
  const pool = getPool();
  if (!pool) return { ok: false, response: await databaseNotConfigured() };
  const user = await currentUser(pool);
  if (!user) {
    return { ok: false, response: await jsonError(401, "Nie jesteś zalogowany.") };
  }
  if (!UUID_PATTERN.test(documentId)) {
    return { ok: false, response: await jsonError(404, "Nie znaleziono dokumentu.") };
  }
  const { rows } = await pool.query(
    `select d.organization_id, m.role
       from documents d
       join memberships m
         on m.organization_id = d.organization_id and m.user_id = $2
      where d.id = $1`,
    [documentId, user.id],
  );
  const row = rows[0] as { organization_id: string; role: Role } | undefined;
  if (!row) {
    return { ok: false, response: await jsonError(404, "Nie znaleziono dokumentu.") };
  }
  const legalBlock = await legalAcceptanceBlock(pool, user.id, permission);
  if (legalBlock) {
    return {
      ok: false,
      response: await jsonError(403, legalBlock, { legalAcceptanceRequired: true }),
    };
  }
  const policyBlock = await mfaPolicyBlock(pool, user, row.organization_id, row.role);
  if (policyBlock) {
    return {
      ok: false,
      response: await jsonError(403, policyBlock, { mfaEnrollmentRequired: true }),
    };
  }
  if (permissionRequiresBilling(permission)) {
    const access = await billingAccessForOrganization(pool, row.organization_id);
    if (access && !access.writable) {
      return {
        ok: false,
        response: await jsonError(402, access.reasonPl, {
          billingRequired: true,
          billingState: access.state,
        }),
      };
    }
  }
  if (!can(row.role, permission)) {
    return {
      ok: false,
      response: await jsonError(403, "Twoja rola nie pozwala na tę operację na dokumentach."),
    };
  }
  return {
    ok: true,
    guard: { pool, user, organizationId: row.organization_id, role: row.role },
  };
}
