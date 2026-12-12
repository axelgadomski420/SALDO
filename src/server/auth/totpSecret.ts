import type { Pool } from "pg";
import {
  SecretBoxError,
  decryptSecret,
  encryptSecret,
  secretBoxKey,
} from "../secretBox.ts";

/**
 * TOTP secrets encrypted at rest (AES-256-GCM, AUTH_SECRET_KEY), same
 * pattern as KSeF/banking credentials. The database column
 * mfa_secrets.totp_secret_encrypted only ever receives the v1 ciphertext
 * format from this module. Legacy plaintext rows (pre-P0) are verified
 * once and immediately re-encrypted (lazy re-encrypt); without
 * AUTH_SECRET_KEY enrollment and verification refuse with an explicit
 * 503 instead of falling back to plaintext.
 */
export function authSecretKey(
  value: string | undefined = process.env.AUTH_SECRET_KEY,
): Buffer {
  return secretBoxKey(
    "AUTH_SECRET_KEY",
    value,
    "Szyfrowanie sekretów MFA nie jest skonfigurowane (brak AUTH_SECRET_KEY). " +
      "Ustaw 32-bajtowy klucz base64 w środowisku serwera.",
  );
}

export function isEncryptedTotpSecret(stored: string): boolean {
  return stored.startsWith("v1.");
}

export function encryptTotpSecret(
  plaintextBase32: string,
  key: Buffer = authSecretKey(),
): string {
  return encryptSecret(plaintextBase32, key);
}

export interface DecodedTotpSecret {
  readonly secretBase32: string;
  /** True when the stored value was legacy plaintext and must be rewritten. */
  readonly needsReencrypt: boolean;
}

export function decodeTotpSecret(
  stored: string,
  key: Buffer = authSecretKey(),
): DecodedTotpSecret {
  if (isEncryptedTotpSecret(stored)) {
    return {
      secretBase32: decryptSecret(
        stored,
        key,
        "Nie udało się odszyfrować sekretu MFA. Sprawdź AUTH_SECRET_KEY.",
      ),
      needsReencrypt: false,
    };
  }
  // Legacy plaintext: only reachable for rows written before P0. The key
  // is still required (authSecretKey throws without it) so the caller can
  // re-encrypt immediately; plaintext is never written back.
  return { secretBase32: stored, needsReencrypt: true };
}

/** Enrollment/write path: always stores ciphertext, never plaintext. */
export async function storeTotpSecret(
  pool: Pool,
  userId: string,
  plaintextBase32: string,
  key: Buffer = authSecretKey(),
): Promise<void> {
  await pool.query(
    `insert into mfa_secrets (user_id, totp_secret_encrypted)
     values ($1, $2)
     on conflict (user_id) do update
       set totp_secret_encrypted = excluded.totp_secret_encrypted`,
    [userId, encryptTotpSecret(plaintextBase32, key)],
  );
}

/**
 * Read path for verification: decrypts, and lazily re-encrypts a legacy
 * plaintext row in place. Returns null when no secret row exists.
 * Throws SecretBoxError (503) when AUTH_SECRET_KEY is missing/invalid.
 */
export async function loadTotpSecret(
  pool: Pool,
  userId: string,
  key: Buffer = authSecretKey(),
): Promise<string | null> {
  const { rows } = await pool.query(
    "select totp_secret_encrypted from mfa_secrets where user_id = $1",
    [userId],
  );
  const stored = (rows[0] as { totp_secret_encrypted: string } | undefined)
    ?.totp_secret_encrypted;
  if (!stored) return null;
  const decoded = decodeTotpSecret(stored, key);
  if (decoded.needsReencrypt) {
    await pool.query(
      "update mfa_secrets set totp_secret_encrypted = $2 where user_id = $1",
      [userId, encryptTotpSecret(decoded.secretBase32, key)],
    );
  }
  return decoded.secretBase32;
}

export { SecretBoxError };
