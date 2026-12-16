import { NextResponse, type NextRequest } from "next/server";
import { logEvent, resolveRequestId } from "./server/logger.ts";
import {
  clientIp,
  csrfOriginAllowed,
  requestIsHttps,
  securityHeaders,
} from "./server/security/headers.ts";
import { recordHttpRequest } from "./server/monitoring/registry.ts";
import { D1Pool } from "./server/db/d1pool.ts";
import type { D1DatabaseLike } from "./server/db/d1binding.ts";
import {
  InMemoryRateLimitStore,
  PostgresRateLimitStore,
  MAX_JSON_BODY_BYTES,
  MAX_MULTIPART_BODY_BYTES,
  MIXED_CONTENT_PATHS,
  MULTIPART_PATHS,
  rateLimitRulesFor,
  type RateLimitQueryable,
  type RateLimitRule,
  type RateLimitStore,
} from "./server/security/rateLimit.ts";

/**
 * Edge hardening for every request:
 *   - request id (echoed in X-Request-Id, passed downstream, logged);
 *   - security headers (CSP, nosniff, frame denial, HSTS over HTTPS only);
 *   - body size caps and Content-Type validation for API writes;
 *   - rate limiting for auth, cron and expensive endpoints.
 *
 * Rate-limit counters live in the shared database (SEC-05, migration
 * 0039) — PostgreSQL on Node, D1 on Workers — shared across instances;
 * without a database or on a database error they degrade to the
 * per-process in-memory store instead of disappearing. Set TRUST_PROXY=true only when a trusted proxy/load
 * balancer sets X-Forwarded-For/-Proto; without it the client IP is
 * unknown and IP rules key on a user-agent hash so one shared
 * "direct" bucket cannot lock out every user (account/session rules
 * remain the primary gate).
 */
const memoryStore = new InMemoryRateLimitStore();
let dbStore: PostgresRateLimitStore | null = null;
let d1Store: PostgresRateLimitStore | null = null;

/**
 * The D1 binding rides on the Cloudflare context the OpenNext worker
 * entrypoint stores under `Symbol.for("__cloudflare-context__")` —
 * read it import-free, exactly like db.ts does, so this module stays
 * loadable in the middleware sandbox. Absent outside Workers.
 */
function d1BindingFromContext(): D1DatabaseLike | null {
  try {
    const ctx = (
      globalThis as unknown as Record<symbol, unknown>
    )[Symbol.for("__cloudflare-context__")] as
      | { env?: { DB?: D1DatabaseLike } }
      | undefined;
    return ctx?.env?.DB ?? null;
  } catch {
    return null;
  }
}

/**
 * Rate-limit store selection — deliberately WITHOUT a static import
 * of db.ts. db.ts pulls in the `pg` driver, and loading `pg` in the
 * OpenNext middleware sandbox breaks its Promise machinery
 * ("Method Promise.prototype.then called on incompatible receiver"),
 * which took down every route on Workers with HTTP 500. So:
 *   - Workers/D1 (production): counters run on the D1 binding through
 *     D1Pool — the same rate_limits table and atomic upsert, no `pg`;
 *   - Node/PostgreSQL: db.ts (and `pg` with it) is loaded lazily via
 *     dynamic import, only when a rule actually fires;
 *   - no database or a database error: per-process in-memory store.
 */
async function hitRateLimit(
  key: string,
  limit: number,
  windowMs: number,
) {
  const binding = d1BindingFromContext();
  if (binding) {
    d1Store ??= new PostgresRateLimitStore(
      new D1Pool(binding) as unknown as RateLimitQueryable,
    );
    try {
      return await d1Store.hit(key, limit, windowMs);
    } catch {
      // D1 unreachable: fall through to per-process limiting.
    }
    return memoryStore.hit(key, limit, windowMs);
  }
  if (process.env.SALDO_DB_BACKEND !== "d1") {
    try {
      const { getPool } = await import("./server/db.ts");
      const pool = getPool();
      if (pool) {
        dbStore ??= new PostgresRateLimitStore(pool);
        try {
          return await dbStore.hit(key, limit, windowMs);
        } catch {
          // Database unreachable: fall through to per-process limiting.
        }
      }
    } catch {
      // db.ts unavailable in this runtime: per-process limiting.
    }
  }
  return memoryStore.hit(key, limit, windowMs);
}
const SESSION_COOKIE = "saldo_session";

