import assert from "node:assert/strict";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";
import { test } from "node:test";

import {
  pushConfig,
  sendPushToOrganization,
  sendPushToPlatformAdmins,
  sendPushToUser,
  type PushPool,
} from "../src/server/push/service.ts";
import {
  base64UrlDecode,
  base64UrlEncode,
  encryptPushPayload,
  generateVapidKeys,
  validatePushSubscription,
  vapidAuthorization,
} from "../src/server/push/webpush.ts";

test("generateVapidKeys returns a 65-byte point and 32-byte scalar", () => {
  const keys = generateVapidKeys();
  const publicBytes = base64UrlDecode(keys.publicKey);
  assert.equal(publicBytes.length, 65);
  assert.equal(publicBytes[0], 0x04);
  assert.equal(base64UrlDecode(keys.privateKey).length, 32);
  // Canonical base64url, no padding.
  assert.equal(keys.publicKey, base64UrlEncode(publicBytes));
  assert.ok(!keys.publicKey.includes("="));
  // Each call is a fresh pair.
  assert.notEqual(generateVapidKeys().publicKey, keys.publicKey);
});

test("vapidAuthorization builds a verifiable ES256 JWT", () => {
  const keys = generateVapidKeys();
  const now = 1_800_000_000_000;
  const header = vapidAuthorization({
    endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
    subject: "mailto:kontakt@example.com",
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    now,
  });
  const match = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.ok(match);
  assert.equal(match[2], keys.publicKey);

  const [encodedHeader, encodedClaims, encodedSignature] =
    match[1].split(".");
  assert.deepEqual(JSON.parse(base64UrlDecode(encodedHeader).toString()), {
    typ: "JWT",
    alg: "ES256",
  });
  const claims = JSON.parse(base64UrlDecode(encodedClaims).toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "mailto:kontakt@example.com");
  assert.equal(claims.exp, Math.floor(now / 1000) + 12 * 60 * 60);

  const point = base64UrlDecode(keys.publicKey);
  const publicKey = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: base64UrlEncode(point.subarray(1, 33)),
      y: base64UrlEncode(point.subarray(33, 65)),
    },
    format: "jwk",
  });
  const signature = base64UrlDecode(encodedSignature);
  assert.equal(signature.length, 64); // JOSE r||s, not DER
  assert.ok(
    verify(
      "sha256",
      Buffer.from(`${encodedHeader}.${encodedClaims}`, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      signature,
    ),
  );
});

/** Recipient side of RFC 8291/8188, implemented independently in the test. */
function decryptPushPayload(
  body: Buffer,
  uaPrivateKey: string,
  uaPublicKey: string,
  auth: string,
): Buffer {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  assert.equal(recordSize, 4096);
  const idLength = body.readUInt8(20);
  assert.equal(idLength, 65);
  const asPublic = body.subarray(21, 21 + idLength);
  assert.equal(asPublic[0], 0x04);
  const ciphertext = body.subarray(21 + idLength);

  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(base64UrlDecode(uaPrivateKey));
  const ecdhSecret = ecdh.computeSecret(asPublic);
  const uaPublic = base64UrlDecode(uaPublicKey);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPublic,
    asPublic,
  ]);
  const ikm = Buffer.from(
    hkdfSync("sha256", ecdhSecret, base64UrlDecode(auth), keyInfo, 32),
  );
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
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  return Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
}

test("encryptPushPayload round-trips through the recipient decryption", () => {
  const subscriber = generateVapidKeys();
  const auth = base64UrlEncode(randomBytes(16));
  const payload = JSON.stringify({ title: "SALDO", body: "Faktura opłacona" });

  const { body, contentEncoding } = encryptPushPayload({
    payload,
    p256dh: subscriber.publicKey,
    auth,
  });
  assert.equal(contentEncoding, "aes128gcm");
  // Header: salt(16) || rs(4) || idlen(1) || as_public(65), then
  // ciphertext = plaintext + delimiter(1) + GCM tag(16).
  assert.equal(body.length, 86 + Buffer.byteLength(payload) + 1 + 16);

  const plaintext = decryptPushPayload(
    body,
    subscriber.privateKey,
    subscriber.publicKey,
    auth,
  );
  assert.equal(plaintext[plaintext.length - 1], 0x02); // final-record delimiter
  assert.equal(
    plaintext.subarray(0, plaintext.length - 1).toString("utf8"),
    payload,
  );
});

