import QRCode from "qrcode";
import type { Pool } from "pg";
import { MFA_ENROLLMENT_TTL_MS, mfaPolicyState } from "../../domain/auth.ts";
import { normalizeLocale, t } from "../../domain/i18n.ts";
import type { Role } from "../../domain/organizations.ts";
import { appendAuthAudit, type RequestMetadata } from "./audit.ts";
import {
  appBaseUrl,
  authEmailConfigured,
  authLinkEmail,
  sendAuthEmail,
  type AuthEmailDelivery,
} from "./email.ts";
import { hashPassword, validatePassword, verifyPassword } from "./passwords.ts";
import {
  consumeRecoveryCode,
  looksLikeRecoveryCode,
  remainingRecoveryCodes,
  replaceRecoveryCodes,
} from "./recoveryCodes.ts";
import { consumeAuthToken, issueAuthToken } from "./tokens.ts";
import { generateTotpSecret, otpauthUri, verifyTotpCounter } from "./totp.ts";
import {
  SecretBoxError,
  decodeTotpSecret,
  encryptTotpSecret,
  loadTotpSecret,
} from "./totpSecret.ts";

export class AuthFlowError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  email_verified_at: Date | string | null;
  mfa_enabled: boolean;
  session_idle_timeout_minutes: number | null;
}

async function loadUser(pool: Pool, userId: string): Promise<UserRow | null> {
  const { rows } = await pool.query(
    `select id, email, display_name, password_hash, email_verified_at,
            mfa_enabled, session_idle_timeout_minutes
       from users where id = $1`,
    [userId],
  );
  return (rows[0] as UserRow | undefined) ?? null;
}

async function requirePassword(user: UserRow, password: string): Promise<void> {
  const ok = user.password_hash
    ? await verifyPassword(password, user.password_hash)
    : false;
  if (!ok) throw new AuthFlowError(401, "Hasło jest nieprawidłowe.");
}

/**
 * Verify a second factor for an already password-authenticated user:
 * 6-digit TOTP (with replay counter) or a one-time recovery code.
 * Returns which factor matched; recovery use is audited by the caller
 * context passed in `auditAction`.
 */
export async function verifySecondFactor(
  pool: Pool,
  userId: string,
  code: string,
  metadata?: RequestMetadata,
): Promise<"totp" | "recovery" | null> {
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed)) {
    const secret = await loadTotpSecret(pool, userId);
    if (!secret) return null;
    const counter = verifyTotpCounter(secret, trimmed);
    if (counter === null) return null;
    const { rows } = await pool.query(
      `update mfa_secrets set last_totp_counter = $2
        where user_id = $1
          and (last_totp_counter is null or last_totp_counter < $2)
        returning user_id`,
      [userId, counter],
    );
    return rows.length === 1 ? "totp" : null;
  }
  if (looksLikeRecoveryCode(trimmed)) {
    const consumed = await consumeRecoveryCode(pool, userId, trimmed);
    if (!consumed) return null;
    await appendAuthAudit(pool, {
      userId,
      action: "mfa.recovery_code_used",
      subject: userId,
      metadata,
    });
    return "recovery";
  }
  return null;
}

