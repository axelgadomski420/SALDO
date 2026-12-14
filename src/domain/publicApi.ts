import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * SALDO public API (OpenAPI / API publiczne): API keys with scopes,
 * outgoing webhooks and the v1 surface. Sensitive areas (payroll,
 * billing, autonomy) are deliberately NOT available to API keys in v1 —
 * a leaked key must never reach salaries, subscriptions or mandates.
 */

export const API_SCOPES = [
  "documents:read",
  "documents:write",
  "invoices:read",
  "invoices:write",
  "twin:read",
  "reports:read",
  "accounting:read",
  "agents:read",
  "integrations:read",
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

/** Scopes that must never be granted to an API key (v1 policy). */
export const FORBIDDEN_API_SCOPES: readonly string[] = [
  "payroll:read",
  "payroll:run",
  "hr:read",
  "hr:manage",
  "billing:read",
  "billing:manage",
  "autonomy:read",
  "autonomy:manage",
  "privacy:read",
  "privacy:manage",
  "members:manage",
  "organization:manage",
];

export function validateScopes(raw: unknown): { ok: true; scopes: ApiScope[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "Wybierz co najmniej jeden zakres (scope) klucza API." };
  }
  const scopes: ApiScope[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return { ok: false, error: "Zakresy muszą być listą tekstów." };
    if (FORBIDDEN_API_SCOPES.includes(item)) {
      return {
        ok: false,
        error: `Zakres ${item} jest wrażliwy i niedostępny dla kluczy API w wersji v1.`,
      };
    }
    if (!(API_SCOPES as readonly string[]).includes(item)) {
      return { ok: false, error: `Nieznany zakres klucza API: ${item}.` };
    }
    if (!scopes.includes(item as ApiScope)) scopes.push(item as ApiScope);
  }
  return { ok: true, scopes };
}

export function hasScope(scopes: readonly string[], required: ApiScope): boolean {
  return scopes.includes(required);
}

/**
 * Key format: `saldo_live_<prefix8>_<secret43>` where prefix is a public
 * lookup id and secret is 32 random bytes base64url. Only the SHA-256
 * hash of the full key is stored; the secret is shown exactly once.
 */
export interface GeneratedApiKey {
  readonly key: string;
  readonly prefix: string;
  readonly secretHash: string;
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function generateApiKey(entropy: (n: number) => Buffer = randomBytes): GeneratedApiKey {
  const prefix = entropy(6).toString("base64url").slice(0, 8);
  const secret = entropy(32).toString("base64url");
  const key = `saldo_live_${prefix}_${secret}`;
  return { key, prefix, secretHash: hashApiKey(key) };
}

const KEY_PATTERN = /^saldo_live_([A-Za-z0-9_-]{8})_([A-Za-z0-9_-]{40,})$/;

export function parseApiKey(raw: string | null | undefined): { prefix: string; key: string } | null {
  if (!raw) return null;
  const match = KEY_PATTERN.exec(raw.trim());
  if (!match) return null;
  return { prefix: match[1], key: raw.trim() };
}

/** Constant-time hash comparison for the stored secret hash. */
export function apiKeyHashMatches(key: string, storedHash: string): boolean {
  const actual = Buffer.from(hashApiKey(key), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function validateIpAllowlist(raw: unknown): { ok: true; ips: string[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, ips: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "Lista dozwolonych IP musi być listą adresów." };
  const ips: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !isIpAddress(item.trim())) {
      return { ok: false, error: `Nieprawidłowy adres IP na liście dozwolonych: ${String(item)}.` };
    }
    const ip = item.trim();
    if (!ips.includes(ip)) ips.push(ip);
  }
  if (ips.length > 32) return { ok: false, error: "Lista dozwolonych IP może mieć najwyżej 32 adresy." };
  return { ok: true, ips };
}

export function isIpAddress(value: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return value.split(".").every((part) => Number(part) <= 255);
  }
  // IPv6 (compressed or full), zone ids rejected.
  return /^[0-9a-fA-F:]+$/.test(value) && value.includes(":") && !value.includes(":::");
}

/**
 * True for every non-public address: loopback, private, link-local,
 * CGNAT, documentation/benchmark/reserved ranges and metadata.
 * SSRF guards must fail closed, so anything not clearly public
 * unicast is treated as private (audit SEC-04).
 */
export function isPrivateIp(ip: string): boolean {
  const value = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (value.includes(":")) {
    if (value === "::1" || value === "::") return true;
    // IPv4-mapped / compatible IPv6, dotted and hex spellings.
    const mapped = /::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(value);
    if (mapped) return isPrivateIp(mapped[1]);
    const mappedHex = /::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(value);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const first = value.startsWith("::") ? 0 : parseInt(value.split(":")[0], 16);
    if (Number.isNaN(first)) return true;
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x2001 && value.startsWith("2001:db8")) return true; // docs
    if (first === 0x0100) return true; // 100::/64 discard-only (approx.)
    return false;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!v4) return true; // not an IP literal: fail closed for SSRF use
  const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
  if ([a, b, c, Number(v4[4])].some((part) => part > 255)) return true;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 special
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