/** Edge-safe EN for the few middleware messages (no dictionary import). */
const MIDDLEWARE_EN: Record<string, string> = {
  "Plik jest za duży. Maksymalny rozmiar to 25 MB.":
    "The file is too large. The maximum size is 25 MB.",
  "Oczekiwano formularza multipart/form-data.":
    "Expected a multipart/form-data form.",
  "Treść żądania jest za duża (maks. 1 MB).":
    "The request body is too large (max. 1 MB).",
  "Oczekiwano treści application/json.":
    "Expected an application/json body.",
  "Zbyt wiele prób. Spróbuj ponownie za chwilę.":
    "Too many attempts. Try again in a moment.",
  "Żądanie odrzucone: nieprawidłowe pochodzenie (CSRF).":
    "Request rejected: invalid origin (CSRF).",
};

function middlewareLanguage(request: NextRequest): "pl" | "en" {
  const cookie = request.cookies.get("saldo_locale")?.value ?? "";
  if (cookie.startsWith("en")) return "en";
  if (cookie.startsWith("pl")) return "pl";
  const accept = request.headers.get("accept-language") ?? "";
  return /^en\b/i.test(accept.trim()) ? "en" : "pl";
}

function jsonFailure(
  status: number,
  error: string,
  requestId: string,
  headers: Record<string, string>,
  extraHeaders: Record<string, string> = {},
): NextResponse {
  const response = NextResponse.json(
    { error, requestId },
    { status, headers: { ...headers, ...extraHeaders } },
  );
  response.headers.set("X-Request-Id", requestId);
  return response;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Read a cloned JSON body with a hard cap; null when absent/unparseable. */
async function readJsonClone(
  request: NextRequest,
): Promise<Record<string, unknown> | null> {
  try {
    const reader = request.clone().body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_JSON_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    if (total === 0) return null;
    const text = new TextDecoder().decode(
      chunks.reduce((acc, chunk) => {
        const merged = new Uint8Array(acc.length + chunk.length);
        merged.set(acc);
        merged.set(chunk, acc.length);
        return merged;
      }, new Uint8Array()),
    );
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function keyForRule(
  rule: RateLimitRule,
  request: NextRequest,
  ip: string,
  body: Record<string, unknown> | null,
): Promise<string | null> {
  switch (rule.keyKind) {
    case "ip": {
      if (ip !== "direct") return `${rule.name}:${ip}`;
      // Unknown client IP (no trusted proxy): a single shared bucket
      // would let one attacker lock out everyone. Key on a
      // user-agent hash instead — spoofable, but only a secondary
      // cap next to the account/session rules.
      const ua = request.headers.get("user-agent") ?? "";
      return `${rule.name}:unknown:${(await sha256Hex(ua)).slice(0, 16)}`;
    }
    case "account": {
      const email =
        typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      return email ? `${rule.name}:${email}` : null;
    }
    case "organization": {
      const org =
        typeof body?.organizationId === "string" ? body.organizationId : "";
      return org ? `${rule.name}:${org}` : `${rule.name}:ip:${ip}`;
    }
    case "session": {
      const cookie = request.cookies.get(SESSION_COOKIE)?.value;
      if (!cookie) return `${rule.name}:ip:${ip}`;
      return `${rule.name}:${await sha256Hex(cookie)}`;
    }
  }
}

export async function middleware(request: NextRequest) {
  const started = Date.now();
  const requestId = resolveRequestId(request.headers.get("x-request-id"));
  const trustProxy = process.env.TRUST_PROXY === "true";
  const isHttps = requestIsHttps(
    request.nextUrl,
    request.headers.get("x-forwarded-proto"),
    trustProxy,
  );
  const isDev = process.env.NODE_ENV === "development";
  // CSP nonce per request (production gaps increment): generated in
  // middleware, carried in the CSP header; Next.js applies it to its
  // inline scripts. Dev keeps the relaxed policy for React Refresh.
  const nonce = isDev
    ? undefined
    : Buffer.from(crypto.randomUUID()).toString("base64");
  const headers = securityHeaders({
    isHttps,
    isDev,
    nonce,
  });
  const { pathname } = request.nextUrl;
  const method = request.method;
  const isApi = pathname.startsWith("/api/");
  const isWrite =
    method === "POST" ||
    method === "PUT" ||
    method === "PATCH" ||
    method === "DELETE";

  const fail = (
    status: number,
    error: string,
    extraHeaders: Record<string, string> = {},
  ) => {
    recordHttpRequest({
      method,
      status,
      durationMs: Date.now() - started,
    });
    logEvent(status >= 500 ? "error" : "warn", "http_request_rejected", {
      requestId,
      method,
      path: pathname,
      status,
      durationMs: Date.now() - started,
    });
    const localized =
      middlewareLanguage(request) === "en"
        ? (MIDDLEWARE_EN[error] ?? error)
        : error;
    return jsonFailure(status, localized, requestId, headers, extraHeaders);
  };

  // CSRF: cookie-authenticated API writes must be same-origin.
  if (
    isApi &&
    isWrite &&
    request.cookies.get(SESSION_COOKIE)?.value &&
    !csrfOriginAllowed({
      origin: request.headers.get("origin"),
      secFetchSite: request.headers.get("sec-fetch-site"),
      requestHost: request.nextUrl.host,
      forwardedHost: request.headers.get("x-forwarded-host"),
      trustProxy,
    })
  ) {
    return fail(403, "Żądanie odrzucone: nieprawidłowe pochodzenie (CSRF).");
  }

  if (isApi && isWrite) {
    const contentLengthHeader = request.headers.get("content-length");
    const contentLength = contentLengthHeader
      ? Number(contentLengthHeader)
      : null;
    const hasBody =
      (contentLength !== null && contentLength > 0) ||
      request.headers.get("transfer-encoding")?.includes("chunked");
    const contentType = request.headers.get("content-type") ?? "";
    const isMultipartPath = MULTIPART_PATHS.has(pathname) && method === "POST";
    const isMixedPath = MIXED_CONTENT_PATHS.has(pathname) && method === "POST";
    const isMultipart =
      isMultipartPath &&
      (contentType.startsWith("multipart/form-data") || !isMixedPath);

    if (isMultipart) {
      if (contentLength !== null && contentLength > MAX_MULTIPART_BODY_BYTES) {
        return fail(413, "Plik jest za duży. Maksymalny rozmiar to 25 MB.");
      }
      if (hasBody && !contentType.startsWith("multipart/form-data")) {
        return fail(415, "Oczekiwano formularza multipart/form-data.");
      }
    } else {
      if (contentLength !== null && contentLength > MAX_JSON_BODY_BYTES) {
        return fail(413, "Treść żądania jest za duża (maks. 1 MB).");
      }
      if (
        hasBody &&
        !contentType.toLowerCase().startsWith("application/json")
      ) {
        return fail(415, "Oczekiwano treści application/json.");
      }
    }
  }

  const rules = isApi ? rateLimitRulesFor(pathname, method) : [];
  if (rules.length > 0) {
    const ip = clientIp(
      request.headers.get("x-forwarded-for"),
      request.headers.get("x-real-ip"),
      trustProxy,
    );
    const needsBody = rules.some(
      (rule) => rule.keyKind === "account" || rule.keyKind === "organization",
    );
    const body = needsBody ? await readJsonClone(request) : null;
    for (const rule of rules) {
      const key = await keyForRule(rule, request, ip, body);
      if (!key) continue;
      const verdict = await hitRateLimit(key, rule.limit, rule.windowMs);
      if (!verdict.allowed) {
        logEvent("warn", "rate_limit_exceeded", {
          requestId,
          method,
          path: pathname,
          status: 429,
          rule: rule.name,
        });
        return fail(
          429,
          "Zbyt wiele prób. Spróbuj ponownie za chwilę.",
          { "Retry-After": String(verdict.retryAfterSeconds) },
        );
      }
    }
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [name, value] of Object.entries(headers)) {
    response.headers.set(name, value);
  }
  response.headers.set("X-Request-Id", requestId);
  recordHttpRequest({
    method,
    status: null,
    durationMs: Date.now() - started,
  });
  if (isApi) {
    // Access log at the edge. Downstream status/duration are reported by
    // the hosting platform and by onRequestError for failures; middleware
    // cannot observe the final route status in Next.js.
    logEvent("info", "http_request", {
      requestId,
      method,
      path: pathname,
    });
  }
  return response;
}

export const config = {
  // Node.js runtime so the in-process metrics registry is shared with
  // route handlers in a single-instance deployment (P0-7).
  runtime: "nodejs",
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
