/**
 * Rate limiting (P0 hardening).
 *
 * The store interface is async so a Redis-backed implementation can
 * replace the in-memory one without touching callers. The in-memory
 * store is correct for a single application instance only: counters are
 * per-process and reset on restart. Before scaling to multiple
 * instances, implement RateLimitStore on Redis (INCR + PEXPIRE in a Lua
 * script or MULTI) and inject it in middleware — see docs/SECURITY.md.
 */

export interface RateLimitVerdict {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  /** Seconds until the current window resets (for Retry-After). */
  readonly retryAfterSeconds: number;
}

export interface RateLimitStore {
  hit(
    key: string,
    limit: number,
    windowMs: number,
    now?: number,
  ): Promise<RateLimitVerdict>;
}

interface Window {
  count: number;
  resetAt: number;
}

const MAX_KEYS = 10_000;

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, Window>();

  async hit(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): Promise<RateLimitVerdict> {
    let window = this.windows.get(key);
    if (!window || window.resetAt <= now) {
      if (this.windows.size >= MAX_KEYS) this.evict(now);
      window = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, window);
    }
    window.count += 1;
    const allowed = window.count <= limit;
    return {
      allowed,
      limit,
      remaining: Math.max(0, limit - window.count),
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((window.resetAt - now) / 1000),
      ),
    };
  }

  private evict(now: number): void {
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
    // Still full of live windows: drop the oldest-inserted entries.
    while (this.windows.size >= MAX_KEYS) {
      const oldest = this.windows.keys().next().value;
      if (oldest === undefined) break;
      this.windows.delete(oldest);
    }
  }

  /** Test/maintenance helper. */
  clear(): void {
    this.windows.clear();
  }

  get size(): number {
    return this.windows.size;
  }
}

export type RateLimitKeyKind = "ip" | "account" | "organization" | "session";