export type WebhookUrlVerdict = { ok: true; url: string } | { ok: false; error: string };

/**
 * SSRF guard for webhook endpoints: https only, no credentials, no
 * loopback/private/link-local/metadata hosts, no .local/.internal names.
 * DNS rebinding is additionally checked at delivery time by resolving
 * the host and re-validating every answer (server layer).
 */
export function validateWebhookUrl(raw: unknown): WebhookUrlVerdict {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "Podaj adres URL webhooka (https)." };
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "Adres URL webhooka jest nieprawidłowy." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "Webhook musi używać https." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "Adres URL webhooka nie może zawierać danych logowania." };
  }
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return { ok: false, error: "Adres webhooka wskazuje na host wewnętrzny (blokada SSRF)." };
  }
  if (isIpAddress(host) && isPrivateIp(host)) {
    return { ok: false, error: "Adres webhooka wskazuje na prywatny adres IP (blokada SSRF)." };
  }
  if (url.port && url.port !== "443") {
    return { ok: false, error: "Webhook może używać tylko portu 443." };
  }
  return { ok: true, url: url.toString() };
}

export const WEBHOOK_EVENTS = [
  "document.created",
  "invoice.accepted",
  "finding.created",
  "briefing.ready",
  "payment.package_ready",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export function validateWebhookEvents(raw: unknown): { ok: true; events: WebhookEvent[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "Wybierz co najmniej jedno zdarzenie webhooka." };
  }
  const events: WebhookEvent[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !(WEBHOOK_EVENTS as readonly string[]).includes(item)) {
      return { ok: false, error: `Nieznane zdarzenie webhooka: ${String(item)}.` };
    }
    if (!events.includes(item as WebhookEvent)) events.push(item as WebhookEvent);
  }
  return { ok: true, events };
}

export function generateWebhookSecret(entropy: (n: number) => Buffer = randomBytes): string {
  return `whsec_${entropy(32).toString("base64url")}`;
}

/** Stripe-style signature: HMAC-SHA256 over `${timestamp}.${body}`. */
export function signWebhook(secret: string, timestampSeconds: number, body: string): string {
  const mac = createHmac("sha256", secret).update(`${timestampSeconds}.${body}`).digest("hex");
  return `t=${timestampSeconds},v1=${mac}`;
}

export function verifyWebhookSignature(
  secret: string,
  header: string,
  body: string,
  nowSeconds: number,
  toleranceSeconds = 300,
): boolean {
  const parts = Object.fromEntries(
    header.split(",").map((part) => {
      const [k, ...rest] = part.trim().split("=");
      return [k, rest.join("=")];
    }),
  );
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;
  if (!parts.v1) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const actual = Buffer.from(parts.v1, "hex");
  const wanted = Buffer.from(expected, "hex");
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Retry schedule for webhook deliveries (seconds after previous try). */
export const WEBHOOK_RETRY_DELAYS_SECONDS: readonly number[] = [
  60, 300, 900, 3600, 21600, 86400,
];
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_SECONDS.length + 1;

export function webhookNextAttempt(attempts: number, now: Date): Date | null {
  const delay = WEBHOOK_RETRY_DELAYS_SECONDS[attempts - 1];
  if (delay === undefined) return null;
  return new Date(now.getTime() + delay * 1000);
}

/** Opaque cursor pagination: base64url(JSON {t: createdAt, id}). */
export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt, id }), "utf8").toString("base64url");
}

export function decodeCursor(raw: string | null): { createdAt: string; id: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      t?: unknown;
      id?: unknown;
    };
    if (typeof parsed.t !== "string" || typeof parsed.id !== "string") return null;
    if (Number.isNaN(Date.parse(parsed.t))) return null;
    return { createdAt: parsed.t, id: parsed.id };
  } catch {
    return null;
  }
}

export function parseLimit(raw: string | null, fallback = 50, max = 100): number {
  const value = Number(raw ?? fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

/** Strong ETag over the exact response body. */
export function etagFor(body: string): string {
  return `"${createHash("sha256").update(body).digest("hex")}"`;
}

export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(etag);
}

export function validateIdempotencyKey(raw: string | null): string | null {
  if (!raw) return null;
  const key = raw.trim();
  return key.length >= 8 && key.length <= 200 && /^[\x21-\x7e]+$/.test(key) ? key : null;
}

export function requestHash(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}
