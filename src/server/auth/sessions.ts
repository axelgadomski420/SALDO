import { createHash, randomBytes } from "node:crypto";

/**
 * Session tokens are random bearer secrets. Only their SHA-256 hash is
 * stored in the database, so a database leak does not leak usable sessions.
 */
export const SESSION_COOKIE = "saldo_session";
export const SESSION_TTL_DAYS = 30;

export interface NewSession {
  readonly token: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createSessionToken(now = new Date()): NewSession {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  return { token, tokenHash: hashSessionToken(token), expiresAt };
}

export function isSessionExpired(expiresAt: Date, now = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}
