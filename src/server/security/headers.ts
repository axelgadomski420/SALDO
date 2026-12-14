/**
 * HTTP security headers applied by middleware to every response.
 *
 * CSP notes: Next.js injects inline bootstrap scripts/styles, so
 * 'unsafe-inline' is required for script-src/style-src until nonce-based
 * CSP is wired through the root layout. Everything else is locked down:
 * no framing, no plugins, no external origins. 'unsafe-eval' is added
 * only in development (React Refresh). HSTS is sent only when the request
 * actually arrived over HTTPS — directly, or via a proxy the operator
 * explicitly trusts (TRUST_PROXY=true) — so plain-HTTP staging does not
 * poison browsers with an HSTS policy it cannot honour.
 */
export interface SecurityHeaderOptions {
  readonly isHttps: boolean;
  readonly isDev: boolean;
}

export function securityHeaders(
  options: SecurityHeaderOptions,
): Record<string, string> {
  const scriptSrc = options.isDev
    ? "'self' 'unsafe-inline' 'unsafe-eval'"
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
