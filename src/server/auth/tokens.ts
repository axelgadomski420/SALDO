import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  AUTH_TOKEN_TTL_MS,
  authTokenState,
  type AuthTokenPurpose,
} from "../../domain/auth.ts";

type Queryable = Pool | PoolClient;

/**
 * One-time auth tokens (email verification, password reset, invitation).
 * Only the SHA-256 hash is stored; the plaintext exists solely in the
 * emailed link. Issuing a new token revokes previous unconsumed tokens
 * for the same purpose + identity, so an old link dies when a new one
 * is sent.
 */
export function hashAuthToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface IssuedAuthToken {
  readonly id: string;
  readonly token: string;
  readonly expiresAt: Date;
}

export async function issueAuthToken(
  db: Queryable,
  input: {
    purpose: AuthTokenPurpose;
    email: string;
    userId?: string | null;
    organizationId?: string | null;
    payload?: Record<string, unknown>;
    createdBy?: string | null;
    now?: Date;
  },
): Promise<IssuedAuthToken> {
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  // Revoke predecessors for the same identity. Invitations are scoped to
  // the organization; account tokens to the user.
  if (input.purpose === "invitation") {
    await db.query(
      `update auth_tokens set revoked_at = $4
        where purpose = $1 and organization_id = $2 and email = $3
          and consumed_at is null and revoked_at is null`,
      [input.purpose, input.organizationId, email, now],
    );
  } else {
    await db.query(
      `update auth_tokens set revoked_at = $3
        where purpose = $1 and user_id = $2
          and consumed_at is null and revoked_at is null`,
      [input.purpose, input.userId, now],
    );
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + AUTH_TOKEN_TTL_MS[input.purpose]);
  const { rows } = await db.query(
    `insert into auth_tokens
       (purpose, user_id, organization_id, email, token_hash, payload,
        expires_at, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id`,
    [
      input.purpose,
      input.userId ?? null,
      input.organizationId ?? null,
      email,
      hashAuthToken(token),
      JSON.stringify(input.payload ?? {}),
      expiresAt,
      input.createdBy ?? null,
    ],
  );
  return { id: (rows[0] as { id: string }).id, token, expiresAt };
}

export interface AuthTokenRow {
  readonly id: string;
  readonly purpose: AuthTokenPurpose;
  readonly user_id: string | null;
  readonly organization_id: string | null;
  readonly email: string;
  readonly payload: Record<string, unknown>;
  readonly expires_at: Date;
  readonly consumed_at: Date | null;
  readonly revoked_at: Date | null;
  readonly created_by: string | null;
  readonly created_at: Date;
}

export async function findAuthToken(
  db: Queryable,
  purpose: AuthTokenPurpose,
  token: string,
  lock = false,
): Promise<AuthTokenRow | null> {
  if (!token || token.length > 200) return null;
  const { rows } = await db.query(
    `select id, purpose, user_id, organization_id, email, payload,
            expires_at, consumed_at, revoked_at, created_by, created_at
       from auth_tokens
      where purpose = $1 and token_hash = $2
      ${lock ? "for update" : ""}`,
    [purpose, hashAuthToken(token)],
  );
  return (rows[0] as AuthTokenRow | undefined) ?? null;
}

/**
 * Consume inside the caller's transaction. Returns the row only when the
 * token was active; expired/consumed/revoked/unknown all return null so
 * callers answer one generic error.
 */
export async function consumeAuthToken(
  client: PoolClient,
  purpose: AuthTokenPurpose,
  token: string,
  now = new Date(),
): Promise<AuthTokenRow | null> {
  const row = await findAuthToken(client, purpose, token, true);
  if (!row) return null;
  const state = authTokenState(
    {
      expiresAt: new Date(row.expires_at),
      consumedAt: row.consumed_at ? new Date(row.consumed_at) : null,
      revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    },
    now,
  );
  if (state !== "active") return null;
  await client.query(
    "update auth_tokens set consumed_at = $2 where id = $1",
    [row.id, now],
  );
  return row;
}
