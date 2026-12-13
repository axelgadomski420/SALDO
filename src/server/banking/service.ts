import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  MATCH_PROPOSAL_THRESHOLD,
  categorizeTransaction,
  extractFaInvoiceSummary,
  isValidIban,
  maskAccountNumber,
  maskIban,
  normalizeIban,
  parseStatement,
  scoreInvoiceMatch,
  transactionDedupeCanonical,
  type MatchCandidate,
  type ParsedTransaction,
} from "@/domain/banking";
import { appendAudit } from "@/server/audit";
import { recordFxDifferenceForMatch } from "@/server/fxDifferences";
import { matchOutcomeExperience } from "@/domain/experiences";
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
  type BankingProvider,
  type ProviderAccount,
} from "./provider.ts";
import { getBankingProvider, requireBankingProvider } from "./saltedge.ts";

const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

export function bankingProviderConfigured(): boolean {
  return getBankingProvider() !== null;
}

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
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
}

const CONNECTION_COLUMNS = `id, organization_id, provider,
  provider_customer_id, external_connection_id, provider_name, status,
  consent_expires_at, last_sync_at, last_error, created_at`;

export function connectionView(row: BankConnectionRow) {
  return {
    id: row.id,
    provider: row.provider,
    providerName: row.provider_name,
    status: row.status,
    consentExpiresAt: row.consent_expires_at,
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
  },
): Promise<{ connectUrl: string; connectionId: string }> {
  const provider = requireBankingProvider();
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
  return { connectUrl, connectionId };
}

/**
 * Complete the consent flow after the provider redirect. The connection
 * becomes 'active' only when the provider itself reports an active
 * connection for this customer that SALDO does not know yet.
 */
