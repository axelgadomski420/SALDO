import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  MATCH_PROPOSAL_THRESHOLD,
  bankFeeTrend,
  categorizeWithRules,
  consentAlertLevel,
  crossSourceDedupeCanonical,
  detectTransactionAnomalies,
  extractFaInvoiceSummary,
  foldForMatch,
  isForeignCurrencyAccount,
  isValidIban,
  maskAccountNumber,
  maskIban,
  normalizeIban,
  parseStatement,
  scoreInvoiceMatch,
  transactionDedupeCanonical,
  TRANSACTION_CATEGORIES,
  type AnomalyTransaction,
  type CategoryRule,
  type MatchCandidate,
  type ParsedTransaction,
  type TransactionCategory,
} from "@/domain/banking";
import type { BankingAgentContext } from "@/domain/agents";
import { appendAudit } from "@/server/audit";
import { recordFxDifferenceForMatch } from "@/server/fxDifferences";
import {
  categoryCorrectionExperience,
  matchOutcomeExperience,
} from "@/domain/experiences";
import { recordExperience } from "@/server/agents/experiences";
import { storeDocumentBytes } from "@/server/documents/ingest";
import { getDocumentStorage } from "@/server/documents/storage";
import {
  decryptSecret,
  encryptSecret,
  secretBoxKey,
} from "@/server/secretBox";
import {
  BankingError,
  isBankingProviderId,
  providerNotConfigured,
  type BankingProvider,
  type BankingProviderId,
  type ProviderAccount,
} from "./provider.ts";
import {
  anyProviderConfigured,
  defaultProviderId,
  getProviderById,
  providerStatuses,
  requireProviderById,
} from "./providers.ts";
import {
  saltEdgeCallbackPublicKey,
  verifySaltEdgeCallback,
} from "./saltedge.ts";

const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

export function bankingProviderConfigured(): boolean {
  return anyProviderConfigured();
}

export { providerStatuses };

function bankingCredentialKey(): Buffer {
  return secretBoxKey(
    "BANKING_CREDENTIAL_KEY",
    process.env.BANKING_CREDENTIAL_KEY,
    "Szyfrowanie poświadczeń bankowych nie jest skonfigurowane (brak BANKING_CREDENTIAL_KEY). Połączenie nie zostało zapisane.",
  );
}

/* ----------------------------- Connections ----------------------------- */

export interface BankConnectionRow {
  id: string;
  organization_id: string;
  provider: string;
  provider_customer_id: string | null;
  external_connection_id: string | null;
  provider_name: string | null;
  status: string;
  consent_expires_at: string | null;
  consent_granted_at: string | null;
  consent_expires_estimated: boolean;
  sync_interval_hours: number;
  next_sync_at: string | null;
  sync_failures: number;
  last_sync_status: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
}

const CONNECTION_COLUMNS = `id, organization_id, provider,
  provider_customer_id, external_connection_id, provider_name, status,
  consent_expires_at, consent_granted_at, consent_expires_estimated,
  sync_interval_hours, next_sync_at, sync_failures, last_sync_status,
  last_sync_at, last_error, created_at`;

export function connectionView(row: BankConnectionRow) {
  const consent = consentAlertLevel(
    row.consent_expires_at
      ? new Date(row.consent_expires_at).toISOString()
      : null,
    new Date(),
  );
  return {
    id: row.id,
    provider: row.provider,
    providerName: row.provider_name,
    status: row.status,
    consentExpiresAt: row.consent_expires_at,
    consentGrantedAt: row.consent_granted_at,
    consentExpiresEstimated: row.consent_expires_estimated,
    consentAlertLevel: consent.level,
    consentDaysLeft: consent.daysLeft,
    syncIntervalHours: row.sync_interval_hours,
    nextSyncAt: row.next_sync_at,
    syncFailures: row.sync_failures,
    lastSyncStatus: row.last_sync_status,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

export async function listConnections(
  pool: Pool,
  organizationId: string,
): Promise<BankConnectionRow[]> {
  const { rows } = await pool.query(
    `select ${CONNECTION_COLUMNS} from bank_connections
      where organization_id = $1 order by created_at desc`,
    [organizationId],
  );
  return rows as BankConnectionRow[];
}

/**
 * Start the provider consent flow. The returned URL is the provider's
 * hosted page where the account holder authenticates at their own bank;
 * SALDO only keeps a hashed one-time state binding the redirect back to
 * this organization. Status stays 'pending' until the provider confirms
 * an active connection in completeConsent().
 */
export async function startConsent(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    returnToBase: string;
    providerId?: BankingProviderId | null;
  },
): Promise<{ connectUrl: string; connectionId: string; provider: string }> {
  const providerId = input.providerId ?? defaultProviderId();
  if (!providerId) throw providerNotConfigured();
  const provider = requireProviderById(providerId);
  const existing = await listConnections(pool, input.organizationId);
  const reusable = existing.find(
    (row) => row.provider === provider.id && row.provider_customer_id,
  );
  const customerId =
    reusable?.provider_customer_id ??
    (await provider.createCustomer(`saldo-org-${input.organizationId}`));

  const state = randomBytes(24).toString("hex");
  const returnTo =
    `${input.returnToBase}/banking?organizationId=${input.organizationId}` +
    `&state=${state}`;
  const { connectUrl } = await provider.startConsent({
    customerId,
    returnTo,
    state,
  });

  const pending = existing.find(
    (row) => row.provider === provider.id && row.status === "pending",
  );
  let connectionId: string;
  if (pending) {
    await pool.query(
      `update bank_connections
          set provider_customer_id = $2, consent_state_hash = $3,
              last_error = null, updated_at = now()
        where id = $1`,
      [pending.id, customerId, sha256(state)],
    );
    connectionId = pending.id;
  } else {
    const { rows } = await pool.query(
      `insert into bank_connections
         (organization_id, provider, provider_customer_id, status,
          consent_state_hash, created_by)
       values ($1, $2, $3, 'pending', $4, $5)
       returning id`,
      [
        input.organizationId,
        provider.id,
        customerId,
        sha256(state),
        input.actorUserId,
      ],
    );
    connectionId = (rows[0] as { id: string }).id;
  }
  return { connectUrl, connectionId, provider: provider.id };
}

/**
 * Complete the consent flow after the provider redirect. The connection
 * becomes 'active' only when the provider itself confirms it:
 * - redirect-list providers (Salt Edge): a new active connection for
 *   this customer that SALDO does not know yet;
 * - session-import providers (Kontomatik): the redirection id is
 *   exchanged for a bank session and the first import succeeds.
 */
export async function completeConsent(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    state: string;
    callbackParams?: Record<string, string>;
  },
): Promise<{ connection: BankConnectionRow; sync: SyncReport | null }> {
  const { rows } = await pool.query(
    `select ${CONNECTION_COLUMNS}, encrypted_provider_secret
       from bank_connections
      where organization_id = $1 and status = 'pending'
        and consent_state_hash = $2`,
    [input.organizationId, sha256(input.state)],
  );
  const pending = rows[0] as BankConnectionRow | undefined;
  if (!pending || !pending.provider_customer_id) {
    throw new BankingError(
      400,
      "banking_consent_state_invalid",
      "Link zgody jest nieprawidłowy lub wygasł. Rozpocznij podłączanie banku ponownie.",
    );
  }
  if (!isBankingProviderId(pending.provider)) {
    throw new BankingError(
      400,
      "banking_provider_unknown",
      `Nieznany dostawca bankowy „${pending.provider}”.`,
    );
  }
  const provider = requireProviderById(pending.provider);

  if (provider.consentShape === "session-import" && provider.completeConsentFlow) {
    const result = await provider.completeConsentFlow({
      customerId: pending.provider_customer_id,
      callbackParams: input.callbackParams ?? {},
    });
    const encryptedSecret = result.connection.secret
      ? encryptSecret(result.connection.secret, bankingCredentialKey())
      : null;
    const client = await pool.connect();
    let connection: BankConnectionRow;
    try {
      await client.query("begin");
      const { rows: updatedRows } = await client.query(
        `update bank_connections
            set external_connection_id = $2, provider_name = $3,
                status = 'active', consent_expires_at = $4,
                consent_granted_at = now(),
                consent_expires_estimated = $5,
                encrypted_provider_secret = $6, consent_state_hash = null,
                last_error = null, sync_failures = 0,
                next_sync_at = now() + (sync_interval_hours || ' hours')::interval,
                updated_at = now()
          where id = $1
          returning ${CONNECTION_COLUMNS}`,
        [
          pending.id,
          result.connection.externalId,
          result.connection.providerName,
          result.consentExpiresAt,
          result.consentExpiryEstimated,
          encryptedSecret,
        ],
      );
      connection = updatedRows[0] as BankConnectionRow;
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: input.actorUserId,
        action: "banking.connection.activated",
        subject: pending.id,
        occurredAt: new Date().toISOString(),
        details: {
          provider: provider.id,
          providerName: result.connection.providerName ?? "",
          externalConnectionId: result.connection.externalId,
        },
      });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    // The first import already arrived with the consent exchange;
    // persist it through the same idempotent path as a sync.
    const sync = await persistProviderImport(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      connection,
      providerId: provider.id,
      accounts: result.accounts,
      transactions: result.transactions,
      trigger: "consent",
    });
    return { connection, sync };
  }

  const known = new Set(
    (await listConnections(pool, input.organizationId))
      .map((row) => row.external_connection_id)
      .filter(Boolean),
  );
  const providerConnections = await provider.listConnections(
    pending.provider_customer_id,
  );
  const fresh = providerConnections
    .filter((connection) => !known.has(connection.externalId))
    .sort((a, b) =>
      (b.lastSuccessAt ?? "").localeCompare(a.lastSuccessAt ?? ""),
    );
  const active = fresh.find((connection) => connection.status === "active");
  if (!active) {
    await pool.query(
      `update bank_connections
          set last_error = $2, updated_at = now() where id = $1`,
      [
        pending.id,
        "Dostawca nie potwierdził aktywnego połączenia. Zgoda mogła nie zostać ukończona w banku.",
      ],
    );
    const updated = (await listConnections(pool, input.organizationId)).find(
      (row) => row.id === pending.id,
    ) as BankConnectionRow;
    return { connection: updated, sync: null };
  }

  const details = await provider.getConnection(active.externalId);
  const consentExpiresAt = await provider.consentExpiresAt(active.externalId);
  const encryptedSecret = details.secret
    ? encryptSecret(details.secret, bankingCredentialKey())
    : null;

  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows: updatedRows } = await client.query(
      `update bank_connections
          set external_connection_id = $2, provider_name = $3,
              status = 'active', consent_expires_at = $4,
              consent_granted_at = now(), consent_expires_estimated = false,
              encrypted_provider_secret = $5, consent_state_hash = null,
              last_error = null, sync_failures = 0,
              next_sync_at = now() + (sync_interval_hours || ' hours')::interval,
              updated_at = now()
        where id = $1
        returning ${CONNECTION_COLUMNS}`,
      [
        pending.id,
        active.externalId,
        details.providerName ?? active.providerName,
        consentExpiresAt,
        encryptedSecret,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "banking.connection.activated",
      subject: pending.id,
      occurredAt: new Date().toISOString(),
      details: {
        provider: provider.id,
        providerName: details.providerName ?? "",
        externalConnectionId: active.externalId,
      },
    });
    await client.query("commit");
    const connection = updatedRows[0] as BankConnectionRow;
    const sync = await syncConnection(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      connection,
      provider,
      trigger: "consent",
    });
    return { connection, sync };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- Accounts ------------------------------ */

