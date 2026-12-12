/**
 * Minimal Stripe REST client (P0-8).
 *
 * Why not the official SDK: SALDO needs six Billing operations against a
 * stable, form-encoded v1 API. The SDK would add a large dependency for
 * that surface; the same reasoning already produced the narrow SigV4 S3
 * client. The trade-off is explicit: request encoding, idempotency keys
 * and error mapping are ours to maintain, and webhook signature
 * verification is implemented from the official specification and unit
 * tested (src/domain/billing.ts). Endpoints used, verified against
 * docs.stripe.com on 2026-12-12 (docs/BILLING.md):
 *   POST /v1/customers
 *   GET  /v1/prices/:id
 *   POST /v1/checkout/sessions        (mode=subscription)
 *   POST /v1/billing_portal/sessions
 *   POST /v1/subscriptions/:id        (cancel_at_period_end)
 *   DELETE /v1/subscriptions/:id      (immediate cancel, org deletion)
 */

export class BillingNotConfiguredError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = "BillingNotConfiguredError";
  }
}

export class StripeApiError extends Error {
  readonly status: number;
  readonly stripeCode: string | null;
  constructor(status: number, message: string, stripeCode: string | null) {
    super(message);
    this.name = "StripeApiError";
    this.status = status;
    this.stripeCode = stripeCode;
  }
}

export interface StripeConfig {
  readonly secretKey: string;
  readonly baseUrl: string;
}

export function stripeConfig(
  env: NodeJS.ProcessEnv = process.env,
): StripeConfig | null {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) return null;
  const baseUrl = (env.STRIPE_API_BASE_URL?.trim() || "https://api.stripe.com")
    .replace(/\/+$/, "");
  return { secretKey, baseUrl };
}

export function requireStripeConfig(
  env: NodeJS.ProcessEnv = process.env,
): StripeConfig {
  const config = stripeConfig(env);
  if (!config) {
    throw new BillingNotConfiguredError(
      "Płatności nie są skonfigurowane (brak STRIPE_SECRET_KEY). SALDO nie udaje płatności — podłącz konto Stripe, aby aktywować subskrypcję.",
    );
  }
  return config;
}

/** Flatten nested params into Stripe's form encoding: a[b][0][c]=value. */
export function encodeStripeParams(
  params: Record<string, unknown>,
): URLSearchParams {
  const out = new URLSearchParams();
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(`${prefix}[${index}]`, item));
      return;
    }
    if (typeof value === "object") {
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        walk(`${prefix}[${key}]`, nested);
      }
      return;
    }
    out.append(prefix, String(value));
  };
  for (const [key, value] of Object.entries(params)) walk(key, value);
  return out;
}

export interface StripeClient {
  post<T = Record<string, unknown>>(
    path: string,
    params: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<T>;
  get<T = Record<string, unknown>>(path: string): Promise<T>;
  delete<T = Record<string, unknown>>(path: string): Promise<T>;
}

export function createStripeClient(
  config: StripeConfig,
  fetchImpl: typeof fetch = fetch,
): StripeClient {
  async function request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: Record<string, unknown> | null,
    idempotencyKey: string | null,
  ): Promise<T> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${config.secretKey}`,
    };
    let body: string | undefined;
    if (method === "POST") {
      headers["content-type"] = "application/x-www-form-urlencoded";
      if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
      body = encodeStripeParams(params ?? {}).toString();
    }
    let response: Response;
    try {
      response = await fetchImpl(`${config.baseUrl}${path}`, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new StripeApiError(
        502,
        "Nie udało się połączyć ze Stripe. Spróbuj ponownie za chwilę.",
        null,
      );
    }
    const data = (await response.json().catch(() => null)) as
      | Record<string, unknown>
      | null;
    if (!response.ok) {
      const error = (data?.error ?? {}) as Record<string, unknown>;
      // Stripe error messages are operator-facing; never echo secrets.
      throw new StripeApiError(
        response.status >= 500 ? 502 : 400,
        typeof error.message === "string"
          ? `Stripe odrzucił żądanie: ${error.message}`
          : "Stripe odrzucił żądanie.",
        typeof error.code === "string" ? error.code : null,
      );
    }
    return (data ?? {}) as T;
  }
  return {
    post: (path, params, idempotencyKey) =>
      request("POST", path, params, idempotencyKey),
    get: (path) => request("GET", path, null, null),
    delete: (path) => request("DELETE", path, null, null),
  };
}
