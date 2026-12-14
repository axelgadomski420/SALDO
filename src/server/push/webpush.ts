import { validateWebhookUrl } from "../../domain/publicApi.ts";
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";

/**
 * Web Push cryptography from scratch (no dependencies):
 * - VAPID (RFC 8292): ES256 JWT signed with a P-256 key pair.
 * - Payload encryption (RFC 8291 + RFC 8188 "aes128gcm" content encoding).
 *
 * Everything here is pure: no env, no network, no database. Configuration
 * and delivery live in ./service.ts. Keys are never invented here — callers
 * either generate a fresh pair explicitly (generateVapidKeys) or pass the
 * operator-configured pair.
 */

export function base64UrlEncode(data: Buffer | Uint8Array | string): string {
  const buffer =
    typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  return buffer.toString("base64url");
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

export function base64UrlDecode(value: string): Buffer {
  if (typeof value !== "string" || !BASE64URL_PATTERN.test(value.trim())) {
    throw new Error("Nieprawidłowy zapis base64url.");
  }
  return Buffer.from(value.trim(), "base64url");
}

function padTo(buffer: Buffer, length: number): Buffer {
  if (buffer.length === length) return buffer;
  if (buffer.length > length) {
    throw new Error("Wartość kryptograficzna jest dłuższa niż oczekiwano.");
  }
  return Buffer.concat([Buffer.alloc(length - buffer.length), buffer]);
}

export interface VapidKeys {
  /** 65-byte uncompressed P-256 point (0x04 || x || y), base64url. */
  publicKey: string;
  /** 32-byte raw private scalar, base64url. Secret — env only. */
  privateKey: string;
}

export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const publicJwk = publicKey.export({ format: "jwk" });
  const privateJwk = privateKey.export({ format: "jwk" });
  if (!publicJwk.x || !publicJwk.y || !privateJwk.d) {
    throw new Error("Nie udało się wygenerować kluczy VAPID.");
  }
  const point = Buffer.concat([
    Buffer.from([0x04]),
    padTo(base64UrlDecode(publicJwk.x), 32),
    padTo(base64UrlDecode(publicJwk.y), 32),
  ]);
  return {
    publicKey: base64UrlEncode(point),
    privateKey: base64UrlEncode(padTo(base64UrlDecode(privateJwk.d), 32)),
  };
}

function splitPublicPoint(publicKey: string): { x: string; y: string } {
  const point = base64UrlDecode(publicKey);
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error(
      "Klucz publiczny VAPID musi być 65-bajtowym punktem P-256 (0x04 || x || y).",
    );
  }
  return {
    x: base64UrlEncode(point.subarray(1, 33)),
    y: base64UrlEncode(point.subarray(33, 65)),
  };
}

export interface VapidAuthorizationInput {
  endpoint: string;
  /** "mailto:..." or "https://..." contact URI (RFC 8292 "sub"). */
  subject: string;
  publicKey: string;
  privateKey: string;
  /** Milliseconds since epoch; injectable for tests. */
  now?: number;
}

/**
 * Builds the `Authorization: vapid t=<JWT>, k=<publicKey>` header value.
 * The JWT is ES256 (ECDSA P-256 + SHA-256, JOSE r||s signature format),
 * audience is the push endpoint origin, lifetime 12 hours.
 */