interface AccountRow {
  id: string;
  organization_id: string;
  connection_id: string | null;
  external_account_id: string | null;
  iban_masked: string | null;
  iban_hash: string | null;
  name: string | null;
  nature: string | null;
  currency: string;
  balance_minor: string | number | null;
  available_balance_minor: string | number | null;
  balance_updated_at: string | null;
  balance_source: string | null;
  is_foreign_currency: boolean;
  last_transaction_at: string | null;
}

const ACCOUNT_COLUMNS = `id, organization_id, connection_id,
  external_account_id, iban_masked, iban_hash, name, nature, currency,
  balance_minor, available_balance_minor, balance_updated_at,
  balance_source, is_foreign_currency, last_transaction_at`;

export function accountView(row: AccountRow) {
  return {
    id: row.id,
    connectionId: row.connection_id,
    ibanMasked: row.iban_masked,
    name: row.name,
    nature: row.nature,
    currency: row.currency,
    balanceMinor:
      row.balance_minor === null ? null : Number(row.balance_minor),
    availableBalanceMinor:
      row.available_balance_minor === null
        ? null
        : Number(row.available_balance_minor),
    balanceUpdatedAt: row.balance_updated_at,
    balanceSource: row.balance_source,
    isForeignCurrency: row.is_foreign_currency,
    lastTransactionAt: row.last_transaction_at
      ? String(row.last_transaction_at).slice(0, 10)
      : null,
  };
}

export async function listAccounts(
  pool: Pool,
  organizationId: string,
): Promise<AccountRow[]> {
  const { rows } = await pool.query(
    `select ${ACCOUNT_COLUMNS} from bank_accounts
      where organization_id = $1 order by created_at`,
    [organizationId],
  );
  return rows as AccountRow[];
}

async function upsertProviderAccount(
  client: PoolClient,
  input: {
    organizationId: string;
    connectionId: string;
    providerId: string;
    account: ProviderAccount;
  },
): Promise<AccountRow> {
  const ibanHash = input.account.iban ? sha256(input.account.iban) : null;
  const ibanMasked = input.account.iban ? maskIban(input.account.iban) : null;
  // An account first seen via statement import (same IBAN hash) is the
  // same account: attach the provider identity instead of duplicating.
  if (ibanHash) {
    const { rows } = await client.query(
      `update bank_accounts
          set connection_id = $2, external_account_id = $3,
              name = coalesce($4, name), nature = coalesce($5, nature),
              currency = $6, balance_minor = $7,
              available_balance_minor = $8, balance_updated_at = now(),
              balance_source = $10, is_foreign_currency = $11,
              updated_at = now()
        where organization_id = $1 and iban_hash = $9
        returning ${ACCOUNT_COLUMNS}`,
      [
        input.organizationId,
        input.connectionId,
        input.account.externalId,
        input.account.name,
        input.account.nature,
        input.account.currency,
        input.account.balanceMinor,
        input.account.availableBalanceMinor,
        ibanHash,
        input.providerId,
        isForeignCurrencyAccount(input.account.currency),
      ],
    );
    if (rows.length > 0) return rows[0] as AccountRow;
  }
  const { rows } = await client.query(
    `insert into bank_accounts
       (organization_id, connection_id, external_account_id, iban_masked,
        iban_hash, name, nature, currency, balance_minor,
        available_balance_minor, balance_updated_at, balance_source,
        is_foreign_currency)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11, $12)
     on conflict (connection_id, external_account_id) do update
       set iban_masked = coalesce(excluded.iban_masked, bank_accounts.iban_masked),
           iban_hash = coalesce(excluded.iban_hash, bank_accounts.iban_hash),
           name = coalesce(excluded.name, bank_accounts.name),
           nature = coalesce(excluded.nature, bank_accounts.nature),
           currency = excluded.currency,
           balance_minor = excluded.balance_minor,
           available_balance_minor = excluded.available_balance_minor,
           balance_updated_at = now(), balance_source = excluded.balance_source,
           is_foreign_currency = excluded.is_foreign_currency,
           updated_at = now()
     returning ${ACCOUNT_COLUMNS}`,
    [
      input.organizationId,
      input.connectionId,
      input.account.externalId,
      ibanMasked,
      ibanHash,
      input.account.name,
      input.account.nature,
      input.account.currency,
      input.account.balanceMinor,
      input.account.availableBalanceMinor,
      input.providerId,
      isForeignCurrencyAccount(input.account.currency),
    ],
  );
  return rows[0] as AccountRow;
}

/* ----------------------------- Transactions ---------------------------- */

export interface SyncReport {
  accounts: number;
  transactionsFetched: number;
  transactionsNew: number;
  transactionsDuplicate: number;
  matchesProposed: number;
}

export interface CategoryRuleRow {
  id: string;
  organization_id: string;
  match_kind: CategoryRule["matchKind"];
  match_value: string;
  display_value: string;
  category: TransactionCategory;
  status: CategoryRule["status"];
  origin: string;
  evidence_count: number;
  hit_count: number;
  shadow_hit_count: number;
  shadow_agree_count: number;
  created_at: string;
}

