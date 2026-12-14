import { createSign, createVerify } from "node:crypto";
import {
  isValidIban,
  normalizeIban,
  providerAmountMinor,
} from "../../domain/banking.ts";
import {
  BankingError,
  providerNotConfigured,
  type BankingProvider,
  type ProviderAccount,
  type ProviderConnection,
  type ProviderTransaction,
} from "./provider.ts";

/**
 * Salt Edge Open Banking Gateway, Account Information API v6.
 * Contract verified against the official documentation on 2026-12-12
 * (see docs/BANKING.md for sources and the fields that remain
 * unverified without a live account).
 *
 * Auth: App-id + Secret headers on every request. Live clients must
 * additionally sign requests (Expires-at + Signature, RSA SHA-256 over
 * "expires|method|url|body"); signing is enabled when
 * SALT_EDGE_PRIVATE_KEY is configured.
 */
export interface SaltEdgeConfig {
  readonly appId: string;
  readonly secret: string;
  readonly privateKeyPem: string | null;
  readonly baseUrl: string;
}

export function saltEdgeConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SaltEdgeConfig | null {
  const appId = env.SALT_EDGE_APP_ID;
  const secret = env.SALT_EDGE_SECRET;
  if (!appId || !secret) return null;
  return {
    appId,
    secret,
    privateKeyPem: env.SALT_EDGE_PRIVATE_KEY?.replace(/\\n/g, "\n") ?? null,
    baseUrl: env.SALT_EDGE_BASE_URL ?? "https://www.saltedge.com/api/v6",
  };
}

type FetchFn = typeof fetch;

