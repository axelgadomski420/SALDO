/**
 * Klient HTTP AutoSignly (SALDO SIGN) — adapter Etapu D, część A.
 *
 * Kontrakt zweryfikowany 2026-12-14 w oficjalnej dokumentacji
 * (docs.16it.eu/docs/autosignly/integrations/api, OpenAPI
 * app.autosignly.eu/api/q/openapi): baza /api/publics/v1, nagłówki
 * X-API-KEY / X-API-SECRET, GET /credentials, POST /documents/signings
 * (multipart: file + request JSON), GET /documents/{id} z fileUrl.
 * API v1 nie ma endpointu anulowania ani przypomnienia — klient ich
 * nie udaje (patrz src/domain/sign-sms.ts).
 *
 * Sekrety nigdy nie trafiają do komunikatów błędów ani logów.
 */
import {
  AUTOSIGNLY_API_BASE_URL,
  SIGNATURE_LEVEL_TO_API,
  autosignlyConfigFromEnv,
  mapAutosignlyStatus,
  signatureVerificationMethod,
  type AutosignlyConfig,
  type EnvelopeStatus,
  type SignSmsEnv,
  type SignatureLevel,
} from "../../domain/sign-sms.ts";

type FetchFn = typeof fetch;

export class AutosignlyError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AutosignlyError";
    this.status = status;
    this.code = code;
  }
}

export interface AutosignlyClientConfig {
  // string | null, aby konfigurację domenową (AutosignlyConfig) dało się
  // przekazać wprost; konstruktor odrzuca brak kluczy jawnym błędem.
  readonly apiKey: string | null;
  readonly apiSecret: string | null;
  readonly webhookKey?: string | null;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly status?: string;
  readonly missing?: readonly string[];
}

export interface AutosignlySignerInput {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly country?: string;
  readonly phoneNumber?: string | null;
  readonly locale?: string;
  readonly order?: number;
}

export interface AutosignlyUploadInput {
  readonly pdf: Buffer;
  readonly documentName: string;
  readonly signers: readonly AutosignlySignerInput[];
  readonly level: SignatureLevel;
  readonly idempotencyKey?: string | null;
}

export interface AutosignlyUploadResult {
  readonly documentId: string;
  readonly status: EnvelopeStatus;
  readonly rawStatus: string | null;
  readonly raw: unknown;
}

export interface AutosignlyDocument {
  readonly documentId: string;
  readonly status: EnvelopeStatus;
  readonly rawStatus: string | null;
  readonly fileUrl: string | null;
  readonly raw: unknown;
}

/** Odpowiedź GET /credentials — kształt zależy od konta; zwracamy jak jest. */
export type AutosignlyCredentials = Record<string, unknown>;

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const asId = (value: unknown): string | null => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
};

/** Identyfikator dokumentu z odpowiedzi (root albo zagnieżdżone data/document). */
function extractDocumentId(payload: unknown): string | null {
  const root = asRecord(payload);
  const nested = asRecord(root.data ?? root.document ?? root.result);
  return (
    asId(root.documentId ?? root.document_id ?? root.id) ??
    asId(nested.documentId ?? nested.document_id ?? nested.id)
  );
}

function extractRawStatus(payload: unknown): string | null {
  const root = asRecord(payload);
  const nested = asRecord(root.data ?? root.document ?? root.result);
  return (
    asString(root.status ?? root.documentStatus ?? root.state) ??
    asString(nested.status ?? nested.documentStatus ?? nested.state)
  );
}

function extractFileUrl(payload: unknown): string | null {
  const root = asRecord(payload);
  const nested = asRecord(root.data ?? root.document ?? root.result);
  return (
    asString(root.fileUrl ?? root.downloadUrl ?? root.signedFileUrl ?? root.url) ??
    asString(
      nested.fileUrl ?? nested.downloadUrl ?? nested.signedFileUrl ?? nested.url,
    )
  );
}

