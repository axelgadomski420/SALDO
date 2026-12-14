import { createHash } from "node:crypto";
import {
  isValidIban,
  normalizeIban,
  parseAmountMinor,
} from "../../domain/banking.ts";
import {
  BankingError,
  type BankingProvider,
  type ProviderAccount,
  type ProviderConnection,
  type ProviderConsentResult,
  type ProviderTransaction,
} from "./provider.ts";

/**
 * Kontomatik Account Information Service (AIS), Multiple Access.
 * Contract verified against the official developer documentation on
 * 2026-12-14 (see docs/BANKING_LEARNING.md for sources):
 *
 * - Auth: X-Api-Key header; calls only from whitelisted servers.
 *   Access requires a signed contract incl. a data-processing agreement
 *   — without KONTOMATIK_API_KEY/KONTOMATIK_CLIENT_ID the provider is
 *   honestly unconfigured and no call is attempted.
 * - Consent: SignIn Redirection (POST /v1/signin/redirection) with
 *   psd2.accessMode=MULTIPLE; the user authenticates at their bank and
 *   returns to redirectUri?redirectionId=...; GET
 *   /v1/signin/redirection-status exchanges it for sessionId +
 *   sessionIdSignature + multipleAccessId.
 * - Data: POST /v1/command/default-import.xml (sessionId,
 *   sessionIdSignature, since), then poll GET /v1/command/{id}.xml
 *   every 2–5 s until state successful/error/fatal. The result is XML
 *   in the Owner Data Model (accounts/account/moneyTransactions).
 * - Repeated access: POST /v1/command/reuse-multiple-access.xml with
 *   the multipleAccessId token creates a fresh session; token valid up
 *   to 180 days, at most 4 imports per 24 h (PSD2 limit). Revoke:
 *   POST /v1/command/delete-multiple-access.xml.
 * - Kontomatik transactions carry no stable external id; SALDO derives
 *   one from the transaction content hash and deduplicates cross-source
 *   on the canonical form, so re-imports never duplicate.
 */

export interface KontomatikConfig {
  readonly apiKey: string;
  readonly clientId: string;
  readonly baseUrl: string;
}

export function kontomatikConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): KontomatikConfig | null {
  const apiKey = env.KONTOMATIK_API_KEY;
  const clientId = env.KONTOMATIK_CLIENT_ID;
  if (!apiKey || !clientId) return null;
  return {
    apiKey,
    clientId,
    baseUrl: (env.KONTOMATIK_BASE_URL ?? "https://api.kontomatik.com").replace(
      /\/$/,
      "",
    ),
  };
}

type FetchFn = typeof fetch;
type SleepFn = (ms: number) => Promise<void>;

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/* ------------------------- XML Owner Data Model ------------------------- */

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/&amp;/g, "&");
}