interface SaltEdgeEnvelope<T> {
  data: T;
  meta?: { next_id?: string | null; next_page?: string | null };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function asId(value: unknown): string | null {
  if (typeof value === "string" && value) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export class SaltEdgeProvider implements BankingProvider {
  readonly id = "saltedge";
  readonly consentShape = "redirect-list" as const;
  private readonly config: SaltEdgeConfig;
  private readonly fetchFn: FetchFn;

  constructor(config: SaltEdgeConfig, fetchFn: FetchFn = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  private async request<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<SaltEdgeEnvelope<T>> {
    const url = `${this.config.baseUrl}${path}`;
    const payload = body ? JSON.stringify({ data: body }) : "";
    const headers: Record<string, string> = {
      "App-id": this.config.appId,
      Secret: this.config.secret,
      Accept: "application/json",
    };
    if (payload) headers["Content-Type"] = "application/json";
    if (this.config.privateKeyPem) {
      const expiresAt = Math.floor(Date.now() / 1000) + 60;
      const signature = createSign("RSA-SHA256")
        .update(`${expiresAt}|${method}|${url}|${payload}`)
        .sign(this.config.privateKeyPem, "base64");
      headers["Expires-at"] = String(expiresAt);
      headers.Signature = signature;
    }

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body: payload || undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new BankingError(
        502,
        "banking_provider_unreachable",
        "Nie udało się połączyć z dostawcą bankowym (Salt Edge). Spróbuj ponownie za chwilę.",
      );
    }
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = asRecord(asRecord(parsed).error);
      const errorClass = asString(error.class) ?? `HTTP ${response.status}`;
      throw new BankingError(
        response.status === 404 ? 404 : 502,
        "banking_provider_error",
        `Dostawca bankowy odrzucił żądanie (${errorClass}).`,
      );
    }
    return parsed as SaltEdgeEnvelope<T>;
  }

  async createCustomer(identifier: string): Promise<string> {
    const { data } = await this.request<Record<string, unknown>>(
      "POST",
      "/customers",
      { identifier },
    );
    const id = asId(data.customer_id) ?? asId(data.id);
    if (!id) {
      throw new BankingError(
        502,
        "banking_provider_error",
        "Dostawca bankowy nie zwrócił identyfikatora klienta.",
      );
    }
    return id;
  }

  async startConsent(input: {
    customerId: string;
    returnTo: string;
    state: string;
  }): Promise<{ connectUrl: string; expiresAt: string | null }> {
    const { data } = await this.request<Record<string, unknown>>(
      "POST",
      "/connections/connect",
      {
        customer_id: input.customerId,
        consent: {
          scopes: ["accounts", "transactions"],
          period_days: 180,
        },
        attempt: {
          fetch_scopes: ["accounts", "balance", "transactions"],
          return_to: input.returnTo,
          locale: "pl",
          custom_fields: { saldo_state: input.state },
        },
      },
    );
    const connectUrl = asString(data.connect_url);
    if (!connectUrl) {
      throw new BankingError(
        502,
        "banking_provider_error",
        "Dostawca bankowy nie zwrócił adresu zgody.",
      );
    }
    return { connectUrl, expiresAt: asString(data.expires_at) };
  }

  private mapConnection(raw: Record<string, unknown>): ProviderConnection {
    return {
      externalId: asId(raw.id) ?? "",
      providerCode: asString(raw.provider_code),
      providerName: asString(raw.provider_name),
      status: asString(raw.status) ?? "unknown",
      lastSuccessAt: asString(raw.last_success_at),
      secret: asString(raw.secret),
    };
  }

  async listConnections(customerId: string): Promise<ProviderConnection[]> {
    const { data } = await this.request<unknown[]>(
      "GET",
      `/connections?customer_id=${encodeURIComponent(customerId)}`,
    );
    return (Array.isArray(data) ? data : [])
      .map((item) => this.mapConnection(asRecord(item)))
      .filter((connection) => connection.externalId);
  }

  async getConnection(
    externalConnectionId: string,
  ): Promise<ProviderConnection> {
    const { data } = await this.request<Record<string, unknown>>(
      "GET",
      `/connections/${encodeURIComponent(externalConnectionId)}`,
    );
    return this.mapConnection(asRecord(data));
  }

  async consentExpiresAt(
    externalConnectionId: string,
  ): Promise<string | null> {
    try {
      const { data } = await this.request<unknown[]>(
        "GET",
        `/consents?connection_id=${encodeURIComponent(externalConnectionId)}`,
      );
      const consents = (Array.isArray(data) ? data : []).map(asRecord);
      const active = consents.find(
        (consent) => asString(consent.status) === "active",
      );
      return active ? asString(active.expires_at) : null;
    } catch {
      // Consent listing is best-effort; expiry unknown is not a failure.
      return null;
    }
  }

  async listAccounts(
    externalConnectionId: string,
  ): Promise<ProviderAccount[]> {
    const accounts: ProviderAccount[] = [];
    let fromId: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({
        connection_id: externalConnectionId,
        per_page: "100",
      });
      if (fromId) query.set("from_id", fromId);
      const { data, meta } = await this.request<unknown[]>(
        "GET",
        `/accounts?${query.toString()}`,
      );
      const items = Array.isArray(data) ? data : [];
      for (const item of items) {
        const raw = asRecord(item);
        const extra = asRecord(raw.extra);
        const ibanRaw = asString(extra.iban) ?? asString(raw.iban);
        const iban =
          ibanRaw && isValidIban(ibanRaw) ? normalizeIban(ibanRaw) : null;
        accounts.push({
          externalId: asId(raw.id) ?? "",
          iban,
          name: asString(raw.name) ?? asString(extra.account_name),
          nature: asString(raw.nature),
          currency: asString(raw.currency_code) ?? "PLN",
          balanceMinor:
            typeof raw.balance === "number"
              ? providerAmountMinor(raw.balance)
              : null,
          availableBalanceMinor:
            typeof extra.available_amount === "number"
              ? providerAmountMinor(extra.available_amount)
              : null,
        });
      }
      fromId = meta?.next_id ?? null;
      if (!fromId || items.length === 0) break;
    }
    return accounts.filter((account) => account.externalId);
  }