const RULE_COLUMNS = `id, organization_id, match_kind, match_value,
  display_value, category, status, origin, evidence_count, hit_count,
  shadow_hit_count, shadow_agree_count, created_at`;

export function categoryRuleView(row: CategoryRuleRow) {
  return {
    id: row.id,
    matchKind: row.match_kind,
    matchValue: row.match_value,
    displayValue: row.display_value,
    category: row.category,
    status: row.status,
    origin: row.origin,
    evidenceCount: row.evidence_count,
    hitCount: row.hit_count,
    shadowHitCount: row.shadow_hit_count,
    shadowAgreeCount: row.shadow_agree_count,
    createdAt: row.created_at,
  };
}

export async function listCategoryRules(
  pool: Pool,
  organizationId: string,
): Promise<CategoryRuleRow[]> {
  const { rows } = await pool.query(
    `select ${RULE_COLUMNS} from bank_category_rules
      where organization_id = $1
      order by case match_kind when 'counterparty_account' then 0
               when 'counterparty_name' then 1 else 2 end, created_at`,
    [organizationId],
  );
  return rows as CategoryRuleRow[];
}

function toDomainRules(rows: readonly CategoryRuleRow[]): CategoryRule[] {
  return rows.map((row) => ({
    id: row.id,
    matchKind: row.match_kind,
    matchValue: row.match_value,
    category: row.category,
    status: row.status,
  }));
}

async function insertTransactions(
  client: PoolClient,
  input: {
    organizationId: string;
    account: AccountRow;
    accountKey: string;
    ownIbans: readonly string[];
    source: string;
    sourceDocumentId: string | null;
    rules: readonly CategoryRule[];
    transactions: readonly (ParsedTransaction & {
      externalId?: string | null;
    })[];
  },
): Promise<{ insertedIds: string[]; duplicates: number }> {
  const insertedIds: string[] = [];
  let duplicates = 0;
  const ruleHits = new Map<string, number>();
  const shadowHits = new Map<string, { hits: number; agrees: number }>();
  let lastTransactionAt: string | null = null;
  for (const tx of input.transactions) {
    const dedupeHash = sha256(
      transactionDedupeCanonical(input.accountKey, tx),
    );
    const crossSourceHash = sha256(
      crossSourceDedupeCanonical(input.accountKey, tx),
    );
    // Cross-source dedupe: the same real transaction may already exist
    // from another provider or a statement import under a different
    // external id. Legacy rows have no cross_source_hash, so compare
    // the folded title/counterparty of same-day/same-amount rows too.
    const { rows: candidates } = await client.query(
      `select title, counterparty_name, cross_source_hash
         from bank_transactions
        where account_id = $1 and booking_date = $2
          and amount_minor = $3 and currency = $4`,
      [input.account.id, tx.bookingDate, tx.amountMinor, tx.currency],
    );
    const isDuplicate = (
      candidates as {
        title: string;
        counterparty_name: string | null;
        cross_source_hash: string | null;
      }[]
    ).some(
      (row) =>
        row.cross_source_hash === crossSourceHash ||
        (foldForMatch(row.title) === foldForMatch(tx.title) &&
          foldForMatch(row.counterparty_name ?? "") ===
            foldForMatch(tx.counterpartyName ?? "")),
    );
    if (isDuplicate) {
      duplicates += 1;
      continue;
    }
    const decision = categorizeWithRules(tx, input.ownIbans, input.rules);
    const { rows, rowCount } = await client.query(
      `insert into bank_transactions
         (organization_id, account_id, external_id, dedupe_hash,
          cross_source_hash, booking_date, value_date, amount_minor,
          currency, counterparty_name, counterparty_account_masked, title,
          category, category_source, category_rule_id, source,
          source_document_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
               $14, $15, $16, $17)
       on conflict do nothing
       returning id`,
      [
        input.organizationId,
        input.account.id,
        tx.externalId ?? null,
        dedupeHash,
        crossSourceHash,
        tx.bookingDate,
        tx.valueDate,
        tx.amountMinor,
        tx.currency,
        tx.counterpartyName,
        tx.counterpartyAccount
          ? maskAccountNumber(tx.counterpartyAccount)
          : null,
        tx.title,
        decision.category,
        decision.source,
        decision.ruleId,
        input.source,
        input.sourceDocumentId,
      ],
    );
    if (rowCount && rows.length > 0) {
      insertedIds.push((rows[0] as { id: string }).id);
      if (!lastTransactionAt || tx.bookingDate > lastTransactionAt) {
        lastTransactionAt = tx.bookingDate;
      }
      if (decision.ruleId) {
        ruleHits.set(decision.ruleId, (ruleHits.get(decision.ruleId) ?? 0) + 1);
      }
      for (const shadowId of decision.shadowRuleIds) {
        const shadowRule = input.rules.find((rule) => rule.id === shadowId);
        const entry = shadowHits.get(shadowId) ?? { hits: 0, agrees: 0 };
        entry.hits += 1;
        if (shadowRule && shadowRule.category === decision.category) {
          entry.agrees += 1;
        }
        shadowHits.set(shadowId, entry);
      }
    } else {
      duplicates += 1;
    }
  }
  for (const [ruleId, hits] of ruleHits) {
    await client.query(
      `update bank_category_rules
          set hit_count = hit_count + $2, updated_at = now() where id = $1`,
      [ruleId, hits],
    );
  }
  for (const [ruleId, entry] of shadowHits) {
    await client.query(
      `update bank_category_rules
          set shadow_hit_count = shadow_hit_count + $2,
              shadow_agree_count = shadow_agree_count + $3,
              updated_at = now()
        where id = $1`,
      [ruleId, entry.hits, entry.agrees],
    );
  }
  if (lastTransactionAt) {
    await client.query(
      `update bank_accounts
          set last_transaction_at = greatest(
                coalesce(last_transaction_at, $2::date), $2::date),
              updated_at = now()
        where id = $1`,
      [input.account.id, lastTransactionAt],
    );
  }
  return { insertedIds, duplicates };
}

export type SyncTrigger = "manual" | "operator" | "webhook" | "consent";

async function recordSyncRun(
  pool: Pool,
  input: {
    organizationId: string;
    connectionId: string;
    trigger: SyncTrigger;
    status: "ok" | "error";
    report?: SyncReport;
    error?: string;
  },
): Promise<void> {
  await pool
    .query(
      `insert into bank_sync_runs
         (organization_id, connection_id, trigger, status, report, error,
          finished_at)
       values ($1, $2, $3, $4, $5, $6, now())`,
      [
        input.organizationId,
        input.connectionId,
        input.trigger,
        input.status,
        JSON.stringify(input.report ?? {}),
        input.error ?? null,
      ],
    )
    .catch(() => undefined);
}

async function connectionSecret(
  pool: Pool,
  connectionId: string,
): Promise<string | null> {
  const { rows } = await pool.query(
    `select encrypted_provider_secret from bank_connections where id = $1`,
    [connectionId],
  );
  const encrypted = (
    rows[0] as { encrypted_provider_secret: string | null } | undefined
  )?.encrypted_provider_secret;
  if (!encrypted) return null;
  return decryptSecret(
    encrypted,
    bankingCredentialKey(),
    "Nie udało się odszyfrować poświadczeń dostawcy bankowego. Połącz bank ponownie.",
  );
}

/**
 * Persist an already-fetched provider import (accounts + transactions)
 * through the idempotent path: account upsert by IBAN hash, cross-source
 * transaction dedupe, learned categorisation rules, match proposals.
 */
