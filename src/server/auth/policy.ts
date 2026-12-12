import type { Pool } from "pg";
import { mfaPolicyState } from "../../domain/auth.ts";
import type { Role } from "../../domain/organizations.ts";
import type { CurrentUser } from "../currentUser.ts";

/**
 * Organization MFA policy enforcement for owner/admin. Returns a Polish
 * blocking message when the grace period has expired and MFA is still
 * off; null otherwise. Security/member settings endpoints deliberately
 * do not call this, so a blocked owner can still enroll or change policy.
 */
export async function mfaPolicyBlock(
  pool: Pool,
  user: CurrentUser,
  organizationId: string,
  role: Role,
): Promise<string | null> {
  if (user.mfaEnabled || (role !== "owner" && role !== "admin")) return null;
  const { rows } = await pool.query(
    `select m.created_at as membership_created_at,
            s.require_mfa_privileged, s.mfa_required_since, s.mfa_grace_days
       from memberships m
       left join organization_auth_settings s
         on s.organization_id = m.organization_id
      where m.organization_id = $1 and m.user_id = $2`,
    [organizationId, user.id],
  );
  const row = rows[0] as
    | {
        membership_created_at: Date | string;
        require_mfa_privileged: boolean | null;
        mfa_required_since: Date | string | null;
        mfa_grace_days: number | null;
      }
    | undefined;
  if (!row) return null;
  const state = mfaPolicyState({
    role,
    mfaEnabled: user.mfaEnabled,
    requireMfaPrivileged: row.require_mfa_privileged === true,
    mfaRequiredSince: row.mfa_required_since
      ? new Date(row.mfa_required_since)
      : null,
    mfaGraceDays: row.mfa_grace_days ?? 14,
    membershipCreatedAt: new Date(row.membership_created_at),
  });
  return state.state === "blocked"
    ? "Organizacja wymaga MFA dla ról uprzywilejowanych, a okres łaski minął. Włącz MFA w ustawieniach bezpieczeństwa."
    : null;
}