export async function securityStatus(pool: Pool, userId: string) {
  const user = await loadUser(pool, userId);
  if (!user) throw new AuthFlowError(404, "Nie znaleziono konta.");
  const { rows: pendingRows } = await pool.query(
    `select pending_expires_at from mfa_secrets
      where user_id = $1 and pending_secret_encrypted is not null
        and pending_expires_at > now()`,
    [userId],
  );
  const { rows: policyRows } = await pool.query(
    `select o.id, o.legal_name, m.role, m.created_at as membership_created_at,
            s.require_mfa_privileged, s.mfa_required_since, s.mfa_grace_days,
            s.require_verified_email_privileged
       from memberships m
       join organizations o on o.id = m.organization_id
       left join organization_auth_settings s on s.organization_id = o.id
      where m.user_id = $1 and m.role in ('owner', 'admin')
      order by o.legal_name`,
    [userId],
  );
  const policies = (policyRows as Record<string, unknown>[]).map((row) => {
    const state = mfaPolicyState({
      role: row.role as Role,
      mfaEnabled: user.mfa_enabled,
      requireMfaPrivileged: row.require_mfa_privileged === true,
      mfaRequiredSince: row.mfa_required_since
        ? new Date(row.mfa_required_since as string)
        : null,
      mfaGraceDays: Number(row.mfa_grace_days ?? 14),
      membershipCreatedAt: new Date(row.membership_created_at as string),
    });
    return {
      organizationId: row.id as string,
      organizationName: row.legal_name as string,
      role: row.role as string,
      mfaPolicy: state.state,
      mfaDeadline:
        state.state === "grace" || state.state === "blocked"
          ? state.deadline.toISOString()
          : null,
      requireVerifiedEmail: row.require_verified_email_privileged === true,
    };
  });
  return {
    email: user.email,
    displayName: user.display_name,
    emailVerified: user.email_verified_at !== null,
    emailVerifiedAt: user.email_verified_at
      ? new Date(user.email_verified_at).toISOString()
      : null,
    emailDeliveryConfigured: authEmailConfigured(),
    mfaEnabled: user.mfa_enabled,
    mfaEnrollmentPending: pendingRows.length > 0,
    recoveryCodesRemaining: user.mfa_enabled
      ? await remainingRecoveryCodes(pool, userId)
      : 0,
    sessionIdleTimeoutMinutes: user.session_idle_timeout_minutes,
    policies,
  };
}