function tagText(block: string, tag: string): string | null {
  const match = block.match(
    new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`),
  );
  if (!match) return null;
  const text = decodeXmlEntities(match[1]).trim();
  return text ? text : null;
}

function blocks(xml: string, tag: string): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) {
    found.push(match[1]);
  }
  return found;
}

export interface KontomatikImport {
  readonly accounts: ProviderAccount[];
  readonly transactions: ProviderTransaction[];
}

/**
 * Parse a Kontomatik Default Import result (Owner Data Model XML).
 * Only accounts and their moneyTransactions are read; owner identity
 * data is deliberately not persisted by SALDO. Amounts are decimal
 * strings ("-25.00") converted to integer grosze without floats.
 * Transactions without a usable date/amount are skipped, never guessed.
 */
export function parseKontomatikImport(xml: string): KontomatikImport {
  const accounts: ProviderAccount[] = [];
  const transactions: ProviderTransaction[] = [];
  const accountsSection = tagText(xml, "accounts") ?? xml;
  for (const accountBlock of blocks(accountsSection, "account")) {
    const ibanRaw = tagText(accountBlock, "iban");
    const iban =
      ibanRaw && isValidIban(ibanRaw) ? normalizeIban(ibanRaw) : null;
    const currency = (tagText(accountBlock, "currencyName") ?? "PLN").toUpperCase();
    const externalId = iban ?? `ktm-account-${sha256(accountBlock).slice(0, 16)}`;
    accounts.push({
      externalId,
      iban,
      name:
        tagText(accountBlock, "friendlyName") ?? tagText(accountBlock, "name"),
      nature: null,
      currency,
      balanceMinor: parseAmountMinor(tagText(accountBlock, "currencyBalance") ?? ""),
      availableBalanceMinor: parseAmountMinor(
        tagText(accountBlock, "currencyFundsAvailable") ?? "",
      ),
    });
    for (const txBlock of blocks(accountBlock, "moneyTransaction")) {
      const amountMinor = parseAmountMinor(
        tagText(txBlock, "currencyAmount") ?? "",
      );
      const bookedOn = tagText(txBlock, "bookedOn");
      const transactionOn = tagText(txBlock, "transactionOn");
      const bookingDate = bookedOn ?? transactionOn;
      if (
        amountMinor === null ||
        amountMinor === 0 ||
        !bookingDate ||
        !/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)
      ) {
        continue;
      }
      const title = tagText(txBlock, "title") ?? tagText(txBlock, "kind") ?? "";
      const party = tagText(txBlock, "party");
      const partyIban = tagText(txBlock, "partyIban");
      transactions.push({
        // No provider id exists; content hash keeps re-imports stable.
        externalId: `ktm-${sha256(
          [externalId, bookingDate, amountMinor, currency, title, party ?? ""].join("|"),
        ).slice(0, 32)}`,
        accountExternalId: externalId,
        bookingDate,
        valueDate:
          transactionOn && transactionOn !== bookingDate ? transactionOn : null,
        amountMinor,
        currency,
        counterpartyName: party,
        counterpartyAccount: partyIban ? normalizeIban(partyIban) : null,
        title,
      });
    }
  }
  return { accounts, transactions };
}

/** Parse a Kontomatik command reply: state + command id + target. */
export function parseKontomatikCommand(xml: string): {
  commandId: string | null;
  state: string | null;
  target: string | null;
} {
  const match = xml.match(/<command\s+([^>]*)>/);
  const attrs = match?.[1] ?? "";
  const attr = (name: string) =>
    attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;
  return {
    commandId: attr("id"),
    state: attr("state"),
    target: attr("target"),
  };
}

/** Parse the reuse-multiple-access / mock-session reply. */
export function parseKontomatikSession(xml: string): {
  sessionId: string | null;
  sessionIdSignature: string | null;
} {
  const match = xml.match(/<session\s+([^>]*)\/>/);
  const attrs = match?.[1] ?? "";
  const attr = (name: string) =>
    attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;
  return { sessionId: attr("id"), sessionIdSignature: attr("signature") };
}

/* ------------------------------- Adapter ------------------------------- */

interface ImportCacheEntry {
  accounts: ProviderAccount[];
  transactions: ProviderTransaction[];
  importedAt: number;
}

export class KontomatikProvider implements BankingProvider {
  readonly id = "kontomatik";
  readonly consentShape = "session-import" as const;
  private readonly config: KontomatikConfig;
  private readonly fetchFn: FetchFn;
  private readonly sleep: SleepFn;
  private readonly cache = new Map<string, ImportCacheEntry>();

  constructor(
    config: KontomatikConfig,
    fetchFn: FetchFn = fetch,
    sleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.config = config;
    this.fetchFn = fetchFn;
    this.sleep = sleep;
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, string> | Record<string, unknown>,
    json = false,
  ): Promise<string> {
    const headers: Record<string, string> = {
      "X-Api-Key": this.config.apiKey,
      Accept: json ? "application/json" : "application/xml",
    };
    let payload: string | undefined;
    if (body) {
      if (json) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      } else {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
        payload = new URLSearchParams(
          body as Record<string, string>,
        ).toString();
      }
    }
    let response: Response;
    try {
      response = await this.fetchFn(`${this.config.baseUrl}${path}`, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new BankingError(
        502,
        "banking_provider_unreachable",
        "Nie udało się połączyć z dostawcą bankowym (Kontomatik). Spróbuj ponownie za chwilę.",
      );
    }
    const text = await response.text();
    if (!response.ok) {
      // Kontomatik error replies carry an exception name; surface it
      // without leaking request data. Consent/limit errors get their
      // own codes so the UI can ask for renewal instead of retrying.
      const exception =
        text.match(/<exception[^>]*>([^<]+)</)?.[1] ??
        text.match(/"exception"\s*:\s*"([^"]+)"/)?.[1] ??
        `HTTP ${response.status}`;
      if (/MultipleAccessLimitExceeded/i.test(exception)) {
        throw new BankingError(
          429,
          "banking_sync_limit",
          "Kontomatik: przekroczono limit 4 importów na dobę dla tego rachunku (limit PSD2). Kolejna synchronizacja jutro.",
        );
      }
      if (/MultipleAccess|Consent|SessionExpired|InvalidSession/i.test(exception)) {
        throw new BankingError(
          409,
          "banking_consent_expired",
          `Kontomatik odrzucił dostęp (${exception}). Zgoda mogła wygasnąć — połącz bank ponownie.`,
        );
      }
      throw new BankingError(
        502,
        "banking_provider_error",
        `Dostawca bankowy odrzucił żądanie (${exception}).`,
      );
    }
    return text;
  }

  /**
   * Kontomatik has no customer-creation call: ownerExternalId is
   * assigned by the client (documented; must not contain personal
   * numbers). SALDO uses its organization-scoped identifier as-is.
   */
  async createCustomer(identifier: string): Promise<string> {
    return identifier.slice(0, 255);
  }

  async startConsent(input: {
    customerId: string;
    returnTo: string;
    state: string;
  }): Promise<{ connectUrl: string; expiresAt: string | null }> {
    const text = await this.request(
      "POST",
      "/v1/signin/redirection",
      {
        redirectUri: input.returnTo,
        ownerExternalId: input.customerId,
        country: "pl",
        locale: "pl",
        psd2: { accessMode: "MULTIPLE" },
      },
      true,
    );
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new BankingError(
        502,
        "banking_provider_error",
        "Kontomatik zwrócił nieparsowalną odpowiedź SignIn Redirection.",
      );
    }
    const connectUrl =
      typeof parsed.redirectionLink === "string"
        ? parsed.redirectionLink
        : null;
    if (!connectUrl) {
      throw new BankingError(
        502,
        "banking_provider_error",
        "Kontomatik nie zwrócił adresu zgody (redirectionLink).",
      );
    }
    // The redirection link is usable for up to one hour (documented).
    return {
      connectUrl,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
  }

  async listConnections(): Promise<ProviderConnection[]> {
    // Kontomatik exposes no connection listing; consent completes via
    // completeConsentFlow. Returning [] is the honest answer here.
    return [];
  }

  async getConnection(
    externalConnectionId: string,
    secret?: string | null,
  ): Promise<ProviderConnection> {
    // No status endpoint exists; a stored multiple-access token means
    // the connection is presumed active until an import proves the
    // consent dead (then sync marks it expired with the real error).
    return {
      externalId: externalConnectionId,
      providerCode: null,
      providerName: null,
      status: secret ? "active" : "inactive",
      lastSuccessAt: null,
      secret: null,
    };
  }

  async consentExpiresAt(): Promise<string | null> {
    // The token's exact expiry is not exposed; SALDO records the
    // documented 180-day maximum at grant time, flagged as estimated.
    return null;
  }

  private async runImport(
    sessionId: string,
    sessionIdSignature: string,
    sinceDays = 90,
  ): Promise<KontomatikImport> {
    const since = new Date(Date.now() - sinceDays * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const started = await this.request(
      "POST",
      "/v1/command/default-import.xml",
      { sessionId, sessionIdSignature, since },
    );
    const { commandId } = parseKontomatikCommand(started);
    if (!commandId) {
      throw new BankingError(
        502,
        "banking_provider_error",
        "Kontomatik nie zwrócił identyfikatora komendy importu.",
      );
    }
    // Poll every 3 s (documented 2–5 s), cap ~90 s.
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await this.sleep(3000);
      const reply = await this.request(
        "GET",
        `/v1/command/${encodeURIComponent(commandId)}.xml`,
      );
      const { state } = parseKontomatikCommand(reply);
      if (state === "successful") return parseKontomatikImport(reply);
      if (state === "error" || state === "fatal") {
        const exception =
          reply.match(/<exception[^>]*>([^<]+)</)?.[1] ?? state;
        throw new BankingError(
          502,
          "banking_provider_error",
          `Import Kontomatik zakończył się błędem (${exception}).`,
        );
      }
    }
    throw new BankingError(
      504,
      "banking_provider_timeout",
      "Import Kontomatik nie zakończył się w 90 sekund. Spróbuj synchronizacji ponownie.",
    );
  }

  async completeConsentFlow(input: {
    customerId: string;
    callbackParams: Record<string, string>;
  }): Promise<ProviderConsentResult> {
    const redirectionId = input.callbackParams.redirectionId;
    if (!redirectionId) {
      throw new BankingError(
        400,
        "banking_consent_state_invalid",
        "Brak redirectionId w powrocie z Kontomatik. Rozpocznij podłączanie banku ponownie.",
      );
    }
    const text = await this.request(
      "GET",
      `/v1/signin/redirection-status?redirectionId=${encodeURIComponent(redirectionId)}`,
      undefined,
      true,
    );
    let parsed: {
      status?: string;
      params?: {
        sessionId?: string;
        sessionIdSignature?: string;
        multipleAccessId?: string | null;
        target?: string;
        officialName?: string;
        exception?: string;
      };
    };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      throw new BankingError(
        502,
        "banking_provider_error",
        "Kontomatik zwrócił nieparsowalny status zgody.",
      );
    }
    const params = parsed.params ?? {};
    if (
      parsed.status !== "successful" ||
      !params.sessionId ||
      !params.sessionIdSignature
    ) {
      throw new BankingError(
        409,
        "banking_consent_incomplete",
        `Zgoda w banku nie została ukończona (status Kontomatik: ${parsed.status ?? "nieznany"}${params.exception ? `, ${params.exception}` : ""}).`,
      );
    }
    const imported = await this.runImport(
      params.sessionId,
      params.sessionIdSignature,
    );
    const multipleAccessId = params.multipleAccessId ?? null;
    const externalId = `ktm-${sha256(
      multipleAccessId ?? params.sessionId,
    ).slice(0, 24)}`;
    this.cache.set(externalId, { ...imported, importedAt: Date.now() });
    return {
      connection: {
        externalId,
        providerCode: params.target ?? null,
        providerName: params.officialName ?? params.target ?? null,
        status: "active",
        lastSuccessAt: new Date().toISOString(),
        secret: multipleAccessId,
      },
      // Multiple Access tokens remain valid for up to 180 days
      // (documented maximum; the bank may shorten it).
      consentExpiresAt: multipleAccessId
        ? new Date(Date.now() + 180 * 86_400_000).toISOString()
        : null,
      consentExpiryEstimated: Boolean(multipleAccessId),
      accounts: imported.accounts,
      transactions: imported.transactions,
    };
  }

  private async importViaToken(
    externalConnectionId: string,
    secret: string,
  ): Promise<ImportCacheEntry> {
    const reply = await this.request(
      "POST",
      "/v1/command/reuse-multiple-access.xml",
      { multipleAccessId: secret },
    );
    const { sessionId, sessionIdSignature } = parseKontomatikSession(reply);
    if (!sessionId || !sessionIdSignature) {
      throw new BankingError(
        409,
        "banking_consent_expired",
        "Kontomatik nie utworzył nowej sesji z tokenu Multiple Access. Zgoda mogła wygasnąć — połącz bank ponownie.",
      );
    }
    const imported = await this.runImport(sessionId, sessionIdSignature);
    const entry = { ...imported, importedAt: Date.now() };
    this.cache.set(externalConnectionId, entry);
    return entry;
  }

  private async ensureImported(
    externalConnectionId: string,
    secret?: string | null,
  ): Promise<ImportCacheEntry> {
    const cached = this.cache.get(externalConnectionId);
    if (cached && Date.now() - cached.importedAt < 10 * 60 * 1000) {
      return cached;
    }
    if (!secret) {
      throw new BankingError(
        409,
        "banking_consent_expired",
        "Brak tokenu Multiple Access dla tego połączenia Kontomatik (zgoda jednorazowa). Połącz bank ponownie, aby odświeżyć dane.",
      );
    }
    return this.importViaToken(externalConnectionId, secret);
  }

  async listAccounts(
    externalConnectionId: string,
    secret?: string | null,
  ): Promise<ProviderAccount[]> {
    return (await this.ensureImported(externalConnectionId, secret)).accounts;
  }

  async listTransactions(
    externalConnectionId: string,
    accountExternalId: string,
    secret?: string | null,
  ): Promise<ProviderTransaction[]> {
    const entry = await this.ensureImported(externalConnectionId, secret);
    return entry.transactions.filter(
      (tx) => tx.accountExternalId === accountExternalId,
    );
  }

  async refresh(
    externalConnectionId: string,
    _returnTo: string,
    secret?: string | null,
  ): Promise<{ connectUrl: string | null }> {
    if (!secret) {
      throw new BankingError(
        409,
        "banking_consent_expired",
        "Brak tokenu Multiple Access — odnowienie wymaga ponownej zgody w banku.",
      );
    }
    await this.importViaToken(externalConnectionId, secret);
    return { connectUrl: null };
  }

  async revokeConsent(
    _externalConnectionId: string,
    secret?: string | null,
  ): Promise<void> {
    if (!secret) return;
    await this.request("POST", "/v1/command/delete-multiple-access.xml", {
      multipleAccessId: secret,
    });
  }
}
