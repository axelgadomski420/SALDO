import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  API_SCOPES,
  FORBIDDEN_API_SCOPES,
  WEBHOOK_MAX_ATTEMPTS,
  apiKeyHashMatches,
  decodeCursor,
  encodeCursor,
  etagFor,
  generateApiKey,
  hasScope,
  ifNoneMatchMatches,
  isPrivateIp,
  parseApiKey,
  parseLimit,
  signWebhook,
  validateIdempotencyKey,
  validateIpAllowlist,
  validateScopes,
  validateWebhookEvents,
  validateWebhookUrl,
  verifyWebhookSignature,
  webhookNextAttempt,
} from "../src/domain/publicApi.ts";
import { buildOpenApiSpec } from "../src/server/publicApi/openapi.ts";
import { PUBLIC_ROUTES } from "../src/server/publicApi/routes.ts";
import { rateLimitRulesFor } from "../src/server/security/rateLimit.ts";

test("scopes: valid set, dedupe, sensitive scopes rejected", () => {
  const valid = validateScopes(["twin:read", "twin:read", "documents:write"]);
  assert.ok(valid.ok);
  assert.deepEqual(valid.scopes, ["twin:read", "documents:write"]);
  assert.equal(validateScopes([]).ok, false);
  assert.equal(validateScopes(["nope:read"]).ok, false);
  for (const forbidden of FORBIDDEN_API_SCOPES) {
    assert.equal(validateScopes([forbidden]).ok, false, forbidden);
    assert.ok(!(API_SCOPES as readonly string[]).includes(forbidden));
  }
  assert.equal(hasScope(["twin:read"], "twin:read"), true);
  assert.equal(hasScope(["twin:read"], "documents:write"), false);
});

test("api key format, hash storage and constant-time match", () => {
  const generated = generateApiKey();
  assert.match(generated.key, /^saldo_live_[A-Za-z0-9_-]{8}_[A-Za-z0-9_-]{40,}$/);
  assert.equal(generated.prefix.length, 8);
  assert.equal(generated.secretHash.length, 64);
  assert.ok(!generated.secretHash.includes(generated.key));
  assert.deepEqual(parseApiKey(generated.key), {
    prefix: generated.prefix,
    key: generated.key,
  });
  assert.equal(apiKeyHashMatches(generated.key, generated.secretHash), true);
  assert.equal(apiKeyHashMatches(`${generated.key}x`, generated.secretHash), false);
  assert.equal(parseApiKey("nope"), null);
  assert.equal(parseApiKey(null), null);
  assert.equal(parseApiKey(`Bearer ${generated.key}`), null); // scheme stripped by caller
});

test("ip allowlist validation and private ip detection", () => {
  const allow = validateIpAllowlist(["203.0.113.10", "::1"]); assert.ok(allow.ok); assert.equal(allow.ips.length, 2);
  assert.equal(validateIpAllowlist(["999.1.1.1"]).ok, false);
  assert.equal(validateIpAllowlist(["example.com"]).ok, false);
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.1.1", "192.168.0.1",
    "169.254.169.254", "100.64.0.1", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1"]) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test("webhook url SSRF validation", () => {
  assert.equal(validateWebhookUrl("https://hooks.example.com/saldo").ok, true);
  for (const bad of [
    "http://hooks.example.com/x",
    "https://localhost/x",
    "https://127.0.0.1/x",
    "https://10.0.0.1/x",
    "https://169.254.169.254/latest/meta-data",
    "https://metadata.google.internal/x",
    "https://user:pass@hooks.example.com/x",
    "https://hooks.example.com:8443/x",
    "https://service.internal/x",
    "not a url",
  ]) {
    assert.equal(validateWebhookUrl(bad).ok, false, bad);
  }
  assert.equal(validateWebhookEvents(["document.created"]).ok, true);
  assert.equal(validateWebhookEvents(["invoice.deleted"]).ok, false);
  assert.equal(validateWebhookEvents([]).ok, false);
});

