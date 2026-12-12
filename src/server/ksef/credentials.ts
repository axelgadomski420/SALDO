import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { KsefError } from "./client.ts";

/**
 * KSeF tokens are stored AES-256-GCM encrypted with a key from
 * KSEF_CREDENTIAL_KEY (32 bytes, base64). Without the key the integration
 * refuses to store or read credentials — plaintext is never an option.
 * Format: v1.<iv base64>.<authTag base64>.<ciphertext base64>
 */
export function credentialKey(
  value: string | undefined = process.env.KSEF_CREDENTIAL_KEY,
): Buffer {
  if (!value) {
    throw new KsefError(
      503,
      "ksef_key_missing",
      "Integracja KSeF nie jest skonfigurowana na serwerze (brak KSEF_CREDENTIAL_KEY). Token nie został zapisany.",
    );
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new KsefError(
      503,
      "ksef_key_invalid",
      "KSEF_CREDENTIAL_KEY musi być kluczem 32-bajtowym zakodowanym w base64. Token nie został zapisany.",
    );
  }
  return key;
}

export function encryptCredential(plaintext: string, key: Buffer): string {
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

export function decryptCredential(stored: string, key: Buffer): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext) {
    throw new KsefError(
      500,
      "ksef_credential_corrupt",
      "Zapisany token KSeF ma nieznany format. Połącz integrację ponownie.",
    );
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
    throw new KsefError(
      500,
      "ksef_credential_undecryptable",
      "Nie udało się odszyfrować tokenu KSeF (zmieniony klucz szyfrujący?). Połącz integrację ponownie.",
    );
  }
}
