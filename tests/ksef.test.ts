import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { constants, privateDecrypt, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  KsefClient,
  KsefError,
  buildMetadataQuery,
  planSync,
  type InvoiceMetadata,
} from "../src/server/ksef/client.ts";
import {
  credentialKey,
  decryptCredential,
  encryptCredential,
} from "../src/server/ksef/credentials.ts";

/** Self-signed RSA cert standing in for the MF public-key certificate. */
function testCertificate(): { derBase64: string; privateKeyPem: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "saldo-ksef-test-"));
  try {
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", path.join(dir, "key.pem"),
      "-out", path.join(dir, "cert.pem"),
      "-days", "2", "-subj", "/CN=saldo-test",
    ], { stdio: "ignore" });
    execFileSync("openssl", [
      "x509", "-in", path.join(dir, "cert.pem"),
      "-outform", "DER", "-out", path.join(dir, "cert.der"),
    ], { stdio: "ignore" });
    return {
      derBase64: readFileSync(path.join(dir, "cert.der")).toString("base64"),
      privateKeyPem: readFileSync(path.join(dir, "key.pem"), "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("credential encryption round-trips and rejects wrong keys", () => {
  const key = randomBytes(32);
  const stored = encryptCredential("token-ksef-123", key);
  assert.equal(stored.includes("token-ksef-123"), false);
  assert.equal(decryptCredential(stored, key), "token-ksef-123");
  assert.throws(
    () => decryptCredential(stored, randomBytes(32)),
    (error: unknown) => error instanceof KsefError,
  );
  assert.throws(
    () => credentialKey(undefined),
    (error: unknown) =>
      error instanceof KsefError && error.code === "ksef_key_missing",
  );
  assert.throws(() => credentialKey(Buffer.alloc(16).toString("base64")));
});

test("metadata query targets purchase invoices by permanent storage", () => {
  const query = buildMetadataQuery(30, new Date("2026-12-12T12:00:00Z"));
  assert.equal(query.subjectType, "Subject2");
  assert.equal(query.dateRange.dateType, "PermanentStorage");
  assert.equal(query.dateRange.to, "2026-12-12T12:00:00.000Z");
  assert.equal(query.dateRange.from, "2026-11-12T12:00:00.000Z");
});

test("planSync is idempotent by KSeF number", () => {
  const invoice = (ksefNumber: string): InvoiceMetadata => ({
    ksefNumber,
    invoiceNumber: `FV/${ksefNumber}`,
    issueDate: "2026-12-01",
    permanentStorageDate: "2026-12-02T00:00:00Z",
  });
  const plan = planSync(
    [invoice("A"), invoice("B"), invoice("B"), invoice("C")],
    new Set(["A"]),
  );
  assert.deepEqual(plan.toDownload.map((i) => i.ksefNumber), ["B", "C"]);
  assert.equal(plan.duplicates, 2);
});

