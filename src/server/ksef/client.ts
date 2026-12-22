import {
  X509Certificate,
  constants,
  createCipheriv,
  createHash,
  publicEncrypt,
  randomBytes,
} from "node:crypto";

/**
 * KSeF 2.0 API client (Ministerstwo Finansów / CIRF).
 * Contract verified 2026-12-12 against the official OpenAPI specification
 * (API 2.11.0) — see docs/KSEF.md for sources. Implemented: token
 * authentication, purchase-invoice download, interactive-session
 * sending of FA(3) invoices with status polling and UPO download, and
 * collective identifiers (identyfikator zbiorczy) for payment marking
 * under art. 108g of the VAT Act (verified 2026-12-22).
 * Sending is never retried blindly: a timeout after submission surfaces
 * as an ambiguous outcome the caller must reconcile by reference.
 */

export type KsefEnvironment = "test" | "demo" | "prod";

export const KSEF_BASE_URLS: Record<KsefEnvironment, string> = {
  test: "https://api-test.ksef.mf.gov.pl/v2",
  demo: "https://api-demo.ksef.mf.gov.pl/v2",
  prod: "https://api.ksef.mf.gov.pl/v2",
};

export function ksefEnvironmentFromEnv(
  value: string | undefined = process.env.KSEF_ENV,
): KsefEnvironment {
  return value === "demo" || value === "prod" ? value : "test";
}

export function isKsefEnvironment(value: unknown): value is KsefEnvironment {
  return value === "test" || value === "demo" || value === "prod";
}

/** Domain error with a Polish, user-safe message. Never carries secrets. */
export class KsefError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface InvoiceMetadata {
  readonly ksefNumber: string;
  readonly invoiceNumber: string;
  readonly issueDate: string;
  readonly permanentStorageDate: string;
  readonly acquisitionDate?: string | null;
  readonly invoicingDate?: string | null;
  readonly seller?: { readonly nip: string; readonly name?: string | null };
  readonly invoiceHash?: string;
}

/** One invoice entry of a collective-identifier generation request. */
export interface CollectiveIdentifierInvoice {
  readonly ksefNumber: string;
  readonly payment?: {
    readonly amount: number;
    readonly currency: string;
  };
  readonly description?: string;
}

/** One page of the collective-identifier composition (decode) query. */
export interface CollectiveIdentifierInvoicesPage {
  readonly continuationToken: string | null;
  readonly invoices: readonly {
    readonly collectiveIdentifierNumber: string;
    readonly ksefNumber: string;
  }[];
}

interface PublicKeyCertificate {
  certificate: string;
  publicKeyId: string;
  validFrom: string;
  validTo: string;
  usage: string[];
}

type FetchFn = typeof fetch;