test("webhook signature sign/verify, stale and tampered rejected", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "1", type: "document.created" });
  const now = 1_800_000_000;
  const header = signWebhook(secret, now, body);
  assert.match(header, /^t=\d+,v1=[0-9a-f]{64}$/);
  assert.equal(verifyWebhookSignature(secret, header, body, now + 60), true);
  assert.equal(verifyWebhookSignature("whsec_other", header, body, now), false);
  assert.equal(verifyWebhookSignature(secret, header, `${body} `, now), false);
  assert.equal(verifyWebhookSignature(secret, header, body, now + 301), false);
  assert.equal(verifyWebhookSignature(secret, "garbage", body, now), false);
  assert.equal(verifyWebhookSignature(secret, "", body, now), false);
});

test("retry schedule reaches dead-letter bound", () => {
  const now = new Date("2026-12-13T00:00:00Z");
  assert.equal(webhookNextAttempt(1, now)?.getTime(), now.getTime() + 60_000);
  assert.ok((webhookNextAttempt(2, now)?.getTime() ?? 0) > now.getTime() + 60_000);
  assert.equal(webhookNextAttempt(7, now), null);
  assert.equal(WEBHOOK_MAX_ATTEMPTS, 7);
});

test("cursor pagination, limit, etag, idempotency key", () => {
  const cursor = encodeCursor("2026-12-13T10:00:00.000Z", "abc");
  assert.deepEqual(decodeCursor(cursor), { createdAt: "2026-12-13T10:00:00.000Z", id: "abc" });
  assert.equal(decodeCursor("!!!"), null);
  assert.equal(decodeCursor(null), null);
  assert.equal(parseLimit(null), 50);
  assert.equal(parseLimit("500"), 100);
  assert.equal(parseLimit("0"), 1);
  assert.equal(parseLimit("x"), 50);
  const etag = etagFor('{"a":1}');
  assert.equal(ifNoneMatchMatches(etag, etag), true);
  assert.equal(ifNoneMatchMatches(`W/${etag}`, etag), true);
  assert.equal(ifNoneMatchMatches('"other"', etag), false);
  assert.equal(ifNoneMatchMatches(null, etag), false);
  assert.equal(validateIdempotencyKey("order-12345678"), "order-12345678");
  assert.equal(validateIdempotencyKey("short"), null);
  assert.equal(validateIdempotencyKey("has space in it......"), null);
});

test("openapi spec agrees with route registry and files on disk", () => {
  const spec = buildOpenApiSpec("https://saldo.example.com") as {
    openapi: string;
    paths: Record<string, Record<string, { operationId: string; "x-required-scope": string }>>;
    "x-webhook-events": string[];
    components: { securitySchemes: Record<string, unknown> };
  };
  assert.equal(spec.openapi, "3.1.0");
  for (const route of PUBLIC_ROUTES) {
    const operation = spec.paths[route.path]?.[route.method.toLowerCase()];
    assert.ok(operation, `${route.method} ${route.path} missing in spec`);
    assert.equal(operation.operationId, route.operationId);
    assert.equal(operation["x-required-scope"], route.scope);
    assert.ok((API_SCOPES as readonly string[]).includes(route.scope));
  }
  // Every v1 route file on disk must be declared in the registry.
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(`${dir}/${entry.name}`)
        : entry.name === "route.ts"
          ? [`${dir}/${entry.name}`]
          : [],
    );
  for (const file of walk("src/app/api/v1")) {
    const path = file.replace("src/app", "").replace("/route.ts", "");
    const source = readFileSync(file, "utf8");
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      if (new RegExp(`export async function ${method}\\b`).test(source)) {
        assert.ok(
          PUBLIC_ROUTES.some((r) => r.path === path && r.method === method.toLowerCase()),
          `${method} ${path} not in PUBLIC_ROUTES`,
        );
      }
    }
  }
  assert.deepEqual(spec["x-webhook-events"], [
    "document.created", "invoice.accepted", "finding.created",
    "briefing.ready", "payment.package_ready",
  ]);
  assert.ok(spec.components.securitySchemes.apiKey);
  const serialized = JSON.stringify(spec);
  for (const forbidden of ["payroll:read", "billing:write", "autonomy:write"]) {
    assert.ok(!serialized.includes(forbidden), forbidden);
  }
});

test("rate limit rules cover v1 writes and settings api", () => {
  const rules = rateLimitRulesFor("/api/v1/documents", "POST");
  assert.ok(rules.some((r) => r.name === "public-api-ip"));
  const settings = rateLimitRulesFor("/api/settings/api/keys", "POST");
  assert.ok(settings.some((r) => r.name === "api-settings-session"));
});