/** Start (or restart) MFA enrollment. The active secret is untouched. */
export async function startMfaEnrollment(
  pool: Pool,
  userId: string,
  input: { password: string; code?: string },
  metadata?: RequestMetadata,
) {
  const user = await loadUser(pool, userId);
  if (!user) throw new AuthFlowError(404, "Nie znaleziono konta.");
  await requirePassword(user, input.password);
  if (user.mfa_enabled) {
    // Re-enrollment replaces a working factor: require the current one.
    if (!input.code) {
      throw new AuthFlowError(
        401,
        "MFA jest już włączone. Podaj bieżący kod, aby skonfigurować je ponownie.",
        { mfaRequired: true },
      );
    }
    const factor = await verifySecondFactor(pool, userId, input.code, metadata);
    if (!factor) throw new AuthFlowError(401, "Kod MFA jest nieprawidłowy.");
  }
  const secret = generateTotpSecret();
  let encrypted: string;
  try {
    encrypted = encryptTotpSecret(secret);
  } catch (error) {
    if (error instanceof SecretBoxError) {
      throw new AuthFlowError(error.status, error.message);
    }
    throw error;
  }
  const expiresAt = new Date(Date.now() + MFA_ENROLLMENT_TTL_MS);
  await pool.query(
    `insert into mfa_secrets
       (user_id, totp_secret_encrypted, pending_secret_encrypted, pending_expires_at)
     values ($1, $2, $2, $3)
     on conflict (user_id) do update
       set pending_secret_encrypted = excluded.pending_secret_encrypted,
           pending_expires_at = excluded.pending_expires_at`,
    [userId, encrypted, expiresAt],
  );
  const uri = otpauthUri(secret, user.email);
  // QR rendered locally by the qrcode library: the otpauth URI carries the
  // secret and must never go to an external QR service.
  const qrDataUrl = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
  await appendAuthAudit(pool, {
    userId,
    action: "mfa.enrollment_started",
    subject: userId,
    metadata,
  });
  return {
    secret,
    manualCode: secret.replace(/(.{4})/g, "$1 ").trim(),
    otpauthUri: uri,
    qrDataUrl,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function confirmMfaEnrollment(
  pool: Pool,
  userId: string,
  code: string,
  currentSessionId: string,
  metadata?: RequestMetadata,
) {
  const { rows } = await pool.query(
    `select pending_secret_encrypted, pending_expires_at
       from mfa_secrets where user_id = $1`,
    [userId],
  );
  const row = rows[0] as
    | { pending_secret_encrypted: string | null; pending_expires_at: Date | string | null }
    | undefined;
  if (!row?.pending_secret_encrypted || !row.pending_expires_at) {
    throw new AuthFlowError(409, "Brak rozpoczętej konfiguracji MFA. Zacznij od nowa.");
  }
  if (new Date(row.pending_expires_at).getTime() <= Date.now()) {
    throw new AuthFlowError(410, "Konfiguracja MFA wygasła. Zacznij od nowa.");
  }
  let secret: string;
  try {
    secret = decodeTotpSecret(row.pending_secret_encrypted).secretBase32;
  } catch (error) {
    if (error instanceof SecretBoxError) {
      throw new AuthFlowError(error.status, error.message);
    }
    throw error;
  }
  const counter = verifyTotpCounter(secret, code.trim());
  if (counter === null) {
    throw new AuthFlowError(401, "Kod z aplikacji jest nieprawidłowy. Sprawdź czas w telefonie.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update mfa_secrets
          set totp_secret_encrypted = pending_secret_encrypted,
              pending_secret_encrypted = null,
              pending_expires_at = null,
              confirmed_at = now(),
              last_totp_counter = $2
        where user_id = $1`,
      [userId, counter],
    );
    await client.query("update users set mfa_enabled = true where id = $1", [userId]);
    const recoveryCodes = await replaceRecoveryCodes(client, userId);
    // A new second factor invalidates other sessions.
    await client.query(
      "delete from sessions where user_id = $1 and id <> $2",
      [userId, currentSessionId],
    );
    await appendAuthAudit(client, {
      userId,
      action: "mfa.enabled",
      subject: userId,
      metadata,
    });
    await client.query("commit");
    return { recoveryCodes };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function disableMfa(
  pool: Pool,
  userId: string,
  input: { password: string; code: string },
  currentSessionId: string,
  metadata?: RequestMetadata,
): Promise<void> {
  const user = await loadUser(pool, userId);
  if (!user) throw new AuthFlowError(404, "Nie znaleziono konta.");
  if (!user.mfa_enabled) throw new AuthFlowError(409, "MFA nie jest włączone.");
  await requirePassword(user, input.password);
  const factor = await verifySecondFactor(pool, userId, input.code, metadata);
  if (!factor) throw new AuthFlowError(401, "Kod MFA jest nieprawidłowy.");
  const { rows } = await pool.query(
    `select o.legal_name from memberships m
       join organizations o on o.id = m.organization_id
       join organization_auth_settings s on s.organization_id = o.id
      where m.user_id = $1 and m.role in ('owner', 'admin')
        and s.require_mfa_privileged`,
    [userId],
  );
  if (rows.length > 0) {
    throw new AuthFlowError(
      409,
      "Organizacja wymaga MFA dla ról uprzywilejowanych. Najpierw zmień ustawienie organizacji albo swoją rolę.",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from mfa_secrets where user_id = $1", [userId]);
    await client.query("delete from mfa_recovery_codes where user_id = $1", [userId]);
    await client.query("update users set mfa_enabled = false where id = $1", [userId]);
    await client.query(
      "delete from sessions where user_id = $1 and id <> $2",
      [userId, currentSessionId],
    );
    await appendAuthAudit(client, {
      userId,
      action: "mfa.disabled",
      subject: userId,
      details: { factor },
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function regenerateRecoveryCodes(
  pool: Pool,
  userId: string,
  input: { password: string; code: string },
  metadata?: RequestMetadata,
): Promise<{ recoveryCodes: string[] }> {
  const user = await loadUser(pool, userId);
  if (!user) throw new AuthFlowError(404, "Nie znaleziono konta.");
  if (!user.mfa_enabled) throw new AuthFlowError(409, "MFA nie jest włączone.");
  await requirePassword(user, input.password);
  const factor = await verifySecondFactor(pool, userId, input.code, metadata);
  if (!factor) throw new AuthFlowError(401, "Kod MFA jest nieprawidłowy.");
  const client = await pool.connect();
  try {
    await client.query("begin");
    const recoveryCodes = await replaceRecoveryCodes(client, userId);
    await appendAuthAudit(client, {
      userId,
      action: "mfa.recovery_codes_regenerated",
      subject: userId,
      metadata,
    });
    await client.query("commit");
    return { recoveryCodes };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Issue + email a verification link. Explicit delivery status, no pretence. */
export async function sendEmailVerification(
  pool: Pool,
  user: { id: string; email: string },
  request: Request,
): Promise<AuthEmailDelivery> {
  if (!authEmailConfigured()) return { status: "not_configured" };
  const pref = await pool.query(
    "select preferred_locale from users where id = $1",
    [user.id],
  );
  const locale =
    normalizeLocale(
      (pref.rows[0] as { preferred_locale: string | null } | undefined)
        ?.preferred_locale,
    ) ?? "pl-PL";
  const issued = await issueAuthToken(pool, {
    purpose: "email_verification",
    userId: user.id,
    email: user.email,
  });
  const link = `${appBaseUrl(request)}/verify-email?token=${issued.token}`;
  return sendAuthEmail({
    to: user.email,
    subject: t(locale, "email.verify.subject"),
    text: authLinkEmail({
      heading: t(locale, "email.verify.heading"),
      body: t(locale, "email.verify.body"),
      link,
      validity: locale === "en-GB" ? "24 hours" : "24 godziny",
      locale,
    }),
  });
}

export async function confirmEmailVerification(
  pool: Pool,
  token: string,
  metadata?: RequestMetadata,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const row = await consumeAuthToken(client, "email_verification", token);
    if (!row?.user_id) {
      throw new AuthFlowError(400, "Link weryfikacyjny jest nieprawidłowy albo wygasł.");
    }
    await client.query(
      "update users set email_verified_at = coalesce(email_verified_at, now()) where id = $1",
      [row.user_id],
    );
    await appendAuthAudit(client, {
      userId: row.user_id,
      action: "email.verified",
      subject: row.user_id,
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Anti-enumeration: the route answers the generic response regardless.
 * A token is issued only when the account exists AND delivery is
 * configured; the difference is visible nowhere in the response.
 */
export async function requestPasswordReset(
  pool: Pool,
  email: string,
  request: Request,
): Promise<void> {
  if (!authEmailConfigured()) return;
  const normalized = email.trim().toLowerCase();
  const { rows } = await pool.query(
    "select id, email, preferred_locale from users where email = $1",
    [normalized],
  );
  const user = rows[0] as { id: string; email: string; preferred_locale: string | null } | undefined;
  if (!user) return;
  const issued = await issueAuthToken(pool, {
    purpose: "password_reset",
    userId: user.id,
    email: user.email,
  });
  const link = `${appBaseUrl(request)}/reset-password?token=${issued.token}`;
  const locale = normalizeLocale(user.preferred_locale) ?? "pl-PL";
  await sendAuthEmail({
    to: user.email,
    subject: t(locale, "email.reset.subject"),
    text: authLinkEmail({
      heading: t(locale, "email.reset.heading"),
      body: t(locale, "email.reset.body"),
      link,
      validity: locale === "en-GB" ? "1 hour" : "1 godzinę",
      locale,
    }),
  });
}

export async function confirmPasswordReset(
  pool: Pool,
  token: string,
  newPassword: string,
  request: Request,
  metadata?: RequestMetadata,
): Promise<void> {
  const errors = validatePassword(newPassword);
  if (errors.length > 0) {
    throw new AuthFlowError(400, errors.join(" "));
  }
  const passwordHash = await hashPassword(newPassword);
  const client = await pool.connect();
  let email: string;
  let userId: string;
  try {
    await client.query("begin");
    const row = await consumeAuthToken(client, "password_reset", token);
    if (!row?.user_id) {
      throw new AuthFlowError(400, "Link resetu hasła jest nieprawidłowy albo wygasł.");
    }
    userId = row.user_id;
    email = row.email;
    await client.query(
      `update users set password_hash = $2, password_changed_at = now()
        where id = $1`,
      [userId, passwordHash],
    );
    // Every session dies with the old password.
    await client.query("delete from sessions where user_id = $1", [userId]);
    await appendAuthAudit(client, {
      userId,
      action: "password.reset",
      subject: userId,
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  if (authEmailConfigured()) {
    const pref = await pool.query(
      "select preferred_locale from users where id = $1",
      [userId],
    );
    const locale =
      normalizeLocale(
        (pref.rows[0] as { preferred_locale: string | null } | undefined)
          ?.preferred_locale,
      ) ?? "pl-PL";
    await sendAuthEmail({
      to: email,
      subject: t(locale, "email.passwordChanged.subject"),
      text: [
        t(locale, "email.passwordChanged.body"),
        "",
        `${locale === "en-GB" ? "Sign in" : "Logowanie"}: ${appBaseUrl(request)}/login`,
      ].join("\n"),
    });
  }
}

export async function changePassword(
  pool: Pool,
  userId: string,
  input: { currentPassword: string; newPassword: string },
  currentSessionId: string,
  metadata?: RequestMetadata,
): Promise<void> {
  const user = await loadUser(pool, userId);
  if (!user) throw new AuthFlowError(404, "Nie znaleziono konta.");
  await requirePassword(user, input.currentPassword);
  const errors = validatePassword(input.newPassword);
  if (errors.length > 0) throw new AuthFlowError(400, errors.join(" "));
  const passwordHash = await hashPassword(input.newPassword);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update users set password_hash = $2, password_changed_at = now()
        where id = $1`,
      [userId, passwordHash],
    );
    await client.query(
      "delete from sessions where user_id = $1 and id <> $2",
      [userId, currentSessionId],
    );
    await appendAuthAudit(client, {
      userId,
      action: "password.changed",
      subject: userId,
      metadata,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function listSessions(
  pool: Pool,
  userId: string,
  currentSessionId: string,
) {
  const { rows } = await pool.query(
    `select id, created_at, last_seen_at, expires_at, user_agent, ip_address
       from sessions
      where user_id = $1 and expires_at > now()
      order by coalesce(last_seen_at, created_at) desc`,
    [userId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    current: row.id === currentSessionId,
    createdAt: new Date(row.created_at as string).toISOString(),
    lastSeenAt: row.last_seen_at
      ? new Date(row.last_seen_at as string).toISOString()
      : null,
    expiresAt: new Date(row.expires_at as string).toISOString(),
    userAgent: (row.user_agent as string | null) ?? null,
    ipAddress: (row.ip_address as string | null) ?? null,
  }));
}

export async function revokeSession(
  pool: Pool,
  userId: string,
  sessionId: string,
  metadata?: RequestMetadata,
): Promise<boolean> {
  const { rows } = await pool.query(
    "delete from sessions where user_id = $1 and id = $2 returning id",
    [userId, sessionId],
  );
  if (rows.length === 0) return false;
  await appendAuthAudit(pool, {
    userId,
    action: "session.revoked",
    subject: sessionId,
    metadata,
  });
  return true;
}

export async function revokeOtherSessions(
  pool: Pool,
  userId: string,
  currentSessionId: string,
  metadata?: RequestMetadata,
): Promise<number> {
  const { rows } = await pool.query(
    "delete from sessions where user_id = $1 and id <> $2 returning id",
    [userId, currentSessionId],
  );
  await appendAuthAudit(pool, {
    userId,
    action: "session.others_revoked",
    subject: userId,
    details: { revoked: rows.length },
    metadata,
  });
  return rows.length;
}