export interface KsefClientOptions {
  environment?: KsefEnvironment;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  /** Injectable for tests; defaults to real timers. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const AUTH_POLL_ATTEMPTS = 15;
const AUTH_POLL_DELAY_MS = 1000;

export class KsefClient {
  readonly environment: KsefEnvironment;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;

  constructor(options: KsefClientOptions = {}) {
    this.environment = options.environment ?? ksefEnvironmentFromEnv();
    this.baseUrl = KSEF_BASE_URLS[this.environment];
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? (() => new Date());
  }

  /**
   * One HTTP call. Retries apply only to reads (GET and the metadata query,
   * which is a pure read) on 429/5xx/network errors, honoring Retry-After
   * with a cap. Authentication posts are never blindly retried.
   */
  private async request(
    path: string,
    init: { method: string; body?: string; accessToken?: string; retryable?: boolean },
  ): Promise<Response> {
    const maxAttempts = init.retryable ? 3 : 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await this.fetchFn(`${this.baseUrl}${path}`, {
          method: init.method,
          headers: {
            Accept: "application/json",
            "X-Error-Format": "problem-details",
            ...(init.body ? { "Content-Type": "application/json" } : {}),
            ...(init.accessToken
              ? { Authorization: `Bearer ${init.accessToken}` }
              : {}),
          },
          body: init.body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (
          init.retryable &&
          attempt < maxAttempts &&
          (response.status === 429 || response.status >= 500)
        ) {
          const retryAfter = Number(response.headers.get("retry-after"));
          const delay = Number.isFinite(retryAfter)
            ? Math.min(retryAfter * 1000, 10_000)
            : attempt * 1000;
          await this.sleep(delay);
          continue;
        }
        return response;
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts) await this.sleep(attempt * 1000);
      }
    }
    throw new KsefError(
      502,
      "ksef_unreachable",
      `Nie udało się połączyć z KSeF (środowisko ${this.environment}). Spróbuj ponownie później.`,
    );
  }

  private async json<T>(response: Response, action: string): Promise<T> {
    if (!response.ok) throw await this.toError(response, action);
    return (await response.json()) as T;
  }

  private async toError(response: Response, action: string): Promise<KsefError> {
    let detail = "";
    try {
      const body = (await response.json()) as Record<string, unknown>;
      const exception = body.exception as
        | { exceptionDetailList?: { exceptionDescription?: string }[] }
        | undefined;
      detail =
        exception?.exceptionDetailList?.[0]?.exceptionDescription ??
        (typeof body.detail === "string" ? body.detail : "") ??
        "";
    } catch {
      detail = "";
    }
    if (response.status === 429) {
      return new KsefError(
        429,
        "ksef_rate_limited",
        "KSeF ograniczył liczbę zapytań. Odczekaj chwilę i spróbuj ponownie.",
      );
    }
    if (response.status === 401 || response.status === 403) {
      return new KsefError(
        401,
        "ksef_unauthorized",
        `KSeF odrzucił uwierzytelnienie podczas operacji: ${action}. Sprawdź token i jego uprawnienia (wymagane InvoiceRead).`,
      );
    }
    return new KsefError(
      // A 400 is a definite rejection (safe to fix and retry); 5xx after a
      // submission is ambiguous and must be reconciled, never resent.
      response.status === 400 ? 400 : 502,
      "ksef_error",
      `KSeF zwrócił błąd ${response.status} podczas operacji: ${action}.${detail ? ` ${detail}` : ""}`,
    );
  }

  private async publicKeyCertificate(
    usage: "KsefTokenEncryption" | "SymmetricKeyEncryption",
  ): Promise<PublicKeyCertificate> {
    const response = await this.request("/security/public-key-certificates", {
      method: "GET",
      retryable: true,
    });
    const certificates = await this.json<PublicKeyCertificate[]>(
      response,
      "pobierania kluczy publicznych MF",
    );
    const now = this.now().getTime();
    const usable = certificates
      .filter(
        (cert) =>
          cert.usage.includes(usage) &&
          Date.parse(cert.validFrom) <= now &&
          Date.parse(cert.validTo) >= now,
      )
      .sort((a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom));
    const certificate = usable[0];
    if (!certificate) {
      throw new KsefError(
        502,
        "ksef_no_certificate",
        `KSeF nie udostępnił ważnego certyfikatu MF (${usage}).`,
      );
    }
    return certificate;
  }

  /**
   * Full token authentication: challenge → RSA-OAEP(SHA-256) encrypted
   * "token|timestampMs" → poll status → redeem access token (once).
   * Returns the JWT access token; the refresh token is deliberately not
   * stored — each sync re-authenticates with the stored KSeF token.
   */
  async authenticate(nip: string, ksefToken: string): Promise<string> {
    const challengeResponse = await this.request("/auth/challenge", {
      method: "POST",
      body: "{}",
    });
    const challenge = await this.json<{
      challenge: string;
      timestampMs: number;
    }>(challengeResponse, "inicjalizacji uwierzytelnienia");

    const certificate = await this.publicKeyCertificate("KsefTokenEncryption");
    const publicKey = new X509Certificate(
      Buffer.from(certificate.certificate, "base64"),
    ).publicKey;
    const encryptedToken = publicEncrypt(
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: "sha256",
      },
      Buffer.from(`${ksefToken.trim()}|${challenge.timestampMs}`, "utf8"),
    ).toString("base64");

    const startResponse = await this.request("/auth/ksef-token", {
      method: "POST",
      body: JSON.stringify({
        challenge: challenge.challenge,
        contextIdentifier: { type: "Nip", value: nip },
        encryptedToken,
        publicKeyId: certificate.publicKeyId,
      }),
    });
    const started = await this.json<{
      referenceNumber: string;
      authenticationToken: { token: string };
    }>(startResponse, "uwierzytelnienia tokenem KSeF");
    const authenticationToken = started.authenticationToken.token;

    for (let attempt = 0; attempt < AUTH_POLL_ATTEMPTS; attempt += 1) {
      const statusResponse = await this.request(
        `/auth/rev2/${encodeURIComponent(started.referenceNumber)}`,
        { method: "GET", accessToken: authenticationToken, retryable: true },
      );
      const status = await this.json<{
        status: { code: number; description: string; details?: string[] };
      }>(statusResponse, "sprawdzania statusu uwierzytelnienia");
      if (status.status.code === 200) break;
      if (status.status.code !== 100) {
        throw authStatusError(status.status.code, status.status.details);
      }
      if (attempt === AUTH_POLL_ATTEMPTS - 1) {
        throw new KsefError(
          504,
          "ksef_auth_timeout",
          "Uwierzytelnienie w KSeF trwa zbyt długo. Spróbuj ponownie.",
        );
      }
      await this.sleep(AUTH_POLL_DELAY_MS);
    }

    const redeemResponse = await this.request("/auth/token/redeem", {
      method: "POST",
      body: "{}",
      accessToken: authenticationToken,
    });
    const redeemed = await this.json<{
      accessToken: { token: string; validUntil: string };
    }>(redeemResponse, "pobierania tokenu dostępowego KSeF");
    return redeemed.accessToken.token;
  }

  /** Purchase invoices (Subject2 = buyer) by PermanentStorage date. */
  async queryPurchaseInvoices(
    accessToken: string,
    days: number,
  ): Promise<{ invoices: InvoiceMetadata[]; truncated: boolean }> {
    const invoices: InvoiceMetadata[] = [];
    let pageOffset = 0;
    let truncated = false;
    for (let page = 0; page < 20; page += 1) {
      const query = buildMetadataQuery(days, this.now(), pageOffset);
      const response = await this.request(
        `/invoices/query/metadata?sortOrder=Asc&pageOffset=${pageOffset}&pageSize=100`,
        {
          method: "POST",
          body: JSON.stringify(query),
          accessToken,
          retryable: true, // pure read
        },
      );
      const data = await this.json<{
        hasMore: boolean;
        isTruncated: boolean;
        invoices: InvoiceMetadata[];
      }>(response, "pobierania listy faktur zakupowych");
      invoices.push(...data.invoices);
      truncated = truncated || data.isTruncated;
      if (!data.hasMore) break;
      pageOffset += 1;
    }
    return { invoices, truncated };
  }

  async downloadInvoiceXml(
    accessToken: string,
    ksefNumber: string,
  ): Promise<Uint8Array> {
    const response = await this.request(
      `/invoices/ksef/${encodeURIComponent(ksefNumber)}`,
      { method: "GET", accessToken, retryable: true },
    );
    if (!response.ok) {
      throw await this.toError(response, `pobierania faktury ${ksefNumber}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * Generate a collective identifier (identyfikator zbiorczy) in KSeF
   * for at least two invoices issued by one seller (art. 108g ustawy
   * o VAT; KSeF API: POST /collective-identifiers). The identifier is
   * assigned by KSeF — SALDO never computes one itself. Requires one
   * of the permissions: InvoiceRead, InvoiceWrite,
   * CollectiveIdentifierManage. Generation creates a record in KSeF,
   * so it is never blindly retried.
   */
  async generateCollectiveIdentifier(
    accessToken: string,
    invoices: readonly CollectiveIdentifierInvoice[],
  ): Promise<{ collectiveIdentifierNumber: string }> {
    const response = await this.request("/collective-identifiers", {
      method: "POST",
      body: JSON.stringify({ invoices }),
      accessToken,
    });
    return this.json<{ collectiveIdentifierNumber: string }>(
      response,
      "generowania identyfikatora zbiorczego",
    );
  }

  /**
   * Decode collective identifiers: the KSeF numbers of the invoices
   * composing them (KSeF API: POST /collective-identifiers/invoices),
   * so a package can verify that an identifier really covers exactly
   * the invoices being paid. Pure read — retryable.
   */
  async getCollectiveIdentifierInvoices(
    accessToken: string,
    collectiveIdentifierNumbers: readonly string[],
    pageSize = 100,
  ): Promise<CollectiveIdentifierInvoicesPage> {
    const response = await this.request(
      `/collective-identifiers/invoices?pageSize=${pageSize}`,
      {
        method: "POST",
        body: JSON.stringify({ collectiveIdentifierNumbers }),
        accessToken,
        retryable: true,
      },
    );
    return this.json<CollectiveIdentifierInvoicesPage>(
      response,
      "pobierania faktur identyfikatora zbiorczego",
    );
  }

  /**
   * Open an interactive session for FA(3) invoices. A fresh AES-256 key
   * and IV are generated per session; the key is encrypted with the MF
   * SymmetricKeyEncryption certificate (RSA-OAEP SHA-256). The returned
   * key/IV stay in memory only — invoices are encrypted with AES-256-CBC.
   */
  async openOnlineSession(accessToken: string): Promise<OnlineSession> {
    const certificate = await this.publicKeyCertificate(
      "SymmetricKeyEncryption",
    );
    const symmetricKey = randomBytes(32);
    const initializationVector = randomBytes(16);
    const publicKey = new X509Certificate(
      Buffer.from(certificate.certificate, "base64"),
    ).publicKey;
    const encryptedSymmetricKey = publicEncrypt(
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: "sha256",
      },
      symmetricKey,
    ).toString("base64");

    const response = await this.request("/sessions/online", {
      method: "POST",
      accessToken,
      body: JSON.stringify({
        formCode: { systemCode: "FA (3)", schemaVersion: "1-0E", value: "FA" },
        encryption: {
          encryptedSymmetricKey,
          initializationVector: initializationVector.toString("base64"),
          publicKeyId: certificate.publicKeyId,
        },
      }),
    });
    const opened = await this.json<{
      referenceNumber: string;
      validUntil?: string;
    }>(response, "otwierania sesji interaktywnej KSeF");
    return {
      referenceNumber: opened.referenceNumber,
      validUntil: opened.validUntil ?? null,
      symmetricKey,
      initializationVector,
    };
  }

  /**
   * Submit one encrypted invoice in an open session. Never retried: if
   * the network fails after submission the outcome is ambiguous and the
   * caller must reconcile by session/invoice reference, not resend.
   */
  async sendInvoice(
    accessToken: string,
    session: OnlineSession,
    invoiceXml: Uint8Array,
  ): Promise<{ invoiceReferenceNumber: string }> {
    const payload = encryptInvoiceForSession(
      invoiceXml,
      session.symmetricKey,
      session.initializationVector,
    );
    const response = await this.request(
      `/sessions/online/${encodeURIComponent(session.referenceNumber)}/invoices`,
      {
        method: "POST",
        accessToken,
        body: JSON.stringify({ ...payload, offlineMode: false }),
      },
    );
    const sent = await this.json<{ referenceNumber: string }>(
      response,
      "wysyłania faktury do KSeF",
    );
    return { invoiceReferenceNumber: sent.referenceNumber };
  }

  /** Close the session; KSeF then generates the collective session UPO. */
  async closeOnlineSession(
    accessToken: string,
    sessionReferenceNumber: string,
  ): Promise<void> {
    const response = await this.request(
      `/sessions/online/${encodeURIComponent(sessionReferenceNumber)}/close`,
      { method: "POST", accessToken, body: "{}" },
    );
    if (!response.ok) {
      throw await this.toError(response, "zamykania sesji interaktywnej KSeF");
    }
  }

  /** Status of one invoice inside a session (read; safe to poll). */
  async getInvoiceStatus(
    accessToken: string,
    sessionReferenceNumber: string,
    invoiceReferenceNumber: string,
  ): Promise<SessionInvoiceStatus> {
    const response = await this.request(
      `/sessions/${encodeURIComponent(sessionReferenceNumber)}/invoices/${encodeURIComponent(invoiceReferenceNumber)}`,
      { method: "GET", accessToken, retryable: true },
    );
    return this.json<SessionInvoiceStatus>(
      response,
      "sprawdzania statusu faktury w KSeF",
    );
  }

  /**
   * Download the per-invoice UPO XML. Available once the invoice is
   * accepted; KSeF answers 404 (21178) while it does not exist yet.
   */
  async downloadInvoiceUpo(
    accessToken: string,
    sessionReferenceNumber: string,
    invoiceReferenceNumber: string,
  ): Promise<Uint8Array> {
    const response = await this.request(
      `/sessions/${encodeURIComponent(sessionReferenceNumber)}/invoices/${encodeURIComponent(invoiceReferenceNumber)}/upo`,
      { method: "GET", accessToken, retryable: true },
    );
    if (!response.ok) {
      throw await this.toError(response, "pobierania UPO faktury");
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}

export interface OnlineSession {
  readonly referenceNumber: string;
  readonly validUntil: string | null;
  readonly symmetricKey: Buffer;
  readonly initializationVector: Buffer;
}

export interface SessionInvoiceStatus {
  readonly ordinalNumber: number;
  readonly invoiceNumber?: string | null;
  readonly ksefNumber?: string | null;
  readonly referenceNumber: string;
  readonly invoiceHash: string;
  readonly acquisitionDate?: string | null;
  readonly invoicingDate: string;
  readonly permanentStorageDate?: string | null;
  readonly upoDownloadUrl?: string | null;
  readonly status: {
    readonly code: number;
    readonly description: string;
    readonly details?: string[];
    readonly extensions?: Record<string, string>;
  };
}

export interface EncryptedInvoicePayload {
  readonly invoiceHash: string;
  readonly invoiceSize: number;
  readonly encryptedInvoiceHash: string;
  readonly encryptedInvoiceSize: number;
  readonly encryptedInvoiceContent: string;
}

/**
 * AES-256-CBC encryption of the invoice XML with the session key/IV,
 * plus the SHA-256 hashes and sizes KSeF requires in the send request.
 * Hashes are base64, per the official OpenAPI contract.
 */
export function encryptInvoiceForSession(
  invoiceXml: Uint8Array,
  symmetricKey: Buffer,
  initializationVector: Buffer,
): EncryptedInvoicePayload {
  if (symmetricKey.length !== 32) {
    throw new Error("KSeF session key must be 32 bytes (AES-256)");
  }
  if (initializationVector.length !== 16) {
    throw new Error("KSeF session IV must be 16 bytes");
  }
  const cipher = createCipheriv(
    "aes-256-cbc",
    symmetricKey,
    initializationVector,
  );
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(invoiceXml)),
    cipher.final(),
  ]);
  const sha256Base64 = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("base64");
  return {
    invoiceHash: sha256Base64(invoiceXml),
    invoiceSize: invoiceXml.length,
    encryptedInvoiceHash: sha256Base64(encrypted),
    encryptedInvoiceSize: encrypted.length,
    encryptedInvoiceContent: encrypted.toString("base64"),
  };
}

function authStatusError(code: number, details?: string[]): KsefError {
  const detail = details?.filter(Boolean).join(" ") ?? "";
  if (code === 450) {
    return new KsefError(
      401,
      "ksef_token_invalid",
      `Token KSeF został odrzucony (nieprawidłowy, unieważniony, nieaktywny albo z innego środowiska/kontekstu).${detail ? ` ${detail}` : ""}`,
    );
  }
  if (code === 415) {
    return new KsefError(
      403,
      "ksef_no_permissions",
      "Token KSeF nie ma przypisanych uprawnień. Nadaj mu uprawnienie odczytu faktur (InvoiceRead).",
    );
  }
  if (code === 480) {
    return new KsefError(
      403,
      "ksef_blocked",
      "Uwierzytelnienie w KSeF zostało zablokowane z powodu podejrzenia incydentu bezpieczeństwa. Skontaktuj się z Ministerstwem Finansów.",
    );
  }
  return new KsefError(
    502,
    "ksef_auth_failed",
    `Uwierzytelnienie w KSeF zakończyło się niepowodzeniem (kod ${code}).${detail ? ` ${detail}` : ""}`,
  );
}

/**
 * Metadata query for purchase invoices. The API caps the date range at
 * 100 days; SALDO caps the request earlier (see sync route). Incremental
 * sync uses PermanentStorage + Asc, per MF guidance.
 */
export function buildMetadataQuery(days: number, now: Date, _pageOffset = 0) {
  const to = now;
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return {
    subjectType: "Subject2",
    dateRange: {
      dateType: "PermanentStorage",
      from: from.toISOString(),
      to: to.toISOString(),
      restrictToPermanentStorageHwmDate: true,
    },
  } as const;
}

/** Split metadata into already-known (by KSeF number) and to-download. */
export function planSync(
  invoices: readonly InvoiceMetadata[],
  knownKsefNumbers: ReadonlySet<string>,
): { toDownload: InvoiceMetadata[]; duplicates: number } {
  const seen = new Set<string>();
  const toDownload: InvoiceMetadata[] = [];
  let duplicates = 0;
  for (const invoice of invoices) {
    if (knownKsefNumbers.has(invoice.ksefNumber) || seen.has(invoice.ksefNumber)) {
      duplicates += 1;
      continue;
    }
    seen.add(invoice.ksefNumber);
    toDownload.push(invoice);
  }
  return { toDownload, duplicates };
}
