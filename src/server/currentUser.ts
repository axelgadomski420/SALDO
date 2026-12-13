import { cookies, headers } from "next/headers";
import type { Pool } from "pg";
import { sessionIdleExpired } from "@/domain/auth";
import { requestMetadata, type RequestMetadata } from "./auth/audit.ts";
import { SESSION_COOKIE, createSessionToken, hashSessionToken } from "./auth/sessions.ts";

export interface CurrentUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly mfaEnabled: boolean;
  readonly emailVerified: boolean;
  readonly sessionId: string;
  readonly preferredLocale: string | null;
}

export async function startSession(
  pool: Pool,
  userId: string,
  metadata?: RequestMetadata,
): Promise<string> {
  const session = createSessionToken();
  await pool.query(
    `insert into sessions (user_id, token_hash, expires_at, last_seen_at,
                           user_agent, ip_address)
     values ($1, $2, $3, now(), $4, $5)`,
    [userId, session.tokenHash, session.expiresAt,
     metadata?.userAgent ?? null, metadata?.ipAddress ?? null],
  );
  return session.token;
}

function envIdleTimeoutMinutes(): number | null {
  const raw = Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES ?? "");
  return Number.isInteger(raw) && raw >= 15 && raw <= 10_080 ? raw : null;
}

/**
 * Resolve the session cookie to a user. Enforces absolute expiry (30 days)
 * and the idle timeout (per-user setting, else SESSION_IDLE_TIMEOUT_MINUTES,
 * else disabled). Activity is recorded at most once a minute so the idle
 * clock and the session list stay truthful without a write per request.
 */
export async function currentUser(pool: Pool): Promise<CurrentUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const { rows } = await pool.query(
    `select u.id, u.email, u.display_name, u.mfa_enabled, u.email_verified_at,
            u.session_idle_timeout_minutes, u.preferred_locale,
            s.id as session_id, s.created_at as session_created_at, s.last_seen_at
       from sessions s
       join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [hashSessionToken(token)],
  );
  const row = rows[0] as {
    id: string; email: string; display_name: string; mfa_enabled: boolean;
    email_verified_at: Date | string | null;
    session_idle_timeout_minutes: number | null;
    preferred_locale: string | null;
    session_id: string; session_created_at: Date | string;
    last_seen_at: Date | string | null;
  } | undefined;
  if (!row) return null;

  const idleTimeout = row.session_idle_timeout_minutes ?? envIdleTimeoutMinutes();
  if (sessionIdleExpired({
    lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at) : null,
    createdAt: new Date(row.session_created_at),
    idleTimeoutMinutes: idleTimeout,
  })) {
    await pool.query("delete from sessions where id = $1", [row.session_id]);
    return null;
  }

  const lastSeen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
  if (Date.now() - lastSeen > 60_000) {
    const headerStore = await headers();
    const metadata = requestMetadata(
      new Request("http://saldo.internal/", { headers: headerStore }),
    );
    await pool.query(
      `update sessions set last_seen_at = now(),
              user_agent = coalesce($2, user_agent),
              ip_address = coalesce($3, ip_address)
        where id = $1`,
      [row.session_id, metadata.userAgent, metadata.ipAddress],
    );
  }

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    mfaEnabled: row.mfa_enabled,
    emailVerified: row.email_verified_at !== null,
    sessionId: row.session_id,
    preferredLocale: row.preferred_locale,
  };
}

export async function endSession(pool: Pool): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return;
  await pool.query("delete from sessions where token_hash = $1", [
    hashSessionToken(token),
  ]);
}