test("authenticate runs challenge, encrypted token, poll and redeem", async () => {
  const { derBase64, privateKeyPem } = testCertificate();
  const calls: { url: string; method: string; body?: string }[] = [];
  let statusCalls = 0;
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body as string });
    if (url.endsWith("/auth/challenge")) {
      return jsonResponse({
        challenge: "20261212-CR-TEST",
        timestamp: "2026-12-12T12:00:00Z",
        timestampMs: 1797076800000,
        clientIp: "127.0.0.1",
      });
    }
    if (url.endsWith("/security/public-key-certificates")) {
      return jsonResponse([
        {
          certificate: derBase64,
          certificateId: "cert-id",
          publicKeyId: "public-key-id",
          validFrom: "2026-01-01T00:00:00Z",
          validTo: "2027-01-01T00:00:00Z",
          usage: ["KsefTokenEncryption"],
        },
      ]);
    }
    if (url.endsWith("/auth/ksef-token")) {
      return jsonResponse(
        {
          referenceNumber: "20261212-AU-TEST",
          authenticationToken: { token: "auth-jwt", validUntil: "2026-12-12T13:00:00Z" },
        },
        202,
      );
    }
    if (url.includes("/auth/rev2/")) {
      statusCalls += 1;
      return jsonResponse({
        status:
          statusCalls === 1
            ? { code: 100, description: "Uwierzytelnianie w toku" }
            : { code: 200, description: "Uwierzytelnianie zakończone sukcesem" },
      });
    }
    if (url.endsWith("/auth/token/redeem")) {
      return jsonResponse({
        accessToken: { token: "access-jwt", validUntil: "2026-12-12T13:00:00Z" },
        refreshToken: { token: "refresh-jwt", validUntil: "2027-01-12T12:00:00Z" },
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  }) as typeof fetch;

  const client = new KsefClient({
    environment: "test",
    fetchFn,
    sleep: async () => undefined,
    now: () => new Date("2026-12-12T12:00:00Z"),
  });
  const accessToken = await client.authenticate("5265877635", "sekretny-token");
  assert.equal(accessToken, "access-jwt");
  assert.deepEqual(
    calls.map((call) => `${call.method} ${new URL(call.url).pathname}`),
    [
      "POST /v2/auth/challenge",
      "GET /v2/security/public-key-certificates",
      "POST /v2/auth/ksef-token",
      "GET /v2/auth/rev2/20261212-AU-TEST",
      "GET /v2/auth/rev2/20261212-AU-TEST",
      "POST /v2/auth/token/redeem",
    ],
  );
  const sent = JSON.parse(calls[2].body ?? "{}") as {
    contextIdentifier: { type: string; value: string };
    encryptedToken: string;
    publicKeyId: string;
  };
  assert.deepEqual(sent.contextIdentifier, { type: "Nip", value: "5265877635" });
  assert.equal(sent.publicKeyId, "public-key-id");
  const decrypted = privateDecrypt(
    {
      key: privateKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    Buffer.from(sent.encryptedToken, "base64"),
  ).toString("utf8");
  assert.equal(decrypted, "sekretny-token|1797076800000");
});

test("auth status 450 maps to a Polish invalid-token error", async () => {
  const { derBase64 } = testCertificate();
  const fetchFn = (async (url: string) => {
    if (url.endsWith("/auth/challenge")) {
      return jsonResponse({ challenge: "c", timestampMs: 1 });
    }
    if (url.endsWith("/security/public-key-certificates")) {
      return jsonResponse([
        {
          certificate: derBase64,
          certificateId: "x",
          publicKeyId: "y",
          validFrom: "2026-01-01T00:00:00Z",
          validTo: "2027-01-01T00:00:00Z",
          usage: ["KsefTokenEncryption"],
        },
      ]);
    }
    if (url.endsWith("/auth/ksef-token")) {
      return jsonResponse(
        {
          referenceNumber: "ref",
          authenticationToken: { token: "auth-jwt", validUntil: "2026-12-12T13:00:00Z" },
        },
        202,
      );
    }
    return jsonResponse({
      status: { code: 450, description: "błędny token", details: ["Nieprawidłowy token"] },
    });
  }) as typeof fetch;
  const client = new KsefClient({
    environment: "prod",
    fetchFn,
    sleep: async () => undefined,
    now: () => new Date("2026-12-12T12:00:00Z"),
  });
  await assert.rejects(
    () => client.authenticate("5265877635", "zly-token"),
    (error: unknown) =>
      error instanceof KsefError &&
      error.code === "ksef_token_invalid" &&
      /Token KSeF został odrzucony/.test(error.message),
  );
});

test("metadata query retries reads on 429 but auth posts do not retry", async () => {
  let queryCalls = 0;
  const fetchFn = (async (url: string) => {
    if (url.includes("/invoices/query/metadata")) {
      queryCalls += 1;
      if (queryCalls === 1) {
        return new Response("{}", {
          status: 429,
          headers: { "Retry-After": "1" },
        });
      }
      return jsonResponse({ hasMore: false, isTruncated: false, invoices: [] });
    }
    return jsonResponse({}, 500);
  }) as typeof fetch;
  const client = new KsefClient({
    environment: "test",
    fetchFn,
    sleep: async () => undefined,
  });
  const result = await client.queryPurchaseInvoices("access", 7);
  assert.deepEqual(result.invoices, []);
  assert.equal(queryCalls, 2);
  await assert.rejects(
    () => client.authenticate("5265877635", "token"),
    (error: unknown) => error instanceof KsefError,
  );
});
