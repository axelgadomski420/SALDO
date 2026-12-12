import { KsefError } from "./client.ts";
import {
  SecretBoxError,
  decryptSecret,
  encryptSecret,
  secretBoxKey,
} from "../secretBox.ts";

/**
 * KSeF tokens are stored AES-256-GCM encrypted with a key from
 * KSEF_CREDENTIAL_KEY (32 bytes, base64) — see src/server/secretBox.ts.
 * Without the key the integration refuses to store or read credentials.
 */
function asKsefError(error: unknown): never {
  if (error instanceof SecretBoxError) {
    const code =
      error.code === "secret_key_missing"
        ? "ksef_key_missing"
        : error.code === "secret_key_invalid"
          ? "ksef_key_invalid"
          : error.code === "secret_corrupt"
            ? "ksef_credential_corrupt"
            : "ksef_credential_undecryptable";
    throw new KsefError(error.status, code, error.message);
  }
  throw error;
}

export function credentialKey(
  value: string | undefined = process.env.KSEF_CREDENTIAL_KEY,
): Buffer {
  try {
    return secretBoxKey(
      "KSEF_CREDENTIAL_KEY",
      value,
      "Integracja KSeF nie jest skonfigurowana na serwerze (brak KSEF_CREDENTIAL_KEY). Token nie został zapisany.",
    );
  } catch (error) {
    return asKsefError(error);
  }
}

export function encryptCredential(plaintext: string, key: Buffer): string {
  return encryptSecret(plaintext, key);
}

export function decryptCredential(stored: string, key: Buffer): string {
  try {
    return decryptSecret(
      stored,
      key,
      "Nie udało się odszyfrować tokenu KSeF (zmieniony klucz szyfrujący?). Połącz integrację ponownie.",
    );
  } catch (error) {
    return asKsefError(error);
  }
}
