import { cookies } from "next/headers";
import type { Pool } from "pg";
import { SESSION_COOKIE, createSessionToken, hashSessionToken } from "./auth/sessions.ts";

export interface CurrentUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly mfaEnabled: boolean;
}

export async function startSession(pool: Pool, userId: string): Promise<string> {
  const session = createSessionToken();
  await pool.query(
    "insert into sessions (user_id, token_hash, expires_at) values ($1, $2, $3)",
    [userId, session.tokenHash, session.expiresAt],
  );
  return session.token;
}

export async function currentUser(pool: Pool): Promise<CurrentUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const { rows } = await pool.query(
    `select u.id, u.email, u.display_name, u.mfa_enabled
       from sessions s
       join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [hashSessionToken(token)],
  );
  const row = rows[0] as
    | { id: string; email: string; display_name: string; mfa_enabled: boolean }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    mfaEnabled: row.mfa_enabled,
  };
}

export async function endSession(pool: Pool): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return;
  await pool.query("delete from sessions where token_hash = $1", [
    hashSessionToken(token),
  ]);
}
