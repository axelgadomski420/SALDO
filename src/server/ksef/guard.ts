import type { Pool } from "pg";
import { can, type Permission, type Role } from "@/domain/organizations";
import { currentUser, type CurrentUser } from "@/server/currentUser";
import { membershipRole } from "@/server/documents/documents";
import { mfaPolicyBlock } from "@/server/auth/policy";
import { permissionRequiresBilling } from "@/domain/billing";
import { billingAccessForOrganization } from "@/server/billing/service";
import { jsonError } from "@/server/http";
import type { NextResponse } from "next/server";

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
    return { ok: false, response: jsonError(401, "Nie jesteś zalogowany.") };
  }
  if (typeof organizationId !== "string" || !organizationId) {
    return {
      ok: false,
      response: jsonError(400, "Podaj organizację (organizationId)."),
    };
  }
  const role = await membershipRole(pool, user.id, organizationId);
  if (!role) {
    return {
      ok: false,
      response: jsonError(404, "Nie znaleziono organizacji."),
    };
  }
  const policyBlock = await mfaPolicyBlock(pool, user, organizationId, role);
  if (policyBlock) {
    return {
      ok: false,
      response: jsonError(403, policyBlock, { mfaEnrollmentRequired: true }),
    };
  }
  if (permissionRequiresBilling(permission)) {
    const access = await billingAccessForOrganization(pool, organizationId);
    if (access && !access.writable) {
      return {
        ok: false,
        response: jsonError(402, access.reasonPl, {
          billingRequired: true,
          billingState: access.state,
        }),
      };
    }
  }
  if (!can(role, permission)) {
    return {
      ok: false,
      response: jsonError(
        403,
        "Twoja rola nie pozwala na tę operację w tej organizacji.",
      ),
    };
  }
  return { ok: true, user, role };
}