export async function persistProviderImport(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    connection: BankConnectionRow;
    providerId: string;
    accounts: readonly ProviderAccount[];
    transactions: readonly (ParsedTransaction & {
      externalId: string;
      accountExternalId: string;
    })[];
    trigger: SyncTrigger;
  },
): Promise<SyncReport> {
  const rules = toDomainRules(
    await listCategoryRules(pool, input.organizationId),
  );
  const ownIbans = input.accounts
    .map((account) => account.iban)
    .filter((iban): iban is string => Boolean(iban));
  const report: SyncReport = {
    accounts: 0,
    transactionsFetched: input.transactions.length,
    transactionsNew: 0,
    transactionsDuplicate: 0,
    matchesProposed: 0,
  };
  const newTransactionIds: string[] = [];
  for (const providerAccount of input.accounts) {
    const accountTransactions = input.transactions.filter(
      (tx) => tx.accountExternalId === providerAccount.externalId,
    );
    const client = await pool.connect();
    try {
      await client.query("begin");
      const account = await upsertProviderAccount(client, {
        organizationId: input.organizationId,
        connectionId: input.connection.id,
        providerId: input.providerId,
        account: providerAccount,
      });
      report.accounts += 1;
      const accountKey =
        account.iban_hash ?? providerAccount.externalId ?? account.id;
      const { insertedIds, duplicates } = await insertTransactions(client, {
        organizationId: input.organizationId,
        account,
        accountKey,
        ownIbans,
        source: input.providerId,
        sourceDocumentId: null,
        rules,
        transactions: accountTransactions,
      });
      report.transactionsNew += insertedIds.length;
      report.transactionsDuplicate += duplicates;
      newTransactionIds.push(...insertedIds);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  report.matchesProposed = await proposeMatches(pool, {
    organizationId: input.organizationId,
    transactionIds: newTransactionIds,
  });
  await recordSyncRun(pool, {
    organizationId: input.organizationId,
    connectionId: input.connection.id,
    trigger: input.trigger,
    status: "ok",
    report,
  });
  return report;
}

export async function syncConnection(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    connection: BankConnectionRow;
    provider?: BankingProvider;
    trigger?: SyncTrigger;
  },
): Promise<SyncReport> {
  const connection = input.connection;
  const trigger = input.trigger ?? "manual";
  if (!isBankingProviderId(connection.provider)) {
    throw new BankingError(
      400,
      "banking_provider_unknown",
      `Nieznany dostawca bankowy „${connection.provider}”.`,
    );
  }
  const provider =
    input.provider ?? requireProviderById(connection.provider);
  if (!connection.external_connection_id) {
    throw new BankingError(
      409,
      "banking_connection_not_active",
      "Połączenie bankowe nie jest aktywne. Ukończ zgodę w banku.",
    );
  }
  try {
    const secret = await connectionSecret(pool, connection.id);
    const details = await provider.getConnection(
      connection.external_connection_id,
      secret,
    );
    if (details.status !== "active") {
      await pool.query(
        `update bank_connections
            set status = 'expired', last_error = $2,
                last_sync_status = 'error', updated_at = now()
          where id = $1`,
        [
          connection.id,
          `Dostawca zgłasza status połączenia „${details.status}”. Zgoda mogła wygasnąć — połącz bank ponownie.`,
        ],
      );
      throw new BankingError(
        409,
        "banking_connection_expired",
        "Zgoda bankowa wygasła lub połączenie jest nieaktywne. Połącz bank ponownie.",
      );
    }

    const providerAccounts = await provider.listAccounts(
      connection.external_connection_id,
      secret,
    );
    const allTransactions = [];
    for (const providerAccount of providerAccounts) {
      const providerTransactions = await provider.listTransactions(
        connection.external_connection_id,
        providerAccount.externalId,
        secret,
      );
      allTransactions.push(...providerTransactions);
    }
    const report = await persistProviderImport(pool, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      connection,
      providerId: provider.id,
      accounts: providerAccounts,
      transactions: allTransactions,
      trigger,
    });

    const consentExpiresAt = await provider
      .consentExpiresAt(connection.external_connection_id, secret)
      .catch(() => null);
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `update bank_connections
            set last_sync_at = now(), last_error = null,
                last_sync_status = 'ok', sync_failures = 0,
                consent_expires_at = coalesce($2, consent_expires_at),
                next_sync_at = now() + (sync_interval_hours || ' hours')::interval,
                updated_at = now()
          where id = $1`,
        [connection.id, consentExpiresAt],
      );
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: input.actorUserId,
        action: "banking.sync.completed",
        subject: connection.id,
        occurredAt: new Date().toISOString(),
        details: {
          provider: provider.id,
          trigger,
          accounts: String(report.accounts),
          transactionsNew: String(report.transactionsNew),
          transactionsDuplicate: String(report.transactionsDuplicate),
        },
      });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    return report;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Nieznany błąd synchronizacji.";
    const consentDead =
      error instanceof BankingError &&
      error.code === "banking_consent_expired";
    await pool
      .query(
        `update bank_connections
            set last_error = $2, last_sync_status = 'error',
                sync_failures = sync_failures + 1,
                status = case when $3 then 'expired' else status end,
                next_sync_at = now() + interval '6 hours',
                updated_at = now()
          where id = $1`,
        [connection.id, message, consentDead],
      )
      .catch(() => undefined);
    await recordSyncRun(pool, {
      organizationId: input.organizationId,
      connectionId: connection.id,
      trigger,
      status: "error",
      error: message,
    });
    throw error;
  }
}

/**
 * OPERATOR schedule: sync every active connection whose next_sync_at
 * is due. Provider limits are respected through sync_interval_hours
 * (min 6 h — Kontomatik allows at most 4 imports per 24 h). Failures
 * are recorded per connection and never abort the whole run; consent
 * expiry is surfaced by the BANKING agent, not hidden.
 */
export async function syncDueConnections(
  pool: Pool,
  input: { organizationId: string; actorUserId: string },
): Promise<{
  due: number;
  synced: number;
  failed: number;
  skippedUnconfigured: number;
  results: { connectionId: string; provider: string; status: string; error?: string }[];
}> {
  const connections = await listConnections(pool, input.organizationId);
  const now = Date.now();
  const due = connections.filter(
    (row) =>
      row.status === "active" &&
      (!row.next_sync_at || Date.parse(row.next_sync_at) <= now),
  );
  const results: {
    connectionId: string;
    provider: string;
    status: string;
    error?: string;
  }[] = [];
  let synced = 0;
  let failed = 0;
  let skippedUnconfigured = 0;
  for (const connection of due) {
    if (
      !isBankingProviderId(connection.provider) ||
      !getProviderById(connection.provider)
    ) {
      skippedUnconfigured += 1;
      results.push({
        connectionId: connection.id,
        provider: connection.provider,
        status: "skipped-unconfigured",
      });
      continue;
    }
    try {
      await syncConnection(pool, {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        connection,
        trigger: "operator",
      });
      synced += 1;
      results.push({
        connectionId: connection.id,
        provider: connection.provider,
        status: "ok",
      });
    } catch (error) {
      failed += 1;
      results.push({
        connectionId: connection.id,
        provider: connection.provider,
        status: "error",
        error: error instanceof Error ? error.message : "Błąd synchronizacji.",
      });
    }
  }
  return { due: due.length, synced, failed, skippedUnconfigured, results };
}

/* --------------------------- Statement import -------------------------- */

export interface ImportReport {
  documentEvidenceId: string;
  documentDuplicate: boolean;
  format: "mt940" | "csv";
  accountId: string;
  accountIbanMasked: string | null;
  transactionsParsed: number;
  transactionsNew: number;
  transactionsDuplicate: number;
  matchesProposed: number;
  errors: readonly { line: number; message: string }[];
}

function decodeStatement(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Polish bank CSV exports are still often windows-1250.
    return new TextDecoder("windows-1250").decode(bytes);
  }
}

