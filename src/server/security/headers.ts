/**
 * HTTP security headers applied by middleware to every response.
 *
 * CSP notes: script-src uses a per-request nonce + 'strict-dynamic'
 * (middleware generates the nonce; Next.js stamps its inline bootstrap
 * scripts). style-src keeps 'unsafe-inline' — inline styles are not a
 * script vector and Next/React emit them without nonces. Everything
 * else is locked down:
 * no framing, no plugins, no external origins. 'unsafe-eval' is added
 * only in development (React Refresh). HSTS is sent only when the request
 * actually arrived over HTTPS — directly, or via a proxy the operator
 * explicitly trusts (TRUST_PROXY=true) — so plain-HTTP staging does not
 * poison browsers with an HSTS policy it cannot honour.
 */
export interface SecurityHeaderOptions {
  readonly isHttps: boolean;
  readonly isDev: boolean;
  /**
   * Per-request CSP nonce (production gaps increment). When present,
   * script-src drops 'unsafe-inline' in favour of the nonce +
   * 'strict-dynamic' — Next.js reads the nonce from the CSP header
   * and stamps its inline bootstrap scripts with it. style-src keeps
   * 'unsafe-inline': Next/React still inject inline style attributes
   * and <style> tags without nonces, and styles are not a script
   * execution vector. Without a nonce the previous policy is kept.
   */
  readonly nonce?: string;
}

export function securityHeaders(
  options: SecurityHeaderOptions,
): Record<string, string> {
  const scriptSrc = options.isDev
    ? "'self' 'unsafe-inline' 'unsafe-eval'"
    : options.nonce
      ? `'self' 'nonce-${options.nonce}' 'strict-dynamic'`
      : "'self' 'unsafe-inline'";
  const csp = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(options.isHttps ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
  const headers: Record<string, string> = {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (options.isHttps) {
    headers["Strict-Transport-Security"] =
      "max-age=31536000; includeSubDomains";
  }
  return headers;
}

/**
 * Whether the request arrived over HTTPS. X-Forwarded-Proto is honoured
 * only when the operator declared a trusted proxy (TRUST_PROXY=true);
 * otherwise a client could spoof it.
 */
export function requestIsHttps(
  url: URL,
  forwardedProto: string | null,
  trustProxy: boolean,
): boolean {
  if (url.protocol === "https:") return true;
  return trustProxy && forwardedProto?.split(",")[0]?.trim() === "https";
}

/**
 * Client IP for rate limiting. Forwarded headers are honoured only behind
 * a trusted proxy; without one every client shares the "direct" bucket,
 * which is safe (never spoofable) but coarse — production behind a proxy
 * or load balancer must set TRUST_PROXY=true.
 */
export function clientIp(
  forwardedFor: string | null,
  realIp: string | null,
  trustProxy: boolean,
): string {
  if (!trustProxy) return "direct";
  const first = forwardedFor?.split(",")[0]?.trim();
  if (first) return first;
  if (realIp?.trim()) return realIp.trim();
  return "direct";
}

/**
 * CSRF defence in depth (audit): SameSite=Lax alone does not stop
 * same-site (subdomain) attacks. For cookie-authenticated API writes
 * the middleware additionally requires a same-origin Origin (when the
 * browser sends one) and rejects Sec-Fetch-Site: cross-site. Requests
 * without a session cookie (webhooks, cron, public API keys) are not
 * cookie-authenticated and are unaffected.
 */
export function csrfOriginAllowed(input: {
  readonly origin: string | null;
  readonly secFetchSite: string | null;
  readonly requestHost: string;
  readonly forwardedHost: string | null;
  readonly trustProxy: boolean;
}): boolean {
  if (input.secFetchSite?.trim().toLowerCase() === "cross-site") {
    return false;
  }
  if (!input.origin) return true;
  let originHost: string;
  try {
    originHost = new URL(input.origin).host;
  } catch {
    return false;
  }
  const hosts = new Set([input.requestHost]);
  if (input.trustProxy && input.forwardedHost) {
    hosts.add(input.forwardedHost.split(",")[0]?.trim() ?? "");
  }
  return hosts.has(originHost);
}
