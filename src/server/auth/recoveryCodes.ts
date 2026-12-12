import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { RECOVERY_CODE_COUNT } from "../../domain/auth.ts";
import { base32Encode } from "./totp.ts";

type Queryable = Pool | PoolClient;

/**
 * One-time MFA recovery codes: 10 codes, shown once at generation, stored
 * only as SHA-256 hashes of the normalized form. Using a code consumes it
 * atomically (single UPDATE ... WHERE used_at IS NULL), so parallel
 * attempts cannot spend the same code twice.
 */
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z2-7]/g, "");
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256")
    .update(normalizeRecoveryCode(code))
    .digest("hex");
}

export function generateRecoveryCodes(
  count = RECOVERY_CODE_COUNT,
): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    // 10 base32 chars (~50 bits) grouped for transcription.
    const raw = base32Encode(randomBytes(7)).slice(0, 10);
    codes.add(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return [...codes];
}

export function looksLikeRecoveryCode(code: string): boolean {
  return normalizeRecoveryCode(code).length === 10 && !/^\d{6}$/.test(code.trim());
}

/** Replace all codes (used and unused) with a fresh set; returns plaintext once. */
export async function replaceRecoveryCodes(
  db: Queryable,
  userId: string,
): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await db.query("delete from mfa_recovery_codes where user_id = $1", [userId]);
  for (const code of codes) {
    await db.query(
      "insert into mfa_recovery_codes (user_id, code_hash) values ($1, $2)",
      [userId, hashRecoveryCode(code)],
    );
  }
  return codes;
}

/** Atomically consume one code. True only for the first successful use. */
export async function consumeRecoveryCode(
  db: Queryable,
  userId: string,
  code: string,
): Promise<boolean> {
  if (!looksLikeRecoveryCode(code)) return false;
  const { rows } = await db.query(
    `update mfa_recovery_codes
        set used_at = now()
      where user_id = $1 and code_hash = $2 and used_at is null
      returning id`,
    [userId, hashRecoveryCode(code)],
  );
  return rows.length === 1;
}

export async function remainingRecoveryCodes(
  db: Queryable,
  userId: string,
): Promise<number> {
  const { rows } = await db.query(
    `select count(*)::int as remaining from mfa_recovery_codes
      where user_id = $1 and used_at is null`,
    [userId],
  );
  return (rows[0] as { remaining: number }).remaining;
}