export async function importStatement(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    filename: string;
    bytes: Uint8Array;
    accountId?: string | null;
  },
): Promise<ImportReport> {
  const statement = parseStatement(decodeStatement(input.bytes));
  if (statement.transactions.length === 0) {
    const first = statement.errors[0];
    throw new BankingError(
      400,
      "banking_statement_unparsable",
      first
        ? `Nie udało się sparsować wyciągu: ${first.message}`
        : "Wyciąg nie zawiera żadnych transakcji.",
    );
  }

  const document = await storeDocumentBytes(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    kind: "bank-statement",
    source: "bank-statement",
    filename: input.filename,
    bytes: input.bytes,
    auditAction: "banking.statement.received",
    auditDetails: { format: statement.format },
  });

  const client = await pool.connect();
  try {
    await client.query("begin");
    // Resolve the account: explicit choice, IBAN from the statement,
    // the account of a previous import of this same document, or new.
    let account: AccountRow | null = null;
    if (input.accountId) {
      const { rows } = await client.query(
        `select ${ACCOUNT_COLUMNS} from bank_accounts
          where id = $1 and organization_id = $2`,
        [input.accountId, input.organizationId],
      );
      account = (rows[0] as AccountRow | undefined) ?? null;
      if (!account) {
        throw new BankingError(
          404,
          "banking_account_not_found",
          "Nie znaleziono rachunku.",
        );
      }
    }
    const ibanHash = statement.accountIban
      ? sha256(statement.accountIban)
      : null;
    if (!account && ibanHash) {
      const { rows } = await client.query(
        `select ${ACCOUNT_COLUMNS} from bank_accounts
          where organization_id = $1 and iban_hash = $2`,
        [input.organizationId, ibanHash],
      );
      account = (rows[0] as AccountRow | undefined) ?? null;
    }
    if (!account && document.duplicate) {
      const { rows } = await client.query(
        `select a.id from bank_transactions t
           join bank_accounts a on a.id = t.account_id
          where t.source_document_id = $1 limit 1`,
        [document.id],
      );
      const previousAccountId = (rows[0] as { id: string } | undefined)?.id;
      if (previousAccountId) {
        const { rows: accountRows } = await client.query(
          `select ${ACCOUNT_COLUMNS} from bank_accounts where id = $1`,
          [previousAccountId],
        );
        account = (accountRows[0] as AccountRow | undefined) ?? null;
      }
    }
    if (!account) {
      const { rows } = await client.query(
        `insert into bank_accounts
           (organization_id, iban_masked, iban_hash, name, currency,
            balance_minor, balance_updated_at, balance_source,
            is_foreign_currency)
         values ($1, $2, $3, $4, $5, $6, now(), 'statement-import', $7)
         returning ${ACCOUNT_COLUMNS}`,
        [
          input.organizationId,
          statement.accountIban ? maskIban(statement.accountIban) : null,
          ibanHash,
          "Rachunek z wyciągu",
          statement.currency ?? "PLN",
          statement.closingBalanceMinor,
          isForeignCurrencyAccount(statement.currency ?? "PLN"),
        ],
      );
      account = rows[0] as AccountRow;
    } else if (statement.closingBalanceMinor !== null) {
      await client.query(
        `update bank_accounts
            set balance_minor = $2, balance_updated_at = now(),
                balance_source = 'statement-import', updated_at = now()
          where id = $1`,
        [account.id, statement.closingBalanceMinor],
      );
    }

    const ownIbans = statement.accountIban ? [statement.accountIban] : [];
    const accountKey = account.iban_hash ?? ibanHash ?? account.id;
    const rules = toDomainRules(
      await listCategoryRules(pool, input.organizationId),
    );
    const { insertedIds, duplicates } = await insertTransactions(client, {
      organizationId: input.organizationId,
      account,
      accountKey,
      ownIbans,
      source: "statement-import",
      sourceDocumentId: document.id,
      rules,
      transactions: statement.transactions,
    });
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "banking.statement.imported",
      subject: document.evidenceId,
      occurredAt: new Date().toISOString(),
      details: {
        format: statement.format,
        transactionsNew: String(insertedIds.length),
        transactionsDuplicate: String(duplicates),
        parseErrors: String(statement.errors.length),
      },
    });
    await client.query("commit");

    const matchesProposed = await proposeMatches(pool, {
      organizationId: input.organizationId,
      transactionIds: insertedIds,
    });
    return {
      documentEvidenceId: document.evidenceId,
      documentDuplicate: document.duplicate,
      format: statement.format,
      accountId: account.id,
      accountIbanMasked: account.iban_masked,
      transactionsParsed: statement.transactions.length,
      transactionsNew: insertedIds.length,
      transactionsDuplicate: duplicates,
      matchesProposed,
      errors: statement.errors,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- Matching ------------------------------ */

interface TransactionRow {
  id: string;
  account_id: string;
  booking_date: string | Date;
  value_date: string | null;
  amount_minor: string | number;
  currency: string;
  counterparty_name: string | null;
  counterparty_account_masked: string | null;
  title: string;
  category: string;
  category_source: string;
  match_status: string;
  source: string;
}

const TRANSACTION_COLUMNS = `id, account_id, booking_date, value_date,
  amount_minor, currency, counterparty_name, counterparty_account_masked,
  title, category, category_source, match_status, source`;

export function transactionView(row: TransactionRow) {
  return {
    id: row.id,
    accountId: row.account_id,
    bookingDate:
      row.booking_date instanceof Date
        ? row.booking_date.toISOString().slice(0, 10)
        : String(row.booking_date).slice(0, 10),
    valueDate: row.value_date
      ? String(row.value_date).slice(0, 10)
      : null,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    counterpartyName: row.counterparty_name,
    counterpartyAccountMasked: row.counterparty_account_masked,
    title: row.title,
    category: row.category,
    categorySource: row.category_source,
    matchStatus: row.match_status,
    source: row.source,
  };
}

export async function listTransactions(
  pool: Pool,
  input: {
    organizationId: string;
    accountId?: string | null;
    category?: string | null;
    from?: string | null;
    to?: string | null;
    limit: number;
  },
): Promise<TransactionRow[]> {
  const conditions = ["organization_id = $1"];
  const params: unknown[] = [input.organizationId];
  if (input.accountId) {
    params.push(input.accountId);
    conditions.push(`account_id = $${params.length}`);
  }
  if (input.category) {
    params.push(input.category);
    conditions.push(`category = $${params.length}`);
  }
  if (input.from) {
    params.push(input.from);
    conditions.push(`booking_date >= $${params.length}`);
  }
  if (input.to) {
    params.push(input.to);
    conditions.push(`booking_date <= $${params.length}`);
  }
  params.push(input.limit);
  const { rows } = await pool.query(
    `select ${TRANSACTION_COLUMNS} from bank_transactions
      where ${conditions.join(" and ")}
      order by booking_date desc, created_at desc
      limit $${params.length}`,
    params,
  );
  return rows as TransactionRow[];
}

interface CandidateWithTarget {
  candidate: MatchCandidate;
  salesInvoiceId: string | null;
  documentId: string | null;
  label: string;
}

async function matchCandidates(
  pool: Pool,
  organizationId: string,
): Promise<CandidateWithTarget[]> {
  const candidates: CandidateWithTarget[] = [];
  const { rows: invoices } = await pool.query(
    `select i.id, i.number, i.buyer_name,
            i.gross_minor + coalesce((select sum(c.gross_minor)
              from sales_invoices c
             where c.organization_id = i.organization_id
               and c.correction_root_invoice_id = i.id
               and c.status in ('accepted', 'issued_offline', 'imported')), 0)
              as gross_minor,
            i.issue_date
       from sales_invoices i
      where i.organization_id = $1 and i.document_type in ('invoice', 'advance', 'settlement')
        and i.status in ('draft', 'sent', 'accepted', 'imported')
      order by i.created_at desc limit 500`,
    [organizationId],
  );
  for (const row of invoices as {
    id: string;
    number: string;
    buyer_name: string;
    gross_minor: string | number;
    issue_date: string;
  }[]) {
    if (Number(row.gross_minor) <= 0) continue;
    candidates.push({
      candidate: {
        kind: "sales_invoice",
        grossMinor: Number(row.gross_minor),
        number: row.number,
        counterpartyName: row.buyer_name,
        date: String(row.issue_date).slice(0, 10),
      },
      salesInvoiceId: row.id,
      documentId: null,
      label: `Faktura ${row.number} (${row.buyer_name})`,
    });
  }

  // Confirmed purchase invoices (KSeF extraction, human-confirmed OCR,
  // historical CSV import) from purchase_invoice_data.
  const seenPurchaseDocuments = new Set<string>();
  const { rows: purchases } = await pool.query(
    `select p.document_id, p.invoice_number, p.seller_name,
            p.issue_date::text as issue_date,
            p.gross_minor + coalesce((select sum(c.gross_minor)
              from purchase_invoice_data c
             where c.organization_id = p.organization_id
               and c.original_document_id = p.document_id
               and c.document_type = 'correction'
               and c.review_status = 'confirmed'), 0) as gross_minor,
            d.evidence_id
       from purchase_invoice_data p
       join documents d on d.id = p.document_id
      where p.organization_id = $1 and p.extraction_status = 'extracted'
        and p.document_type in ('invoice', 'advance', 'settlement') and p.review_status = 'confirmed'
        and p.gross_minor is not null
        and (p.currency is null or p.currency = 'PLN')
      order by p.issue_date desc nulls last limit 500`,
    [organizationId],
  );
  for (const row of purchases as Record<string, unknown>[]) {
    const documentId = row.document_id as string;
    seenPurchaseDocuments.add(documentId);
    if (Number(row.gross_minor) <= 0) continue;
    candidates.push({
      candidate: {
        kind: "purchase_document",
        grossMinor: Number(row.gross_minor),
        number: (row.invoice_number as string | null) ?? null,
        counterpartyName: (row.seller_name as string | null) ?? null,
        date: (row.issue_date as string | null) ?? null,
      },
      salesInvoiceId: null,
      documentId,
      label: `Faktura zakupowa ${(row.invoice_number as string | null) ?? (row.evidence_id as string)}`,
    });
  }

  // Purchase invoices fetched from KSeF without extracted data yet: gross
  // amount, number and seller are read from the stored FA XML — documents
  // without them simply produce no proposal.
  const { rows: documents } = await pool.query(
    `select id, evidence_id, storage_key from documents
      where organization_id = $1 and source = 'ksef'
        and kind = 'ksef-invoice'
      order by received_at desc limit 200`,
    [organizationId],
  );
  const storage = getDocumentStorage();
  for (const row of documents as {
    id: string;
    evidence_id: string;
    storage_key: string;
  }[]) {
    if (seenPurchaseDocuments.has(row.id)) continue;
    try {
      const xml = (await storage.get(row.storage_key)).toString("utf8");
      const summary = extractFaInvoiceSummary(xml);
      if (summary.grossMinor === null || summary.grossMinor <= 0) continue;
      candidates.push({
        candidate: {
          kind: "purchase_document",
          grossMinor: summary.grossMinor,
          number: summary.number,
          counterpartyName: summary.sellerName,
          date: summary.issueDate,
        },
        salesInvoiceId: null,
        documentId: row.id,
        label: `Faktura zakupowa ${summary.number ?? row.evidence_id}${
          summary.sellerName ? ` (${summary.sellerName})` : ""
        }`,
      });
    } catch {
      // Unreadable document content: no proposal from it, never a crash.
      continue;
    }
  }
  return candidates;
}

/**
 * Propose deterministic matches for the given transactions (or all
 * unmatched ones when no ids are given). Proposals only — confirmation
 * is a user decision and nothing is booked automatically.
 */
export async function proposeMatches(
  pool: Pool,
  input: { organizationId: string; transactionIds?: readonly string[] },
): Promise<number> {
  const ids = input.transactionIds ?? null;
  if (ids && ids.length === 0) return 0;
  const { rows } = ids
    ? await pool.query(
        `select ${TRANSACTION_COLUMNS} from bank_transactions
          where organization_id = $1 and id = any($2)
            and match_status in ('unmatched', 'proposed')`,
        [input.organizationId, ids],
      )
    : await pool.query(
        `select ${TRANSACTION_COLUMNS} from bank_transactions
          where organization_id = $1 and match_status = 'unmatched'
          order by booking_date desc limit 500`,
        [input.organizationId],
      );
  const transactions = rows as TransactionRow[];
  if (transactions.length === 0) return 0;
  const candidates = await matchCandidates(pool, input.organizationId);
  if (candidates.length === 0) return 0;

  let proposed = 0;
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const row of transactions) {
      const view = transactionView(row);
      const tx: ParsedTransaction = {
        bookingDate: view.bookingDate,
        valueDate: view.valueDate,
        amountMinor: view.amountMinor,
        currency: view.currency,
        counterpartyName: view.counterpartyName,
        counterpartyAccount: null,
        title: view.title,
        externalId: null,
      };
      let best: { target: CandidateWithTarget; score: number; reasons: readonly string[] } | null =
        null;
      for (const target of candidates) {
        const scored = scoreInvoiceMatch(tx, target.candidate);
        if (scored.score >= MATCH_PROPOSAL_THRESHOLD) {
          if (!best || scored.score > best.score) {
            best = { target, score: scored.score, reasons: scored.reasons };
          }
        }
      }
      if (!best) continue;
      const { rowCount } = await client.query(
        `insert into transaction_matches
           (organization_id, transaction_id, sales_invoice_id, document_id,
            score, reasons, status)
         values ($1, $2, $3, $4, $5, $6, 'proposed')
         on conflict do nothing`,
        [
          input.organizationId,
          row.id,
          best.target.salesInvoiceId,
          best.target.documentId,
          best.score,
          JSON.stringify(best.reasons),
        ],
      );
      if (rowCount) {
        proposed += 1;
        await client.query(
          `update bank_transactions set match_status = 'proposed'
            where id = $1 and match_status = 'unmatched'`,
          [row.id],
        );
      }
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return proposed;
}

export async function listMatches(
  pool: Pool,
  organizationId: string,
  status: string,
) {
  const { rows } = await pool.query(
    `select m.id, m.transaction_id, m.sales_invoice_id, m.document_id,
            m.score, m.reasons, m.status, m.created_at,
            t.booking_date, t.amount_minor, t.currency,
            t.counterparty_name, t.title,
            i.number as invoice_number, i.buyer_name,
            d.evidence_id as document_evidence_id
       from transaction_matches m
       join bank_transactions t on t.id = m.transaction_id
       left join sales_invoices i on i.id = m.sales_invoice_id
       left join documents d on d.id = m.document_id
      where m.organization_id = $1 and m.status = $2
      order by m.score desc, m.created_at desc
      limit 100`,
    [organizationId, status],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id,
    transactionId: row.transaction_id,
    score: row.score,
    reasons: row.reasons,
    status: row.status,
    transaction: {
      bookingDate: String(row.booking_date).slice(0, 10),
      amountMinor: Number(row.amount_minor),
      currency: row.currency,
      counterpartyName: row.counterparty_name,
      title: row.title,
    },
    target: row.sales_invoice_id
      ? {
          kind: "sales_invoice",
          label: `Faktura ${row.invoice_number} (${row.buyer_name})`,
        }
      : {
          kind: "purchase_document",
          label: `Dokument zakupowy ${row.document_evidence_id}`,
        },
  }));
}