export function vapidAuthorization(input: VapidAuthorizationInput): string {
  const { x, y } = splitPublicPoint(input.publicKey);
  const privateScalar = base64UrlDecode(input.privateKey);
  if (privateScalar.length !== 32) {
    throw new Error("Klucz prywatny VAPID musi mieć 32 bajty.");
  }
  const key = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x,
      y,
      d: base64UrlEncode(privateScalar),
    },
    format: "jwk",
  });

  const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000);
  const header = { typ: "JWT", alg: "ES256" };
  const claims = {
    aud: new URL(input.endpoint).origin,
    exp: nowSeconds + 12 * 60 * 60,
    sub: input.subject,
  };
  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(claims))}`;
  const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  const jwt = `${signingInput}.${base64UrlEncode(signature)}`;
  return `vapid t=${jwt}, k=${input.publicKey}`;
}

export interface EncryptPushPayloadInput {
  payload: Buffer | string;
  /** Subscriber P-256 public key, base64url 65-byte uncompressed point. */
  p256dh: string;
  /** Subscriber auth secret, base64url, at least 16 bytes. */
  auth: string;
  /** Test-only: fixed 16-byte salt instead of a random one. */
  salt?: Buffer;
  /** Test-only: fixed ephemeral key pair instead of a fresh one. */
  ephemeral?: VapidKeys;
}

export interface EncryptedPushPayload {
  body: Buffer;
  contentEncoding: "aes128gcm";
}

const RECORD_SIZE = 4096;

/**
 * RFC 8291 message encryption with the RFC 8188 "aes128gcm" encoding:
 * ephemeral P-256 ECDH against the subscriber key, HKDF-SHA256 key
 * schedule, single AES-128-GCM record with a 0x02 final-record delimiter.
 * Body layout: salt(16) || rs uint32BE || idlen(1) || as_public(65) ||
 * ciphertext (including the 16-byte GCM tag).
 */
export function encryptPushPayload(
  input: EncryptPushPayloadInput,
): EncryptedPushPayload {
  const uaPublic = base64UrlDecode(input.p256dh);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error(
      "Klucz p256dh subskrypcji musi być 65-bajtowym punktem P-256.",
    );
  }
  const authSecret = base64UrlDecode(input.auth);
  if (authSecret.length < 16) {
    throw new Error("Sekret auth subskrypcji musi mieć co najmniej 16 bajtów.");
  }

  const ephemeral = input.ephemeral ?? generateVapidKeys();
  const asPublic = base64UrlDecode(ephemeral.publicKey);
  if (asPublic.length !== 65 || asPublic[0] !== 0x04) {
    throw new Error("Efemeryczny klucz publiczny musi być punktem P-256.");
  }
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(padTo(base64UrlDecode(ephemeral.privateKey), 32));
  const ecdhSecret = padTo(ecdh.computeSecret(uaPublic), 32);

  // RFC 8291 §3.3: IKM = HKDF(salt=auth_secret, IKM=ecdh_secret,
  // info="WebPush: info" || 0x00 || ua_public || as_public, L=32).
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPublic,
    asPublic,
  ]);
  const ikm = Buffer.from(
    hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32),
  );

  // RFC 8188 §2.2/2.3: CEK and nonce from IKM with a random salt.
  const salt = input.salt ?? randomBytes(16);
  if (salt.length !== 16) {
    throw new Error("Sól szyfrowania push musi mieć 16 bajtów.");
  }
  const cek = Buffer.from(
    hkdfSync(
      "sha256",
      ikm,
      salt,
      Buffer.from("Content-Encoding: aes128gcm\0", "utf8"),
      16,
    ),
  );
  const nonce = Buffer.from(
    hkdfSync(
      "sha256",
      ikm,
      salt,
      Buffer.from("Content-Encoding: nonce\0", "utf8"),
      12,
    ),
  );

  const plaintext =
    typeof input.payload === "string"
      ? Buffer.from(input.payload, "utf8")
      : input.payload;
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);

  return {
    body: Buffer.concat([header, asPublic, ciphertext]),
    contentEncoding: "aes128gcm",
  };
}

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Validates a browser PushSubscription. Accepts both the flat shape
 * {endpoint, p256dh, auth} and the browser's {endpoint, keys:{p256dh,auth}}.
 * Returns the normalized subscription (canonical base64url without padding)
 * or throws an Error with a Polish message.
 */
export function validatePushSubscription(
  input: unknown,
  options: { allowLoopback?: boolean } = {},
): PushSubscriptionInput {
  if (typeof input !== "object" || input === null) {
    throw new Error("Subskrypcja push musi być obiektem.");
  }
  const record = input as Record<string, unknown>;
  const keys =
    typeof record.keys === "object" && record.keys !== null
      ? (record.keys as Record<string, unknown>)
      : record;

  const endpoint = record.endpoint;
  if (typeof endpoint !== "string" || endpoint.length === 0) {
    throw new Error("Subskrypcja push wymaga adresu endpoint.");
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("Adres endpoint subskrypcji push nie jest poprawnym URL.");
  }
  // SSRF guard (audit SEC-01): the server POSTs to this endpoint, so it
  // must be a public https URL on port 443 — same rules as outbound
  // webhooks. Loopback is allowed only with an explicit operator opt-in
  // for local development (SALDO_PUSH_ALLOW_LOOPBACK=true), never by
  // default in any environment.
  const isLocalhost =
    url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (options.allowLoopback && isLocalhost) {
    // explicit dev opt-in
  } else {
    const verdict = validateWebhookUrl(endpoint);
    if (!verdict.ok) {
      throw new Error(
        "Adres endpoint subskrypcji push musi być publicznym adresem HTTPS na porcie 443 (blokada SSRF).",
      );
    }
  }

  const p256dh = keys.p256dh;
  if (typeof p256dh !== "string" || p256dh.length === 0) {
    throw new Error("Subskrypcja push wymaga klucza p256dh.");
  }
  let p256dhBytes: Buffer;
  try {
    p256dhBytes = base64UrlDecode(p256dh);
  } catch {
    throw new Error("Klucz p256dh subskrypcji push nie jest poprawnym base64url.");
  }
  if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) {
    throw new Error(
      "Klucz p256dh subskrypcji push musi być 65-bajtowym punktem P-256 zaczynającym się od 0x04.",
    );
  }

  const auth = keys.auth;
  if (typeof auth !== "string" || auth.length === 0) {
    throw new Error("Subskrypcja push wymaga sekretu auth.");
  }
  let authBytes: Buffer;
  try {
    authBytes = base64UrlDecode(auth);
  } catch {
    throw new Error("Sekret auth subskrypcji push nie jest poprawnym base64url.");
  }
  if (authBytes.length < 16) {
    throw new Error(
      "Sekret auth subskrypcji push musi mieć co najmniej 16 bajtów.",
    );
  }

  return {
    endpoint: url.toString(),
    p256dh: base64UrlEncode(p256dhBytes),
    auth: base64UrlEncode(authBytes),
  };
}