test("encryptPushPayload is deterministic with fixed salt and ephemeral key", () => {
  const subscriber = generateVapidKeys();
  const ephemeral = generateVapidKeys();
  const auth = base64UrlEncode(Buffer.alloc(16, 7));
  const salt = Buffer.alloc(16, 3);
  const first = encryptPushPayload({
    payload: "test",
    p256dh: subscriber.publicKey,
    auth,
    salt,
    ephemeral,
  });
  const second = encryptPushPayload({
    payload: "test",
    p256dh: subscriber.publicKey,
    auth,
    salt,
    ephemeral,
  });
  assert.deepEqual(first.body, second.body);
  assert.deepEqual(first.body.subarray(0, 16), salt);
  assert.deepEqual(
    first.body.subarray(21, 86),
    base64UrlDecode(ephemeral.publicKey),
  );
});

test("validatePushSubscription accepts browser shape and normalizes", () => {
  const keys = generateVapidKeys();
  const auth = base64UrlEncode(randomBytes(16));
  const normalized = validatePushSubscription({
    endpoint: "https://push.example.com/send/xyz",
    keys: { p256dh: keys.publicKey, auth },
  });
  assert.deepEqual(normalized, {
    endpoint: "https://push.example.com/send/xyz",
    p256dh: keys.publicKey,
    auth,
  });
  // Audit SEC-01: loopback/private endpoints are SSRF and rejected by
  // default; only an explicit dev opt-in allows localhost.
  assert.throws(
    () =>
      validatePushSubscription({
        endpoint: "http://localhost:3000/push",
        p256dh: keys.publicKey,
        auth,
      }),
    /SSRF/,
  );
  assert.ok(
    validatePushSubscription(
      {
        endpoint: "http://localhost:3000/push",
        p256dh: keys.publicKey,
        auth,
      },
      { allowLoopback: true },
    ),
  );
  for (const endpoint of [
    "https://127.0.0.1/push",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/push",
    "https://push.example.com:8443/push",
  ]) {
    assert.throws(
      () => validatePushSubscription({ endpoint, p256dh: keys.publicKey, auth }),
      /SSRF/,
      endpoint,
    );
  }
});

test("validatePushSubscription rejects invalid subscriptions in Polish", () => {
  const keys = generateVapidKeys();
  const auth = base64UrlEncode(randomBytes(16));
  const valid = {
    endpoint: "https://push.example.com/send/xyz",
    p256dh: keys.publicKey,
    auth,
  };

  assert.throws(
    () => validatePushSubscription({ ...valid, endpoint: "http://push.example.com/x" }),
    /HTTPS/,
  );
  assert.throws(
    () => validatePushSubscription({ ...valid, endpoint: "nie-url" }),
    /URL/,
  );
  assert.throws(
    () =>
      validatePushSubscription({
        ...valid,
        p256dh: base64UrlEncode(randomBytes(65)),
      }),
    /p256dh/,
  );
  assert.throws(
    () =>
      validatePushSubscription({
        ...valid,
        p256dh: base64UrlEncode(randomBytes(32)),
      }),
    /p256dh/,
  );
  assert.throws(
    () =>
      validatePushSubscription({
        ...valid,
        auth: base64UrlEncode(randomBytes(8)),
      }),
    /auth/,
  );
  assert.throws(() => validatePushSubscription(null), /obiektem/);
  assert.throws(() => validatePushSubscription({}), /endpoint/);
});