export async function decideMatch(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    matchId: string;
    decision: "confirmed" | "rejected";
  },
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update transaction_matches
          set status = $3, decided_by = $4, decided_at = now()
        where id = $1 and organization_id = $2 and status = 'proposed'
        returning transaction_id, score, reasons`,
      [input.matchId, input.organizationId, input.decision, input.actorUserId],
    );
    if (rows.length === 0) {
      throw new BankingError(
        404,
        "banking_match_not_found",
        "Nie znaleziono propozycji dopasowania.",
      );
    }
    const decided = rows[0] as {
      transaction_id: string;
      score: number;
      reasons: string[];
    };
    const transactionId = decided.transaction_id;
    if (input.decision === "confirmed") {
      await client.query(
        `update bank_transactions set match_status = 'confirmed' where id = $1`,
        [transactionId],
      );
      // Realized FX difference proposal for foreign-currency invoices
      // paid in the invoice currency (no-op otherwise / missing rate).
      await recordFxDifferenceForMatch(client, input.organizationId, input.matchId);
      // Other proposals for a confirmed transaction are moot.
      await client.query(
        `update transaction_matches
            set status = 'rejected', decided_by = $2, decided_at = now()
          where transaction_id = $1 and status = 'proposed'`,
        [transactionId, input.actorUserId],
      );
    } else {
      const { rows: remaining } = await client.query(
        `select count(*)::int as count from transaction_matches
          where transaction_id = $1 and status = 'proposed'`,
        [transactionId],
      );
      const count = (remaining[0] as { count: number }).count;
      await client.query(
        `update bank_transactions set match_status = $2 where id = $1`,
        [transactionId, count > 0 ? "proposed" : "rejected"],
      );
    }
    // Collective learning: the decision verifies the scoring proposal.
    await recordExperience(
      client,
      input.organizationId,
      matchOutcomeExperience({
        matchId: input.matchId,
        score: Number(decided.score),
        reasons: decided.reasons ?? [],
        decision: input.decision,
        transactionId,
      }),
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `banking.match.${input.decision}`,
      subject: input.matchId,
      occurredAt: new Date().toISOString(),
      details: { transactionId },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Decrypt a stored provider secret (used by future provider calls). */
export function readProviderSecret(encrypted: string): string {
  return decryptSecret(
    encrypted,
    bankingCredentialKey(),
    "Nie udało się odszyfrować poświadczeń dostawcy bankowego. Połącz bank ponownie.",
  );
}

export function isValidAccountIban(value: string): boolean {
  return isValidIban(value);
}

/* ------------- Category corrections and learned rules ------------- */

/**
 * Human category correction — the teaching signal. With a counterparty
 * name it immediately creates/updates an explicit active rule (visible
 * and deletable in /banking), so the next transaction from that
 * counterparty is classified automatically. Title-only corrections are
 * recorded as evidence: a title rule is broader, so LEARNING proposes
 * it only after the evidence threshold and a human approves.
 * Statutory categories cannot be taught away: correcting a ZUS/tax
 * transaction is allowed for that transaction, but no rule is created
 * that would reclassify statutory payments (built-ins win in
 * categorizeWithRules regardless).
 */
export async function correctTransactionCategory(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    transactionId: string;
    category: string;
  },
): Promise<{
  transactionId: string;
  fromCategory: string;
  toCategory: string;
  rule: ReturnType<typeof categoryRuleView> | null;
}> {
  if (!(TRANSACTION_CATEGORIES as readonly string[]).includes(input.category)) {
    throw new BankingError(400, "banking_category_unknown", "Nieznana kategoria transakcji.");
  }
  const category = input.category as TransactionCategory;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select id, category, counterparty_name, title from bank_transactions
        where id = $1 and organization_id = $2 for update`,
      [input.transactionId, input.organizationId],
    );
    const tx = rows[0] as
      | { id: string; category: string; counterparty_name: string | null; title: string }
      | undefined;
    if (!tx) {
      throw new BankingError(404, "banking_transaction_not_found", "Nie znaleziono transakcji.");
    }
    const fromCategory = tx.category;
    await client.query(
      `update bank_transactions
          set category = $2, category_source = 'user', category_rule_id = null
        where id = $1`,
      [tx.id, category],
    );
    await client.query(
      `insert into bank_category_corrections
         (organization_id, transaction_id, counterparty_name, title,
          from_category, to_category, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.organizationId,
        tx.id,
        tx.counterparty_name,
        tx.title,
        fromCategory,
        category,
        input.actorUserId,
      ],
    );
    let rule: CategoryRuleRow | null = null;
    if (tx.counterparty_name && fromCategory !== category) {
      const matchValue = foldForMatch(tx.counterparty_name);
      const { rows: ruleRows } = await client.query(
        `insert into bank_category_rules
           (organization_id, match_kind, match_value, display_value,
            category, status, origin, evidence_count, created_by)
         values ($1, 'counterparty_name', $2, $3, $4, 'active',
                 'user-correction', 1, $5)
         on conflict (organization_id, match_kind, match_value, category)
         do update set status = 'active',
                       evidence_count = bank_category_rules.evidence_count + 1,
                       updated_at = now()
         returning ${RULE_COLUMNS}`,
        [
          input.organizationId,
          matchValue,
          tx.counterparty_name,
          category,
          input.actorUserId,
        ],
      );
      rule = ruleRows[0] as CategoryRuleRow;
    }
    await recordExperience(
      client,
      input.organizationId,
      categoryCorrectionExperience({
        transactionId: tx.id,
        counterpartyName: tx.counterparty_name,
        fromCategory,
        toCategory: category,
      }),
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "banking.transaction.category-corrected",
      subject: tx.id,
      occurredAt: new Date().toISOString(),
      details: {
        fromCategory,
        toCategory: category,
        ruleId: rule?.id ?? "",
      },
    });
    await client.query("commit");
    return {
      transactionId: tx.id,
      fromCategory,
      toCategory: category,
      rule: rule ? categoryRuleView(rule) : null,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function setCategoryRuleStatus(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    ruleId: string;
    status: "active" | "shadow" | "disabled";
  },
): Promise<ReturnType<typeof categoryRuleView>> {
  const { rows } = await pool.query(
    `update bank_category_rules set status = $3, updated_at = now()
      where id = $1 and organization_id = $2
      returning ${RULE_COLUMNS}`,
    [input.ruleId, input.organizationId, input.status],
  );
  if (!rows[0]) {
    throw new BankingError(404, "banking_rule_not_found", "Nie znaleziono reguły kategoryzacji.");
  }
  return categoryRuleView(rows[0] as CategoryRuleRow);
}

export async function deleteCategoryRule(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; ruleId: string },
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `delete from bank_category_rules
        where id = $1 and organization_id = $2 returning id, display_value, category`,
      [input.ruleId, input.organizationId],
    );
    if (!rows[0]) {
      throw new BankingError(404, "banking_rule_not_found", "Nie znaleziono reguły kategoryzacji.");
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "banking.category-rule.deleted",
      subject: input.ruleId,
      occurredAt: new Date().toISOString(),
      details: {
        displayValue: (rows[0] as { display_value: string }).display_value,
        category: (rows[0] as { category: string }).category,
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------- Connection lifecycle actions ------------------- */

export async function setSyncInterval(
  pool: Pool,
  input: {
    organizationId: string;
    connectionId: string;
    syncIntervalHours: number;
  },
): Promise<ReturnType<typeof connectionView>> {
  const hours = Math.round(input.syncIntervalHours);
  if (!Number.isFinite(hours) || hours < 6 || hours > 168) {
    throw new BankingError(
      400,
      "banking_sync_interval_invalid",
      "Interwał synchronizacji musi wynosić od 6 do 168 godzin (limit PSD2: maks. 4 pobrania na dobę).",
    );
  }
  const { rows } = await pool.query(
    `update bank_connections
        set sync_interval_hours = $3,
            next_sync_at = coalesce(last_sync_at, now()) + ($3 || ' hours')::interval,
            updated_at = now()
      where id = $1 and organization_id = $2
      returning ${CONNECTION_COLUMNS}`,
    [input.connectionId, input.organizationId, hours],
  );
  if (!rows[0]) {
    throw new BankingError(404, "banking_connection_not_found", "Nie znaleziono połączenia bankowego.");
  }
  return connectionView(rows[0] as BankConnectionRow);
}

/**
 * Revoke consent: provider-side revocation first (Salt Edge consent
 * revoke / Kontomatik delete-multiple-access), then the local status.
 * A provider failure is reported honestly and the connection is still
 * marked revoked locally so SALDO stops syncing immediately.
 */
export async function revokeConnection(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    connectionId: string;
  },
): Promise<{ connection: ReturnType<typeof connectionView>; providerRevoked: boolean; providerError: string | null }> {
  const connections = await listConnections(pool, input.organizationId);
  const connection = connections.find((row) => row.id === input.connectionId);
  if (!connection) {
    throw new BankingError(404, "banking_connection_not_found", "Nie znaleziono połączenia bankowego.");
  }
  let providerRevoked = false;
  let providerError: string | null = null;
  if (
    connection.external_connection_id &&
    isBankingProviderId(connection.provider)
  ) {
    const provider = getProviderById(connection.provider);
    if (provider?.revokeConsent) {
      try {
        const secret = await connectionSecret(pool, connection.id).catch(
          () => null,
        );
        await provider.revokeConsent(
          connection.external_connection_id,
          secret,
        );
        providerRevoked = true;
      } catch (error) {
        providerError =
          error instanceof Error ? error.message : "Błąd odwołania zgody u dostawcy.";
      }
    } else {
      providerError = "Dostawca nie jest skonfigurowany — zgoda odwołana tylko lokalnie.";
    }
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update bank_connections
          set status = 'revoked', encrypted_provider_secret = null,
              consent_state_hash = null, next_sync_at = null,
              last_error = $2, updated_at = now()
        where id = $1
        returning ${CONNECTION_COLUMNS}`,
      [connection.id, providerError],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "banking.connection.revoked",
      subject: connection.id,
      occurredAt: new Date().toISOString(),
      details: {
        provider: connection.provider,
        providerRevoked: String(providerRevoked),
      },
    });
    await client.query("commit");
    return {
      connection: connectionView(rows[0] as BankConnectionRow),
      providerRevoked,
      providerError,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listSyncRuns(
  pool: Pool,
  organizationId: string,
  limit = 20,
) {
  const { rows } = await pool.query(
    `select id, connection_id, trigger, status, report, error,
            started_at, finished_at
       from bank_sync_runs
      where organization_id = $1
      order by started_at desc limit $2`,
    [organizationId, Math.min(100, Math.max(1, limit))],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id,
    connectionId: row.connection_id,
    trigger: row.trigger,
    status: row.status,
    report: row.report,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }));
}