  async listTransactions(
    externalConnectionId: string,
    accountExternalId: string,
  ): Promise<ProviderTransaction[]> {
    const transactions: ProviderTransaction[] = [];
    let fromId: string | null = null;
    for (let page = 0; page < 40; page += 1) {
      const query = new URLSearchParams({
        connection_id: externalConnectionId,
        account_id: accountExternalId,
        per_page: "250",
        pending: "false",
      });
      if (fromId) query.set("from_id", fromId);
      const { data, meta } = await this.request<unknown[]>(
        "GET",
        `/transactions?${query.toString()}`,
      );
      const items = Array.isArray(data) ? data : [];
      for (const item of items) {
        const raw = asRecord(item);
        const extra = asRecord(raw.extra);
        const amountMinor =
          typeof raw.amount === "number"
            ? providerAmountMinor(raw.amount)
            : null;
        const madeOn = asString(raw.made_on);
        const externalId = asId(raw.id);
        if (amountMinor === null || amountMinor === 0 || !madeOn || !externalId) {
          continue;
        }
        // Counterparty fields vary by bank/provider; read defensively.
        const counterpartyName =
          asString(extra.payee) ??
          asString(extra.payer) ??
          asString(extra.counterparty_name) ??
          asString(extra.creditor_name) ??
          asString(extra.debtor_name);
        const counterpartyAccount =
          asString(extra.payee_account) ??
          asString(extra.payer_account) ??
          asString(extra.counterparty_account);
        transactions.push({
          externalId,
          accountExternalId,
          bookingDate: madeOn,
          valueDate: asString(extra.value_date),
          amountMinor,
          currency: asString(raw.currency_code) ?? "PLN",
          counterpartyName,
          counterpartyAccount: counterpartyAccount
            ? normalizeIban(counterpartyAccount)
            : null,
          title: asString(raw.description) ?? "",
        });
      }
      fromId = meta?.next_id ?? null;
      if (!fromId || items.length === 0) break;
    }
    return transactions;
  }

  /**
   * Revoke the active consent (PUT /consents/{id}/revoke per v6 docs).
   * Without an active consent there is nothing to revoke — that is a
   * success, not an error.
   */
  async revokeConsent(externalConnectionId: string): Promise<void> {
    const { data } = await this.request<unknown[]>(
      "GET",
      `/consents?connection_id=${encodeURIComponent(externalConnectionId)}`,
    );
    const consents = (Array.isArray(data) ? data : []).map(asRecord);
    const active = consents.find(
      (consent) => asString(consent.status) === "active",
    );
    const consentId = active ? asId(active.id) : null;
    if (!consentId) return;
    await this.request(
      "PUT",
      `/consents/${encodeURIComponent(consentId)}/revoke`,
      {},
    );
  }

  async refresh(
    externalConnectionId: string,
    returnTo: string,
  ): Promise<{ connectUrl: string | null }> {
    const { data } = await this.request<Record<string, unknown>>(
      "POST",
      `/connections/${encodeURIComponent(externalConnectionId)}/refresh`,
      {
        attempt: {
          fetch_scopes: ["accounts", "balance", "transactions"],
          return_to: returnTo,
          locale: "pl",
        },
      },
    );
    return { connectUrl: asString(data.connect_url) };
  }
}

let provider: BankingProvider | null | undefined;

/** Configured provider or null — null is an honest, surfaced state. */
export function getBankingProvider(): BankingProvider | null {
  if (provider === undefined) {
    const config = saltEdgeConfigFromEnv();
    provider = config ? new SaltEdgeProvider(config) : null;
  }
  return provider;
}

export function requireBankingProvider(): BankingProvider {
  const configured = getBankingProvider();
  if (!configured) throw providerNotConfigured();
  return configured;
}

/**
 * Verify a Salt Edge callback signature: base64 RSA-SHA256 over
 * "callback_url|post_body", signed with Salt Edge's private key
 * (official v6 callback documentation). The public key is configured
 * by the operator (SALT_EDGE_CALLBACK_PUBLIC_KEY, PEM) from the Salt
 * Edge dashboard/docs for the signature-key version in use; without it
 * callbacks are refused, never accepted unverified.
 */
export function verifySaltEdgeCallback(input: {
  callbackUrl: string;
  body: string;
  signature: string | null;
  publicKeyPem: string | null;
}): boolean {
  if (!input.signature || !input.publicKeyPem) return false;
  try {
    return createVerify("RSA-SHA256")
      .update(`${input.callbackUrl}|${input.body}`)
      .verify(input.publicKeyPem, input.signature, "base64");
  } catch {
    return false;
  }
}

export function saltEdgeCallbackPublicKey(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return env.SALT_EDGE_CALLBACK_PUBLIC_KEY?.replace(/\\n/g, "\n") ?? null;
}