export class AutosignlyClient {
  private readonly config: AutosignlyClientConfig & {
    readonly apiKey: string;
    readonly apiSecret: string;
  };
  private readonly fetchFn: FetchFn;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: AutosignlyClientConfig, fetchFn: FetchFn = fetch) {
    if (!config.apiKey || !config.apiSecret) {
      throw new AutosignlyError(
        503,
        "autosignly_not_configured",
        "AutoSignly nie jest skonfigurowane (AUTOSIGNLY_API_KEY / AUTOSIGNLY_API_SECRET).",
      );
    }
    this.config = { ...config, apiKey: config.apiKey, apiSecret: config.apiSecret };
    this.fetchFn = fetchFn;
    this.baseUrl = (config.baseUrl ?? AUTOSIGNLY_API_BASE_URL).replace(/\/$/, "");
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "X-API-KEY": this.config.apiKey,
      "X-API-SECRET": this.config.apiSecret,
      Accept: "application/json",
      ...extra,
    };
  }

  /** Usuwa ewentualne echo sekretów z komunikatu dostawcy. */
  private sanitize(text: string): string {
    let out = text;
    for (const secret of [
      this.config.apiKey,
      this.config.apiSecret,
      this.config.webhookKey ?? "",
    ]) {
      if (secret) out = out.split(secret).join("[redacted]");
    }
    return out.slice(0, 300);
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    init: { body?: BodyInit; headers?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: this.headers(init.headers),
        body: init.body,
        signal: AbortSignal.timeout(init.timeoutMs ?? this.timeoutMs),
      });
    } catch {
      throw new AutosignlyError(
        502,
        "autosignly_unreachable",
        "Nie udało się połączyć z AutoSignly. Spróbuj ponownie za chwilę.",
      );
    }
    const text = await response.text().catch(() => "");
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const root = asRecord(parsed);
      const providerCode =
        asString(root.code ?? root.errorCode ?? asRecord(root.error).code) ??
        `HTTP ${response.status}`;
      const providerMessage = asString(
        root.message ?? asRecord(root.error).message,
      );
      throw new AutosignlyError(
        response.status,
        "autosignly_provider_error",
        `AutoSignly odrzuciło żądanie (${this.sanitize(providerCode)})${
          providerMessage ? `: ${this.sanitize(providerMessage)}` : ""
        }.`,
      );
    }
    return parsed;
  }

  /** GET /credentials — weryfikacja kluczy i dane konta integracyjnego. */
  async credentials(): Promise<AutosignlyCredentials> {
    const payload = await this.request("GET", "/credentials");
    return asRecord(payload);
  }

  /**
   * POST /documents/signings — multipart: file (PDF) + request (JSON).
   * SES_SMS wysyłamy jako signatureType=AES + verificationMethod=SMS
   * (środkowy poziom; nie nazywamy go eIDAS AES — patrz domena).
   * Brak documentId w odpowiedzi = jawny błąd, nigdy udawany sukces.
   */
  async uploadAndSign(
    input: AutosignlyUploadInput,
  ): Promise<AutosignlyUploadResult> {
    if (!input.pdf || input.pdf.length === 0) {
      throw new AutosignlyError(400, "autosignly_validation", "Brak pliku PDF do podpisu.");
    }
    if (!input.documentName?.trim()) {
      throw new AutosignlyError(400, "autosignly_validation", "Brak nazwy dokumentu.");
    }
    if (input.signers.length === 0) {
      throw new AutosignlyError(
        400,
        "autosignly_validation",
        "Koperta podpisowa wymaga co najmniej jednego sygnatariusza.",
      );
    }
    for (const signer of input.signers) {
      if (!signer.firstName?.trim() || !signer.lastName?.trim() || !signer.email?.includes("@")) {
        throw new AutosignlyError(
          400,
          "autosignly_validation",
          "Sygnatariusz wymaga imienia, nazwiska i poprawnego adresu e-mail.",
        );
      }
      if (input.level === "SES_SMS" && !signer.phoneNumber?.trim()) {
        throw new AutosignlyError(
          400,
          "autosignly_validation",
          "Poziom SES_SMS wymaga numeru telefonu sygnatariusza do weryfikacji SMS.",
        );
      }
    }

    const verificationMethod = signatureVerificationMethod(input.level);
    const requestJson: Record<string, unknown> = {
      documentName: input.documentName.trim(),
      signatureType: SIGNATURE_LEVEL_TO_API[input.level],
      ...(verificationMethod ? { verificationMethod } : {}),
      signers: input.signers.map((signer, index) => ({
        firstName: signer.firstName.trim(),
        lastName: signer.lastName.trim(),
        email: signer.email.trim(),
        country: signer.country ?? "PL",
        ...(signer.phoneNumber ? { phoneNumber: signer.phoneNumber } : {}),
        locale: signer.locale ?? "pl",
        order: signer.order ?? index + 1,
      })),
    };

    const form = new FormData();
    const fileName = input.documentName.trim().toLowerCase().endsWith(".pdf")
      ? input.documentName.trim()
      : `${input.documentName.trim()}.pdf`;
    form.append(
      "file",
      new Blob([new Uint8Array(input.pdf)], { type: "application/pdf" }),
      fileName,
    );
    form.append("request", JSON.stringify(requestJson));

    const payload = await this.request("POST", "/documents/signings", {
      body: form,
      headers: input.idempotencyKey
        ? { "Idempotency-Key": input.idempotencyKey }
        : {},
      timeoutMs: Math.max(this.timeoutMs, 60_000),
    });
    const documentId = extractDocumentId(payload);
    if (!documentId) {
      throw new AutosignlyError(
        502,
        "autosignly_missing_document_id",
        "AutoSignly nie zwróciło identyfikatora dokumentu — wysyłki nie uznajemy za udaną.",
      );
    }
    const rawStatus = extractRawStatus(payload);
    return {
      documentId,
      status: mapAutosignlyStatus(rawStatus),
      rawStatus,
      raw: payload,
    };
  }

  /** GET /documents/{id} — status i fileUrl podpisanego dokumentu. */
  async getDocument(id: string): Promise<AutosignlyDocument> {
    const payload = await this.request(
      "GET",
      `/documents/${encodeURIComponent(id)}`,
    );
    const rawStatus = extractRawStatus(payload);
    return {
      documentId: extractDocumentId(payload) ?? id,
      status: mapAutosignlyStatus(rawStatus),
      rawStatus,
      fileUrl: extractFileUrl(payload),
      raw: payload,
    };
  }

  /**
   * Pobranie podpisanego PDF: fileUrl z getDocument, wyłącznie https.
   * Nagłówki API wysyłamy tylko, gdy fileUrl jest na hoście API —
   * sekret nie wędruje na obce hosty (np. presigned storage).
   */
  async downloadDocument(id: string): Promise<Buffer> {
    const document = await this.getDocument(id);
    if (!document.fileUrl) {
      throw new AutosignlyError(
        502,
        "autosignly_missing_file_url",
        "AutoSignly nie zwróciło adresu pliku dokumentu (fileUrl).",
      );
    }
    let url: URL;
    try {
      url = new URL(document.fileUrl);
    } catch {
      throw new AutosignlyError(
        502,
        "autosignly_invalid_file_url",
        "AutoSignly zwróciło nieprawidłowy adres pliku dokumentu.",
      );
    }
    if (url.protocol !== "https:") {
      throw new AutosignlyError(
        502,
        "autosignly_invalid_file_url",
        "Adres pliku dokumentu AutoSignly nie jest adresem https — odmawiamy pobrania.",
      );
    }
    const sameHost = url.host === new URL(this.baseUrl).host;
    let response: Response;
    try {
      response = await this.fetchFn(url.toString(), {
        method: "GET",
        headers: sameHost ? this.headers() : { Accept: "application/pdf" },
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 60_000)),
      });
    } catch {
      throw new AutosignlyError(
        502,
        "autosignly_unreachable",
        "Nie udało się pobrać podpisanego dokumentu z AutoSignly.",
      );
    }
    if (!response.ok) {
      throw new AutosignlyError(
        response.status,
        "autosignly_provider_error",
        `Pobranie podpisanego dokumentu nie powiodło się (HTTP ${response.status}).`,
      );
    }
    return Buffer.from(await response.arrayBuffer());
  }
}

/** Klient z konfiguracji domenowej; null przy not_configured (jawny stan). */
export function autosignlyClientFromConfig(
  config: AutosignlyConfig,
  fetchFn: FetchFn = fetch,
): AutosignlyClient | null {
  if (config.status !== "configured") return null;
  return new AutosignlyClient(
    {
      apiKey: config.apiKey,
      apiSecret: config.apiSecret,
      webhookKey: config.webhookKey,
      baseUrl: config.baseUrl,
    },
    fetchFn,
  );
}

export function autosignlyClientFromEnv(
  env: SignSmsEnv = process.env,
  fetchFn: FetchFn = fetch,
): AutosignlyClient | null {
  return autosignlyClientFromConfig(autosignlyConfigFromEnv(env), fetchFn);
}