test("pushConfig reports not configured without env and never guesses keys", () => {
  const missing = pushConfig({});
  assert.equal(missing.configured, false);

  const keys = generateVapidKeys();
  assert.equal(
    pushConfig({ VAPID_PUBLIC_KEY: keys.publicKey }).configured,
    false,
  );
  assert.equal(
    pushConfig({
      VAPID_PUBLIC_KEY: "krótki",
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_SUBJECT: "mailto:kontakt@example.com",
    }).configured,
    false,
  );
  assert.equal(
    pushConfig({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_SUBJECT: "kontakt@example.com",
    }).configured,
    false,
  );

  const configured = pushConfig({
    VAPID_PUBLIC_KEY: keys.publicKey,
    VAPID_PRIVATE_KEY: keys.privateKey,
    VAPID_SUBJECT: "mailto:kontakt@example.com",
  });
  assert.deepEqual(configured, {
    configured: true,
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    subject: "mailto:kontakt@example.com",
  });
});

function configuredEnv() {
  const keys = generateVapidKeys();
  return {
    VAPID_PUBLIC_KEY: keys.publicKey,
    VAPID_PRIVATE_KEY: keys.privateKey,
    VAPID_SUBJECT: "mailto:kontakt@example.com",
  };
}

test("sendPushToUser without configuration touches neither pool nor network", async () => {
  const explodingPool: PushPool = {
    query: async () => {
      throw new Error("pool nie powinien być użyty bez konfiguracji");
    },
  };
  let fetchCalls = 0;
  const result = await sendPushToUser(
    explodingPool,
    "user-1",
    { title: "SALDO", body: "test" },
    {
      env: {},
      fetchFn: (async () => {
        fetchCalls += 1;
        return new Response(null, { status: 201 });
      }) as typeof fetch,
    },
  );
  assert.deepEqual(result, {
    configured: false,
    sent: 0,
    failed: 0,
    removed: 0,
  });
  assert.equal(fetchCalls, 0);
});

test("sendPushToUser sends encrypted payload and removes gone subscriptions", async () => {
  const subscriber = generateVapidKeys();
  const auth = base64UrlEncode(randomBytes(16));
  const deleted: unknown[][] = [];
  const pool: PushPool = {
    query: async (text, params = []) => {
      if (text.includes("delete from push_subscriptions")) {
        deleted.push(params);
        return { rows: [] };
      }
      return {
        rows: [
          {
            id: "sub-ok",
            endpoint: "https://push.example.com/send/ok",
            p256dh: subscriber.publicKey,
            auth,
          },
          {
            id: "sub-gone",
            endpoint: "https://push.example.com/send/gone",
            p256dh: subscriber.publicKey,
            auth,
          },
          {
            id: "sub-error",
            endpoint: "https://push.example.com/send/error",
            p256dh: subscriber.publicKey,
            auth,
          },
        ],
      };
    },
  };

  const requests: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    if (url.endsWith("/gone")) return new Response(null, { status: 410 });
    if (url.endsWith("/error")) return new Response(null, { status: 500 });
    return new Response(null, { status: 201 });
  }) as typeof fetch;

  const result = await sendPushToUser(
    pool,
    "user-1",
    {
      title: "SALDO",
      body: "Termin płatności jutro",
      url: "/taxes",
      tag: "tax-deadline",
      critical: true,
    },
    { env: configuredEnv(), fetchFn },
  );
  assert.deepEqual(result, { configured: true, sent: 1, failed: 1, removed: 1 });
  assert.deepEqual(deleted, [["sub-gone"]]);
  assert.equal(requests.length, 3);

  const headers = requests[0].init.headers as Record<string, string>;
  assert.match(headers.Authorization, /^vapid t=[^,]+, k=.+$/);
  assert.equal(headers["Content-Encoding"], "aes128gcm");
  assert.equal(headers.TTL, "86400");
  assert.equal(headers.Urgency, "high");

  const body = Buffer.from(requests[0].init.body as Uint8Array);
  const plaintext = decryptPushPayload(
    body,
    subscriber.privateKey,
    subscriber.publicKey,
    auth,
  );
  assert.deepEqual(
    JSON.parse(plaintext.subarray(0, plaintext.length - 1).toString("utf8")),
    {
      title: "SALDO",
      body: "Termin płatności jutro",
      url: "/taxes",
      tag: "tax-deadline",
    },
  );
});

