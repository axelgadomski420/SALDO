import type { ParsedTransaction } from "../../domain/banking.ts";

/**
 * Banking provider abstraction (read-only AIS). The account holder grants
 * consent at their own bank through the provider's hosted flow; SALDO
 * never sees or stores bank login credentials. Swapping providers must
 * not require changes outside src/server/banking/.
 *
 * Two consent shapes exist in the wild and both are modelled:
 * - "redirect-list" (Salt Edge): after the hosted flow the provider can
 *   list the customer's connections; SALDO activates the new active one.
 * - "session-import" (Kontomatik): the callback carries a redirection
 *   id that is exchanged for a bank session; data arrives via an import
 *   command, and repeated access uses an encrypted multiple-access
 *   token (the connection secret) for up to 180 days, max 4×/day.
 */
export interface ProviderAccount {
  readonly externalId: string;
  readonly iban: string | null;
  readonly name: string | null;
  readonly nature: string | null;
  readonly currency: string;
  readonly balanceMinor: number | null;
  readonly availableBalanceMinor: number | null;
}

export interface ProviderTransaction extends ParsedTransaction {
  readonly externalId: string;
  readonly accountExternalId: string;
}

export interface ProviderConnection {
  readonly externalId: string;
  readonly providerCode: string | null;
  readonly providerName: string | null;
  readonly status: string; // provider vocabulary, e.g. active/inactive
  readonly lastSuccessAt: string | null;
  readonly secret: string | null;
}

/** Result of a session-import consent exchange (Kontomatik shape). */
export interface ProviderConsentResult {
  readonly connection: ProviderConnection;
  readonly consentExpiresAt: string | null;
  /** True when expiry is the documented maximum, not a provider value. */
  readonly consentExpiryEstimated: boolean;
  readonly accounts: readonly ProviderAccount[];
  readonly transactions: readonly ProviderTransaction[];
}

export interface BankingProvider {
  readonly id: string;
  readonly consentShape: "redirect-list" | "session-import";
  /** Create (or identify) the provider-side customer for an organization. */
  createCustomer(identifier: string): Promise<string>;
  /** Start the hosted consent flow; returns the redirect URL. */
  startConsent(input: {
    customerId: string;
    returnTo: string;
    state: string;
  }): Promise<{ connectUrl: string; expiresAt: string | null }>;
  listConnections(customerId: string): Promise<ProviderConnection[]>;
  getConnection(
    externalConnectionId: string,
    secret?: string | null,
  ): Promise<ProviderConnection>;
  /** Consent expiry for a connection, when the provider exposes it. */
  consentExpiresAt(
    externalConnectionId: string,
    secret?: string | null,
  ): Promise<string | null>;
  listAccounts(
    externalConnectionId: string,
    secret?: string | null,
  ): Promise<ProviderAccount[]>;
  listTransactions(
    externalConnectionId: string,
    accountExternalId: string,
    secret?: string | null,
  ): Promise<ProviderTransaction[]>;
  /**
   * Ask the provider to fetch fresh data. Returns a connect URL when the
   * bank requires the account holder to re-authorise interactively.
   */
  refresh(
    externalConnectionId: string,
    returnTo: string,
    secret?: string | null,
  ): Promise<{ connectUrl: string | null }>;
  /**
   * Session-import providers only: exchange the callback parameters for
   * an active connection plus the first import of accounts/transactions.
   */
  completeConsentFlow?(input: {
    customerId: string;
    callbackParams: Record<string, string>;
  }): Promise<ProviderConsentResult>;
  /** Revoke consent at the provider, when supported. */
  revokeConsent?(
    externalConnectionId: string,
    secret?: string | null,
  ): Promise<void>;
}

export class BankingError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function providerNotConfigured(providerId?: string): BankingError {
  return new BankingError(
    503,
    "banking_provider_not_configured",
    `Dostawca bankowy${providerId ? ` (${providerId})` : ""} nie jest skonfigurowany na serwerze. Możesz wgrać wyciąg MT940 lub CSV — import działa bez dostawcy.`,
  );
}

export const BANKING_PROVIDER_IDS = ["saltedge", "kontomatik"] as const;
export type BankingProviderId = (typeof BANKING_PROVIDER_IDS)[number];

export function isBankingProviderId(raw: unknown): raw is BankingProviderId {
  return (
    typeof raw === "string" &&
    (BANKING_PROVIDER_IDS as readonly string[]).includes(raw)
  );
}
