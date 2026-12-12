import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

/**
 * Password hashing with scrypt (node:crypto), per-password random salt.
 * Stored format: scrypt$N$r$p$saltBase64url$hashBase64url
 * Parameters are stored with the hash so they can be raised later without
 * invalidating existing credentials.
 */
const PARAMS = { N: 16384, r: 8, p: 1, keyLength: 64, saltLength: 16 } as const;

export function validatePassword(password: string): string[] {
  const errors: string[] = [];
  if (password.length < 12) errors.push("Hasło musi mieć co najmniej 12 znaków.");
  if (password.length > 128) errors.push("Hasło może mieć najwyżej 128 znaków.");
  if (!/[a-ząćęłńóśźż]/i.test(password)) errors.push("Hasło musi zawierać literę.");
  if (!/\d/.test(password)) errors.push("Hasło musi zawierać cyfrę.");
  return errors;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(PARAMS.saltLength);
  const derived = (await scryptAsync(password, salt, PARAMS.keyLength, {
    N: PARAMS.N,
    r: PARAMS.r,
    p: PARAMS.p,
    maxmem: 64 * 1024 * 1024,
  }));
  return [
    "scrypt",
    PARAMS.N,
    PARAMS.r,
    PARAMS.p,
    salt.toString("base64url"),
    derived.toString("base64url"),
  ].join("$");
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, nRaw, rRaw, pRaw, saltRaw, hashRaw] = parts;
  const N = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  if (![N, r, p].every((v) => Number.isSafeInteger(v) && v > 0)) return false;

  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(saltRaw, "base64url");
    expected = Buffer.from(hashRaw, "base64url");
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;

  const derived = (await scryptAsync(password, salt, expected.length, {
    N,
    r,
    p,
    maxmem: 64 * 1024 * 1024,
  }));
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

let dummyHash: Promise<string> | undefined;

/**
 * Verifying against a dummy hash for unknown accounts keeps login timing
 * similar whether or not the email exists.
 */
export function verifyAgainstDummy(password: string): Promise<boolean> {
  dummyHash ??= hashPassword("saldo-dummy-password-for-timing");
  return dummyHash.then((hash) => verifyPassword(password, hash));
}
