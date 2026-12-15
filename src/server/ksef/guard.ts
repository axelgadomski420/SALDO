import type { Pool } from "pg";
import { localizedError, normalizeLocale } from "@/domain/i18n";
import { can, type Permission, type Role } from "@/domain/organizations";
import { currentUser, type CurrentUser } from "@/server/currentUser";
import { membershipRole } from "@/server/documents/documents";
import { mfaPolicyBlock } from "@/server/auth/policy";
import { permissionRequiresBilling } from "@/domain/billing";
import { billingAccessForOrganization } from "@/server/billing/service";
import { jsonError } from "@/server/http";
import { legalAcceptanceBlock } from "@/server/privacy/service";
import { NextResponse } from "next/server";

export type GuardResult =
  | { ok: true; user: CurrentUser; role: Role }
  | { ok: false; response: NextResponse };

/**
 * Session + tenant boundary + permission for integration endpoints. A non-member
 * gets the same 404 as for a nonexistent organization.
 */
export async function guardOrganization(
  pool: Pool,
  organizationId: unknown,
  permission: Permission,
): Promise<GuardResult> {
  const user = await currentUser(pool);
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json(
        localizedError("pl-PL", "error.unauthorized"),
        { status: 401 },
      ),
    };
  }
  const locale = normalizeLocale(user.preferredLocale) ?? "pl-PL";
  if (typeof organizationId !== "string" || !organizationId) {
    return {
      ok: false,
      response: await jsonError(400, "Podaj organizację (organizationId)."),
    };
  }
  const role = await membershipRole(pool, user.id, organizationId);
  if (!role) {
    return {
      ok: false,
      response: NextResponse.json(localizedError(locale, "error.notFound"), {
        status: 404,
      }),
    };
  }
  const legalBlock = await legalAcceptanceBlock(pool, user.id, permission);
  if (legalBlock) {
    return {
      ok: false,
      response: await jsonError(403, legalBlock, { legalAcceptanceRequired: true }),
    };
  }
  // Organization in deletion grace: reads, privacy, billing and legal
  // stay open (export/cancel/pay), other writes are frozen.
  const deletion = await pool.query(
    `select deletion_requested_at, deleted_at from organizations where id = $1`,
    [organizationId],
  );
  const deletionRow = deletion.rows[0] as
    | { deletion_requested_at: Date | string | null; deleted_at: Date | string | null }
    | undefined;
  if (deletionRow?.deleted_at) {
    return {
      ok: false,
      response: await jsonError(410, "Organizacja została usunięta."),
    };
  }
  if (
    deletionRow?.deletion_requested_at &&
    !permission.endsWith(":read") &&
    !permission.startsWith("privacy:") &&
    !permission.startsWith("billing:")
  ) {
    return {
      ok: false,
      response: await jsonError(
        409,
        "Organizacja jest w okresie karencji usunięcia — zapisy są zamrożone. Możesz wyeksportować dane albo cofnąć usunięcie w ustawieniach prywatności.",
        { deletionPending: true },
      ),
    };
  }
  // Organization closed through the company-lifecycle module
  // (migracja 0057): same freeze model as deletion grace — reads,
  // privacy (export) and billing stay open, writes are frozen.
  const lifecycle = await pool.query(
    `select lifecycle_state from organizations where id = $1`,
    [organizationId],
  );
  const lifecycleState = (
    lifecycle.rows[0] as { lifecycle_state?: string } | undefined
  )?.lifecycle_state;
  if (
    lifecycleState === "closed" &&
    !permission.endsWith(":read") &&
    !permission.startsWith("privacy:") &&
    !permission.startsWith("billing:")
  ) {
    return {
      ok: false,
      response: await jsonError(
        409,
        "Organizacja została zamknięta w module cyklu życia firmy — zapisy są zamrożone. Możesz przeglądać i wyeksportować dane (ustawienia prywatności).",
        { organizationClosed: true },
      ),
    };
  }
  const policyBlock = await mfaPolicyBlock(pool, user, organizationId, role);
  if (policyBlock) {
    return {
      ok: false,
      response: await jsonError(403, policyBlock, { mfaEnrollmentRequired: true }),
    };
  }
  if (permissionRequiresBilling(permission)) {
    const access = await billingAccessForOrganization(pool, organizationId);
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
  if (!can(role, permission)) {
    return {
      ok: false,
      response: NextResponse.json(localizedError(locale, "error.forbidden"), {
        status: 403,
      }),
    };
  }
  return { ok: true, user, role };
}
