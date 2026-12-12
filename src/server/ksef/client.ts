import { X509Certificate, constants, publicEncrypt } from "node:crypto";

/**
 * KSeF 2.0 API client (Ministerstwo Finansów / CIRF).
 * Contract verified 2026-12-12 against the official OpenAPI specification
 * (API 2.11.0) — see docs/KSEF.md for sources. Only the read path is
 * implemented here: token authentication, purchase-invoice metadata query
 * and invoice XML download. Invoice sending and UPO are a later increment.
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
  readonly seller?: { readonly nip: string; readonly name?: string | null };
  readonly invoiceHash?: string;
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
      502,
      "ksef_error",
      `KSeF zwrócił błąd ${response.status} podczas operacji: ${action}.${detail ? ` ${detail}` : ""}`,
    );
  }

  private async tokenEncryptionCertificate(): Promise<PublicKeyCertificate> {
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
          cert.usage.includes("KsefTokenEncryption") &&
          Date.parse(cert.validFrom) <= now &&
          Date.parse(cert.validTo) >= now,
      )
      .sort((a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom));
    const certificate = usable[0];
    if (!certificate) {
      throw new KsefError(
        502,
        "ksef_no_certificate",
        "KSeF nie udostępnił ważnego certyfikatu do szyfrowania tokenu.",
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

    const certificate = await this.tokenEncryptionCertificate();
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
