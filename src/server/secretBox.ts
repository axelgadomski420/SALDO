import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM encryption for provider credentials at rest (KSeF tokens,
 * banking provider secrets). The 32-byte key lives in an environment
 * variable outside the database; without it the integration refuses to
 * store or read credentials — plaintext is never an option.
 * Format: v1.<iv base64>.<authTag base64>.<ciphertext base64>
 */
export class SecretBoxError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function secretBoxKey(
  envName: string,
  value: string | undefined,
  missingMessage: string,
): Buffer {
  if (!value) {
    throw new SecretBoxError(503, "secret_key_missing", missingMessage);
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new SecretBoxError(
      503,
      "secret_key_invalid",
      `${envName} musi być kluczem 32-bajtowym zakodowanym w base64.`,
    );
  }
  return key;
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ciphertext.toString("base64"),
  ].join(".");
}

export function decryptSecret(
  stored: string,
  key: Buffer,
  corruptMessage: string,
): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext) {
    throw new SecretBoxError(500, "secret_corrupt", corruptMessage);
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new SecretBoxError(500, "secret_undecryptable", corruptMessage);
  }
}