export interface RateLimitRule {
  readonly name: string;
  readonly keyKind: RateLimitKeyKind;
  readonly limit: number;
  readonly windowMs: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Rules per route. Auth is limited per IP and per account (email from the
 * JSON body) to blunt credential stuffing without locking out a whole
 * office NAT on the IP bucket alone. Expensive endpoints (AI, document
 * extraction, external refreshes) are limited per organization/session.
 * Cron endpoints already require a secret; the IP limit caps probing.
 */
export function rateLimitRulesFor(
  pathname: string,
  method: string,
): RateLimitRule[] {
  if (
    method !== "POST" &&
    method !== "PUT" &&
    method !== "PATCH" &&
    pathname !== "/api/metrics" &&
    !pathname.startsWith("/api/settings/system")
  ) {
    return [];
  }
  switch (pathname) {
    case "/api/auth/login":
      return [
        { name: "auth-login-ip", keyKind: "ip", limit: 120, windowMs: 15 * MINUTE },
        { name: "auth-login-account", keyKind: "account", limit: 20, windowMs: 15 * MINUTE },
      ];
    case "/api/auth/register":
      return [
        { name: "auth-register-ip", keyKind: "ip", limit: 30, windowMs: HOUR },
        { name: "auth-register-account", keyKind: "account", limit: 5, windowMs: HOUR },
      ];
    case "/api/auth/email-verification/resend":
      return [
        { name: "auth-verify-resend-session", keyKind: "session", limit: 5, windowMs: HOUR },
        { name: "auth-verify-resend-ip", keyKind: "ip", limit: 20, windowMs: HOUR },
      ];
    case "/api/auth/email-verification/confirm":
    case "/api/auth/invitations/accept":
    case "/api/auth/invitations/preview":
      return [{ name: "auth-token-ip", keyKind: "ip", limit: 60, windowMs: HOUR }];
    case "/api/auth/mfa/enroll/start":
    case "/api/auth/mfa/enroll/confirm":
    case "/api/auth/mfa/disable":
    case "/api/auth/mfa/recovery-codes/regenerate":
    case "/api/auth/password/change":
      return [
        { name: "auth-sensitive-session", keyKind: "session", limit: 20, windowMs: 15 * MINUTE },
        { name: "auth-sensitive-ip", keyKind: "ip", limit: 60, windowMs: 15 * MINUTE },
      ];
    case "/api/ai/complete":
      return [
        { name: "ai-complete-org", keyKind: "organization", limit: 60, windowMs: MINUTE },
        { name: "ai-complete-ip", keyKind: "ip", limit: 120, windowMs: MINUTE },
      ];
    case "/api/ai/catalog/refresh":
    case "/api/scout/refresh-fx":
      return [
        { name: "external-refresh-session", keyKind: "session", limit: 10, windowMs: MINUTE },
        { name: "external-refresh-ip", keyKind: "ip", limit: 30, windowMs: MINUTE },
      ];
    default:
      break;
  }
  if (
    pathname.startsWith("/api/auth/password-reset") ||
    pathname.startsWith("/api/auth/forgot-password")
  ) {
    return [
      { name: "auth-reset-ip", keyKind: "ip", limit: 20, windowMs: HOUR },
      { name: "auth-reset-account", keyKind: "account", limit: 5, windowMs: HOUR },
    ];
  }
  if (pathname === "/api/billing/webhook") {
    // Signature verification is the real gate; the IP limit only caps
    // probing. Generous: Stripe retries and bursts legitimately.
    return [{ name: "stripe-webhook-ip", keyKind: "ip", limit: 600, windowMs: MINUTE }];
  }
  if (pathname.startsWith("/api/privacy/exports")) {
    return [
      { name: "privacy-export-session", keyKind: "session", limit: 10, windowMs: HOUR },
      { name: "privacy-export-ip", keyKind: "ip", limit: 30, windowMs: HOUR },
    ];
  }
  if (pathname.startsWith("/api/privacy/deletion")) {
    return [
      { name: "privacy-deletion-session", keyKind: "session", limit: 10, windowMs: HOUR },
      { name: "privacy-deletion-ip", keyKind: "ip", limit: 30, windowMs: HOUR },
    ];
  }
  if (pathname.startsWith("/api/privacy/")) {
    return [
      { name: "privacy-session", keyKind: "session", limit: 60, windowMs: HOUR },
      { name: "privacy-ip", keyKind: "ip", limit: 120, windowMs: HOUR },
    ];
  }
  if (pathname.startsWith("/api/billing/")) {
    return [
      { name: "billing-session", keyKind: "session", limit: 30, windowMs: MINUTE },
      { name: "billing-ip", keyKind: "ip", limit: 60, windowMs: MINUTE },
    ];
  }
  if (pathname.startsWith("/api/v1/")) {
    // Per-key limit lives in the API-key auth layer; this caps probing.
    return [{ name: "public-api-ip", keyKind: "ip", limit: 1200, windowMs: MINUTE }];
  }
  if (pathname.startsWith("/api/settings/api")) {
    return [
      { name: "api-settings-session", keyKind: "session", limit: 30, windowMs: MINUTE },
      { name: "api-settings-ip", keyKind: "ip", limit: 60, windowMs: MINUTE },
    ];
  }
  if (pathname.startsWith("/api/cron/")) {
    return [{ name: "cron-ip", keyKind: "ip", limit: 60, windowMs: MINUTE }];
  }
  if (pathname === "/api/metrics") {
    // Token is the real gate; cap probing. Prometheus scrapes are
    // infrequent (typically 15-60 s), so 30/min is generous.
    return [{ name: "metrics-ip", keyKind: "ip", limit: 30, windowMs: MINUTE }];
  }
  if (pathname.startsWith("/api/settings/system")) {
    return [
      { name: "system-admin-session", keyKind: "session", limit: 30, windowMs: MINUTE },
      { name: "system-admin-ip", keyKind: "ip", limit: 60, windowMs: MINUTE },
    ];
  }
  if (/^\/api\/documents\/[^/]+\/extract$/.test(pathname)) {
    return [
      { name: "extract-session", keyKind: "session", limit: 30, windowMs: MINUTE },
      { name: "extract-ip", keyKind: "ip", limit: 60, windowMs: MINUTE },
    ];
  }
  return [];
}

/** Body size caps enforced by middleware (and readJsonBody for JSON). */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;
export const MAX_MULTIPART_BODY_BYTES = 26 * 1024 * 1024;
export const MULTIPART_PATHS = new Set([
  "/api/documents",
  "/api/banking/import",
  "/api/import/invoices",
  "/api/tax/jpk/upo",
  "/api/v1/documents",
]);