/* ------------------------- BANKING agent context ------------------------- */

/** High-confidence bar for mandate-ready match proposals (score 0–100). */
export const HIGH_CONFIDENCE_MATCH_SCORE = 85;

export async function loadBankingAgentContext(
  pool: Pool,
  organizationId: string,
  asOf: string,
): Promise<BankingAgentContext> {
  const now = new Date(`${asOf}T12:00:00Z`);
  const connections = await listConnections(pool, organizationId);
  const accounts = await listAccounts(pool, organizationId);
  const { rows: txRows } = await pool.query(
    `select id, account_id, booking_date::text as booking_date,
            amount_minor, currency, counterparty_name, title, category
       from bank_transactions
      where organization_id = $1
        and booking_date > $2::date - interval '200 days'
      order by booking_date`,
    [organizationId, asOf],
  );
  const transactions: AnomalyTransaction[] = (
    txRows as Record<string, unknown>[]
  ).map((row) => ({
    id: row.id as string,
    accountId: row.account_id as string,
    bookingDate: String(row.booking_date).slice(0, 10),
    amountMinor: Number(row.amount_minor),
    currency: row.currency as string,
    counterpartyName: (row.counterparty_name as string | null) ?? null,
    title: row.title as string,
    category: row.category as TransactionCategory,
  }));
  const recentFrom = new Date(now.getTime() - 30 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const anomalies = detectTransactionAnomalies({
    recent: transactions.filter((tx) => tx.bookingDate >= recentFrom),
    history: transactions.filter((tx) => tx.bookingDate < recentFrom),
  });
  const { rows: matchRows } = await pool.query(
    `select m.id, m.score, t.amount_minor, t.currency,
            coalesce(i.number, d.evidence_id, '') as label
       from transaction_matches m
       join bank_transactions t on t.id = m.transaction_id
       left join sales_invoices i on i.id = m.sales_invoice_id
       left join documents d on d.id = m.document_id
      where m.organization_id = $1 and m.status = 'proposed'
        and m.score >= $2
      order by m.score desc limit 20`,
    [organizationId, HIGH_CONFIDENCE_MATCH_SCORE],
  );
  const inactiveBefore = new Date(now.getTime() - 90 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return {
    connections: connections
      .filter((row) => row.status !== "revoked")
      .map((row) => {
        const consent = consentAlertLevel(
          row.consent_expires_at
            ? new Date(row.consent_expires_at).toISOString()
            : null,
          now,
        );
        return {
          id: row.id,
          provider: row.provider,
          providerName: row.provider_name,
          status: row.status,
          consentExpiresAt: row.consent_expires_at
            ? new Date(row.consent_expires_at).toISOString()
            : null,
          consentDaysLeft: consent.daysLeft,
          consentLevel: consent.level,
          lastSyncAt: row.last_sync_at
            ? new Date(row.last_sync_at).toISOString()
            : null,
          lastError: row.last_error,
          syncFailures: row.sync_failures,
        };
      }),
    anomalies,
    bankFees: bankFeeTrend({ transactions, asOf }),
    inactiveAccounts: accounts
      .filter(
        (account) =>
          account.connection_id !== null &&
          (!account.last_transaction_at ||
            String(account.last_transaction_at).slice(0, 10) < inactiveBefore),
      )
      .map((account) => ({
        id: account.id,
        ibanMasked: account.iban_masked,
        currency: account.currency,
        balanceMinor:
          account.balance_minor === null
            ? null
            : Number(account.balance_minor),
        lastTransactionAt: account.last_transaction_at
          ? String(account.last_transaction_at).slice(0, 10)
          : null,
      })),
    foreignCurrencyAccounts: accounts.filter(
      (account) => account.is_foreign_currency,
    ).length,
    highConfidenceMatches: (matchRows as Record<string, unknown>[]).map(
      (row) => ({
        id: row.id as string,
        score: Number(row.score),
        amountMinor: Number(row.amount_minor),
        currency: row.currency as string,
        label: String(row.label ?? ""),
      }),
    ),
  };
}

/* --------------------------- Provider webhooks --------------------------- */

/**
 * Salt Edge callback receiver. Signature verification is mandatory:
 * without SALT_EDGE_CALLBACK_PUBLIC_KEY the endpoint refuses (503),
 * and an invalid signature is rejected (401) and recorded. Verified
 * success/notify callbacks trigger a sync of the named connection;
 * failure records the error; destroy marks the connection revoked.
 * Kontomatik documents no AIS webhooks (polling + redirection status),
 * so there is deliberately no Kontomatik webhook endpoint.
 */
export async function handleSaltEdgeWebhook(
  pool: Pool,
  input: {
    callbackUrl: string;
    body: string;
    signature: string | null;
    eventType: string;
  },
): Promise<{ status: string; connectionId: string | null }> {
  const publicKey = saltEdgeCallbackPublicKey();
  if (!publicKey) {
    throw new BankingError(
      503,
      "banking_webhook_not_configured",
      "Webhooki Salt Edge nie są skonfigurowane (brak SALT_EDGE_CALLBACK_PUBLIC_KEY). Synchronizacja działa harmonogramem OPERATORA.",
    );
  }
  const payloadHash = sha256(input.body);
  const signatureValid = verifySaltEdgeCallback({
    callbackUrl: input.callbackUrl,
    body: input.body,
    signature: input.signature,
    publicKeyPem: publicKey,
  });
  let externalConnectionId: string | null = null;
  let detail: string | null = null;
  try {
    const parsed = JSON.parse(input.body) as {
      data?: Record<string, unknown>;
    };
    const data = parsed.data ?? {};
    externalConnectionId =
      typeof data.connection_id === "string" ||
      typeof data.connection_id === "number"
        ? String(data.connection_id)
        : null;
    detail =
      typeof data.error_message === "string"
        ? data.error_message
        : typeof data.stage === "string"
          ? data.stage
          : null;
  } catch {
    detail = "Nieparsowalne ciało callbacku.";
  }

  const record = async (
    status: string,
    organizationId: string | null,
  ): Promise<void> => {
    await pool
      .query(
        `insert into bank_webhook_events
           (provider, external_connection_id, organization_id, event_type,
            payload_hash, signature_valid, status, detail)
         values ('saltedge', $1, $2, $3, $4, $5, $6, $7)
         on conflict (provider, payload_hash) do nothing`,
        [
          externalConnectionId,
          organizationId,
          input.eventType,
          payloadHash,
          signatureValid,
          status,
          detail,
        ],
      )
      .catch(() => undefined);
  };

  if (!signatureValid) {
    await record("rejected", null);
    throw new BankingError(
      401,
      "banking_webhook_signature_invalid",
      "Podpis callbacku Salt Edge jest nieprawidłowy.",
    );
  }
  if (!externalConnectionId) {
    await record("ignored", null);
    return { status: "ignored", connectionId: null };
  }
  const { rows } = await pool.query(
    `select ${CONNECTION_COLUMNS} from bank_connections
      where provider = 'saltedge' and external_connection_id = $1`,
    [externalConnectionId],
  );
  const connection = rows[0] as BankConnectionRow | undefined;
  if (!connection) {
    await record("ignored", null);
    return { status: "ignored", connectionId: null };
  }
  try {
    if (input.eventType === "destroy") {
      await pool.query(
        `update bank_connections
            set status = 'revoked', encrypted_provider_secret = null,
                next_sync_at = null, updated_at = now()
          where id = $1`,
        [connection.id],
      );
    } else if (input.eventType === "failure") {
      await pool.query(
        `update bank_connections
            set last_error = $2, last_sync_status = 'error',
                sync_failures = sync_failures + 1, updated_at = now()
          where id = $1`,
        [connection.id, detail ?? "Salt Edge zgłosił błąd synchronizacji."],
      );
    } else if (connection.status === "active") {
      const { rows: ownerRows } = await pool.query(
        `select user_id from memberships
          where organization_id = $1 and role = 'owner'
          order by created_at limit 1`,
        [connection.organization_id],
      ).catch(() => ({ rows: [] as { user_id: string }[] }));
      const actorUserId =
        (ownerRows[0] as { user_id: string } | undefined)?.user_id ??
        connection.id;
      await syncConnection(pool, {
        organizationId: connection.organization_id,
        actorUserId,
        connection,
        trigger: "webhook",
      });
    }
    await record("processed", connection.organization_id);
    return { status: "processed", connectionId: connection.id };
  } catch (error) {
    await record("error", connection.organization_id);
    throw error;
  }
}
