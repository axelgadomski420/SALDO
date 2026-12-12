import type { Role } from "./organizations.ts";

/**
 * Pure auth rules (P0-5). Database and crypto live in src/server/auth;
 * everything decidable without them is here so it is unit-testable.
 */

export type AuthTokenPurpose =
  | "email_verification"
  | "password_reset"
  | "invitation";

export const AUTH_TOKEN_TTL_MS: Record<AuthTokenPurpose, number> = {
  email_verification: 24 * 60 * 60 * 1000,
  password_reset: 60 * 60 * 1000,
  invitation: 7 * 24 * 60 * 60 * 1000,
};

export const MFA_ENROLLMENT_TTL_MS = 15 * 60 * 1000;
export const RECOVERY_CODE_COUNT = 10;

export interface AuthTokenStateInput {
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
  readonly revokedAt: Date | null;
}

export type AuthTokenState = "active" | "expired" | "consumed" | "revoked";

export function authTokenState(
  token: AuthTokenStateInput,
  now = new Date(),
): AuthTokenState {
  if (token.consumedAt) return "consumed";
  if (token.revokedAt) return "revoked";
  if (token.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

/** Roles an invitation may grant. Ownership is never granted by email link. */
export const INVITABLE_ROLES: readonly Role[] = [
  "admin",
  "accountant",
  "viewer",
  "agent",
];

export function isInvitableRole(value: unknown): value is Role {
  return typeof value === "string" && INVITABLE_ROLES.includes(value as Role);
}

/** Roles covered by the organization MFA / verified-email policies. */
export function isPrivilegedRole(role: Role): boolean {
  return role === "owner" || role === "admin";
}

export interface SeatLimitInput {
  readonly seatLimit: number | null;
  readonly memberCount: number;
  readonly pendingInvitationCount: number;
}

/**
 * Seat-limit mechanism only. The numeric limit per package is a product
 * owner decision; null means "no limit configured", never an invented cap.
 * Pending invitations reserve a seat so parallel invites cannot overshoot.
 */
export function seatLimitReached(input: SeatLimitInput): boolean {
  if (input.seatLimit === null) return false;
  return input.memberCount + input.pendingInvitationCount >= input.seatLimit;
}

export interface MfaPolicyInput {
  readonly role: Role;
  readonly mfaEnabled: boolean;
  readonly requireMfaPrivileged: boolean;
  readonly mfaRequiredSince: Date | null;
  readonly mfaGraceDays: number;
  readonly membershipCreatedAt: Date;
}

export type MfaPolicyState =
  | { readonly state: "not-required" }
  | { readonly state: "satisfied" }
  | { readonly state: "grace"; readonly deadline: Date }
  | { readonly state: "blocked"; readonly deadline: Date };

export function mfaPolicyState(
  input: MfaPolicyInput,
  now = new Date(),
): MfaPolicyState {
  if (!input.requireMfaPrivileged || !isPrivilegedRole(input.role)) {
    return { state: "not-required" };
  }
  if (input.mfaEnabled) return { state: "satisfied" };
  const since = Math.max(
    input.mfaRequiredSince?.getTime() ?? 0,
    input.membershipCreatedAt.getTime(),
  );
  const deadline = new Date(
    since + input.mfaGraceDays * 24 * 60 * 60 * 1000,
  );
  return now.getTime() > deadline.getTime()
    ? { state: "blocked", deadline }
    : { state: "grace", deadline };
}

/**
 * Password-reset requests always answer identically, whether the account
 * exists, is already verified, or email delivery is unconfigured. Anything
 * else would enumerate registered addresses.
 */
export const PASSWORD_RESET_GENERIC_RESPONSE = {
  ok: true,
  message:
    "Jeśli konto z tym adresem istnieje, wysłaliśmy link do ustawienia nowego hasła. Link jest ważny 1 godzinę.",
} as const;

export function validateSessionIdleTimeout(value: unknown): {
  ok: boolean;
  minutes: number | null;
  error?: string;
} {
  if (value === null || value === undefined || value === "") {
    return { ok: true, minutes: null };
  }
  const minutes = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > 10_080) {
    return {
      ok: false,
      minutes: null,
      error: "Limit bezczynności sesji musi wynosić od 15 minut do 7 dni albo być wyłączony.",
    };
  }
  return { ok: true, minutes };
}

export function sessionIdleExpired(input: {
  readonly lastSeenAt: Date | null;
  readonly createdAt: Date;
  readonly idleTimeoutMinutes: number | null;
  readonly now?: Date;
}): boolean {
  if (!input.idleTimeoutMinutes) return false;
  const lastActivity = input.lastSeenAt ?? input.createdAt;
  const now = input.now ?? new Date();
  return (
    now.getTime() - lastActivity.getTime() >
    input.idleTimeoutMinutes * 60 * 1000
  );
}