export async function completeConsent(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; state: string },
): Promise<{ connection: BankConnectionRow; sync: SyncReport | null }> {
  const provider = requireBankingProvider();
  const { rows } = await pool.query(
    `select ${CONNECTION_COLUMNS}, encrypted_provider_secret
       from bank_connections
      where organization_id = $1 and provider = $2 and status = 'pending'
        and consent_state_hash = $3`,
    [input.organizationId, provider.id, sha256(input.state)],
  );
  const pending = rows[0] as BankConnectionRow | undefined;
  if (!pending || !pending.provider_customer_id) {
    throw new BankingError(
      400,
      "banking_consent_state_invalid",
      "Link zgody jest nieprawidłowy lub wygasł. Rozpocznij podłączanie banku ponownie.",
    );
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
              encrypted_provider_secret = $5, consent_state_hash = null,
              last_error = null, updated_at = now()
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
}

const ACCOUNT_COLUMNS = `id, organization_id, connection_id,
  external_account_id, iban_masked, iban_hash, name, nature, currency,
  balance_minor, available_balance_minor, balance_updated_at`;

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
      ],
    );
    if (rows.length > 0) return rows[0] as AccountRow;
  }
  const { rows } = await client.query(
    `insert into bank_accounts
       (organization_id, connection_id, external_account_id, iban_masked,
        iban_hash, name, nature, currency, balance_minor,
        available_balance_minor, balance_updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     on conflict (connection_id, external_account_id) do update
       set iban_masked = coalesce(excluded.iban_masked, bank_accounts.iban_masked),
           iban_hash = coalesce(excluded.iban_hash, bank_accounts.iban_hash),
           name = coalesce(excluded.name, bank_accounts.name),
           nature = coalesce(excluded.nature, bank_accounts.nature),
           currency = excluded.currency,
           balance_minor = excluded.balance_minor,
           available_balance_minor = excluded.available_balance_minor,
           balance_updated_at = now(), updated_at = now()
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

async function insertTransactions(
  client: PoolClient,
  input: {
    organizationId: string;
    account: AccountRow;
    accountKey: string;
    ownIbans: readonly string[];
    source: string;
    sourceDocumentId: string | null;
    transactions: readonly (ParsedTransaction & {
      externalId?: string | null;
    })[];
  },
): Promise<{ insertedIds: string[]; duplicates: number }> {
  const insertedIds: string[] = [];
  let duplicates = 0;
  for (const tx of input.transactions) {
    const dedupeHash = sha256(
      transactionDedupeCanonical(input.accountKey, tx),
    );
    const { rows, rowCount } = await client.query(
      `insert into bank_transactions
         (organization_id, account_id, external_id, dedupe_hash,
          booking_date, value_date, amount_minor, currency,
          counterparty_name, counterparty_account_masked, title, category,
          source, source_document_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict do nothing
       returning id`,
      [
        input.organizationId,
        input.account.id,
        tx.externalId ?? null,
        dedupeHash,
        tx.bookingDate,
        tx.valueDate,
        tx.amountMinor,
        tx.currency,
        tx.counterpartyName,
        tx.counterpartyAccount
          ? maskAccountNumber(tx.counterpartyAccount)
          : null,
        tx.title,
        categorizeTransaction(tx, input.ownIbans),
        input.source,
        input.sourceDocumentId,
      ],
    );
    if (rowCount && rows.length > 0) {
      insertedIds.push((rows[0] as { id: string }).id);
    } else {
      duplicates += 1;
    }
  }
  return { insertedIds, duplicates };
}

export async function syncConnection(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    connection: BankConnectionRow;
    provider?: BankingProvider;
  },
): Promise<SyncReport> {
  const provider = input.provider ?? requireBankingProvider();
  const connection = input.connection;
  if (!connection.external_connection_id) {
    throw new BankingError(
      409,
      "banking_connection_not_active",
      "Połączenie bankowe nie jest aktywne. Ukończ zgodę w banku.",
    );
  }
  const details = await provider.getConnection(
    connection.external_connection_id,
  );
  if (details.status !== "active") {
    await pool.query(
      `update bank_connections
          set status = 'expired', last_error = $2, updated_at = now()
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
  );
  const ownIbans = providerAccounts
    .map((account) => account.iban)
    .filter((iban): iban is string => Boolean(iban));

  const report: SyncReport = {
    accounts: 0,
    transactionsFetched: 0,
    transactionsNew: 0,
    transactionsDuplicate: 0,
    matchesProposed: 0,
  };
  const newTransactionIds: string[] = [];

  for (const providerAccount of providerAccounts) {
    const providerTransactions = await provider.listTransactions(
      connection.external_connection_id,
      providerAccount.externalId,
    );
    report.transactionsFetched += providerTransactions.length;
    const client = await pool.connect();
    try {
      await client.query("begin");
      const account = await upsertProviderAccount(client, {
        organizationId: input.organizationId,
        connectionId: connection.id,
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
        source: provider.id,
        sourceDocumentId: null,
        transactions: providerTransactions,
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

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update bank_connections
          set last_sync_at = now(), last_error = null, updated_at = now()
        where id = $1`,
      [connection.id],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "banking.sync.completed",
      subject: connection.id,
      occurredAt: new Date().toISOString(),
      details: {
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
            balance_minor, balance_updated_at)
         values ($1, $2, $3, $4, $5, $6, now())
         returning ${ACCOUNT_COLUMNS}`,
        [
          input.organizationId,
          statement.accountIban ? maskIban(statement.accountIban) : null,
          ibanHash,
          "Rachunek z wyciągu",
          statement.currency ?? "PLN",
          statement.closingBalanceMinor,
        ],
      );
      account = rows[0] as AccountRow;
    } else if (statement.closingBalanceMinor !== null) {
      await client.query(
        `update bank_accounts
            set balance_minor = $2, balance_updated_at = now(),
                updated_at = now()
          where id = $1`,
        [account.id, statement.closingBalanceMinor],
      );
    }

    const ownIbans = statement.accountIban ? [statement.accountIban] : [];
    const accountKey = account.iban_hash ?? ibanHash ?? account.id;
    const { insertedIds, duplicates } = await insertTransactions(client, {
      organizationId: input.organizationId,
      account,
      accountKey,
      ownIbans,
      source: "statement-import",
      sourceDocumentId: document.id,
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
  match_status: string;
  source: string;
}

const TRANSACTION_COLUMNS = `id, account_id, booking_date, value_date,
  amount_minor, currency, counterparty_name, counterparty_account_masked,
  title, category, match_status, source`;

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