test("sendPushToUser trims an oversized body to about 3 KB of JSON", async () => {
  const subscriber = generateVapidKeys();
  const auth = base64UrlEncode(randomBytes(16));
  const pool: PushPool = {
    query: async () => ({
      rows: [
        {
          id: "sub-1",
          endpoint: "https://push.example.com/send/ok",
          p256dh: subscriber.publicKey,
          auth,
        },
      ],
    }),
  };
  let sentBody: Buffer | undefined;
  const fetchFn = (async (_url: string, init: RequestInit) => {
    sentBody = Buffer.from(init.body as Uint8Array);
    return new Response(null, { status: 201 });
  }) as typeof fetch;

  const result = await sendPushToUser(
    pool,
    "user-1",
    { title: "SALDO", body: "ą".repeat(10_000) },
    { env: configuredEnv(), fetchFn },
  );
  assert.equal(result.sent, 1);
  assert.ok(sentBody);
  const plaintext = decryptPushPayload(
    sentBody,
    subscriber.privateKey,
    subscriber.publicKey,
    auth,
  );
  const json = plaintext.subarray(0, plaintext.length - 1);
  assert.ok(json.length <= 3072, `JSON ma ${json.length} bajtów`);
  assert.equal(JSON.parse(json.toString("utf8")).title, "SALDO");
});

test("payload urgency sets the Urgency header and overrides critical", async () => {
  const subscriber = generateVapidKeys();
  const auth = base64UrlEncode(randomBytes(16));
  const pool: PushPool = {
    query: async () => ({
      rows: [
        {
          id: "sub-1",
          endpoint: "https://push.example.com/send/ok",
          p256dh: subscriber.publicKey,
          auth,
        },
      ],
    }),
  };
  const urgencies: string[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    urgencies.push((init.headers as Record<string, string>).Urgency);
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  const deps = { env: configuredEnv(), fetchFn };

  await sendPushToUser(pool, "u", { title: "t", body: "b" }, deps);
  await sendPushToUser(
    pool,
    "u",
    { title: "t", body: "b", urgency: "high" },
    deps,
  );
  await sendPushToUser(
    pool,
    "u",
    { title: "t", body: "b", critical: true, urgency: "normal" },
    deps,
  );
  assert.deepEqual(urgencies, ["normal", "high", "normal"]);
});

test("organization and platform-admin sends resolve recipients via memberships/users", async () => {
  const subscriber = generateVapidKeys();
  const auth = base64UrlEncode(randomBytes(16));
  const queries: string[] = [];
  const pool: PushPool = {
    query: async (text) => {
      queries.push(text);
      if (text.includes("from memberships")) {
        return { rows: [{ user_id: "user-1" }, { user_id: "user-2" }] };
      }
      if (text.includes("from users")) {
        return { rows: [{ id: "admin-1" }] };
      }
      return {
        rows: [
          {
            id: "sub-1",
            endpoint: "https://push.example.com/send/ok",
            p256dh: subscriber.publicKey,
            auth,
          },
        ],
      };
    },
  };
  const fetchFn = (async () =>
    new Response(null, { status: 201 })) as typeof fetch;
  const env = {
    ...configuredEnv(),
    PLATFORM_ADMIN_EMAILS: "Admin@Example.com, drugi@example.com",
  };

  const org = await sendPushToOrganization(
    pool,
    "org-1",
    { title: "SALDO", body: "test" },
    ["owner", "admin"],
    { env, fetchFn },
  );
  assert.deepEqual(org, { configured: true, sent: 2, failed: 0, removed: 0 });
  assert.ok(queries.some((q) => q.includes("from memberships")));

  const admins = await sendPushToPlatformAdmins(
    pool,
    { title: "SALDO", body: "test" },
    { env, fetchFn },
  );
  assert.deepEqual(admins, {
    configured: true,
    sent: 1,
    failed: 0,
    removed: 0,
  });

  // Without PLATFORM_ADMIN_EMAILS nobody is notified, honestly.
  const none = await sendPushToPlatformAdmins(
    pool,
    { title: "SALDO", body: "test" },
    { env: configuredEnv(), fetchFn },
  );
  assert.deepEqual(none, { configured: true, sent: 0, failed: 0, removed: 0 });
});
