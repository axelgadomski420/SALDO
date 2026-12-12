import type { ParsedTransaction } from "../../domain/banking.ts";

/**
 * Banking provider abstraction (read-only AIS). The account holder grants
 * consent at their own bank through the provider's hosted flow; SALDO
 * never sees or stores bank login credentials. Swapping providers must
 * not require changes outside src/server/banking/.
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

export interface BankingProvider {
  readonly id: string;
  /** Create (or identify) the provider-side customer for an organization. */
  createCustomer(identifier: string): Promise<string>;
  /** Start the hosted consent flow; returns the redirect URL. */
  startConsent(input: {
    customerId: string;
    returnTo: string;
    state: string;
  }): Promise<{ connectUrl: string; expiresAt: string | null }>;
  listConnections(customerId: string): Promise<ProviderConnection[]>;
  getConnection(externalConnectionId: string): Promise<ProviderConnection>;
  /** Consent expiry for a connection, when the provider exposes it. */
  consentExpiresAt(externalConnectionId: string): Promise<string | null>;
  listAccounts(externalConnectionId: string): Promise<ProviderAccount[]>;
  listTransactions(
    externalConnectionId: string,
    accountExternalId: string,
  ): Promise<ProviderTransaction[]>;
  /**
   * Ask the provider to fetch fresh data. Returns a connect URL when the
   * bank requires the account holder to re-authorise interactively.
   */
  refresh(
    externalConnectionId: string,
    returnTo: string,
  ): Promise<{ connectUrl: string | null }>;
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

export function providerNotConfigured(): BankingError {
  return new BankingError(
    503,
    "banking_provider_not_configured",
    "Dostawca bankowy nie jest skonfigurowany na serwerze. Możesz wgrać wyciąg MT940 lub CSV — import działa bez dostawcy.",
  );
}
