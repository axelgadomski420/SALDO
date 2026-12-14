/**
 * Klient HTTP JustSend (SMS) — adapter Etapu D, część A.
 *
 * Kontrakt zweryfikowany 2026-12-14 w oficjalnej dokumentacji REST API 3.0
 * (justsend.pl/api-docs/download/v3): baza https://justsend.io/api,
 * nagłówek App-Key, POST /sender/singlemessage/send
 * {sender, msisdn, bulkVariant: ECO/FULL/PRO, content},
 * GET /sender/singlemessage/{id}, GET /health.
 * Warianty SALDO BASIC/UNIQUE/DYNAMIC mapują na ECO/FULL/PRO
 * (src/domain/sign-sms.ts). Brak identyfikatora wiadomości w odpowiedzi
 * to jawny błąd — nigdy sukces bez id.
 *
 * Klucz API nigdy nie trafia do komunikatów błędów ani logów.
 */
import {
  JUSTSEND_API_BASE_URL,
  SMS_VARIANT_TO_API,
  justsendConfigFromEnv,
  normalizeMsisdn,
  type JustsendConfig,
  type SignSmsEnv,
  type SmsVariant,
} from "../../domain/sign-sms.ts";

type FetchFn = typeof fetch;

export class JustsendError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "JustsendError";
    this.status = status;
    this.code = code;
  }
}

/** Alias z wielkim S dla wygody integracji. */
export { JustsendError as JustSendError };

export interface JustsendClientConfig {
  // string | null, aby konfigurację domenową (JustsendConfig) dało się
  // przekazać wprost; konstruktor odrzuca brak klucza jawnym błędem.
  readonly appKey: string | null;
  readonly sender?: string | null;
  readonly variant?: SmsVariant;
  readonly webhookSecret?: string | null;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly status?: string;
  readonly missing?: readonly string[];
}

export interface JustsendSendInput {
  readonly msisdn: string;
  readonly content: string;
  readonly sender?: string | null;
  readonly variant?: SmsVariant;
}

export interface JustsendSendResult {
  readonly providerMessageId: string;
  readonly raw: unknown;
}

export interface JustsendMessage {
  readonly providerMessageId: string;
  readonly raw: unknown;
}

export interface JustsendHealth {
  readonly ok: boolean;
  readonly status: number;
  readonly raw: unknown;
}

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

/** Identyfikator wiadomości z odpowiedzi (id/uuid, też zagnieżdżone). */
function extractMessageId(payload: unknown): string | null {
  const root = asRecord(payload);
  const nested = asRecord(root.data ?? root.result ?? root.message);
  return (
    asId(root.uuid ?? root.id ?? root.messageId) ??
    asId(nested.uuid ?? nested.id ?? nested.messageId)
  );
}

export class JustsendClient {
  private readonly config: JustsendClientConfig & { readonly appKey: string };
  private readonly fetchFn: FetchFn;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: JustsendClientConfig, fetchFn: FetchFn = fetch) {
    if (!config.appKey) {
      throw new JustsendError(
        503,
        "justsend_not_configured",
        "JustSend nie jest skonfigurowane (JUSTSEND_APP_KEY).",
      );
    }
    this.config = { ...config, appKey: config.appKey };
    this.fetchFn = fetchFn;
    this.baseUrl = (config.baseUrl ?? JUSTSEND_API_BASE_URL).replace(/\/$/, "");
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  private sanitize(text: string): string {
    const out = this.config.appKey
      ? text.split(this.config.appKey).join("[redacted]")
      : text;
    return out.slice(0, 300);
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ status: number; payload: unknown }> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: {
          "App-Key": this.config.appKey,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new JustsendError(
        502,
        "justsend_unreachable",
        "Nie udało się połączyć z JustSend. Spróbuj ponownie za chwilę.",
      );
    }
    const text = await response.text().catch(() => "");
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = null;
      }
    }
    return { status: response.status, payload };
  }

  private async requestOk(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    const { status, payload } = await this.request(method, path, body);
    if (status < 200 || status >= 300) {
      const root = asRecord(payload);
      const providerCode =
        asString(root.code ?? root.errorCode ?? asRecord(root.error).code) ??
        `HTTP ${status}`;
      const providerMessage = asString(
        root.message ?? root.errorMessage ?? asRecord(root.error).message,
      );
      throw new JustsendError(
        status,
        "justsend_provider_error",
        `JustSend odrzucił żądanie (${this.sanitize(providerCode)})${
          providerMessage ? `: ${this.sanitize(providerMessage)}` : ""
        }.`,
      );
    }
    return payload;
  }

  /**
   * POST /sender/singlemessage/send. Numer normalizujemy do MSISDN
   * (48 + 9 cyfr); nieprawidłowy numer/treść/nadawca = błąd walidacji
   * przed wysyłką. Odpowiedź bez id/uuid = błąd jawny.
   */
  async sendSms(input: JustsendSendInput): Promise<JustsendSendResult> {
    const msisdn = normalizeMsisdn(input.msisdn);
    if (!msisdn) {
      throw new JustsendError(
        400,
        "justsend_validation",
        "Nieprawidłowy polski numer telefonu odbiorcy SMS.",
      );
    }
    const content = input.content?.trim();
    if (!content) {
      throw new JustsendError(400, "justsend_validation", "Pusta treść SMS.");
    }
    const sender = (input.sender ?? this.config.sender)?.trim();
    if (!sender) {
      throw new JustsendError(
        400,
        "justsend_validation",
        "Brak nadawcy SMS (JUSTSEND_SENDER).",
      );
    }
    const variant = input.variant ?? this.config.variant ?? "DYNAMIC";
    const payload = await this.requestOk("POST", "/sender/singlemessage/send", {
      sender,
      msisdn,
      bulkVariant: SMS_VARIANT_TO_API[variant],
      content,
    });
    const providerMessageId = extractMessageId(payload);
    if (!providerMessageId) {
      throw new JustsendError(
        502,
        "justsend_missing_message_id",
        "JustSend nie zwrócił identyfikatora wiadomości — wysyłki nie uznajemy za udaną.",
      );
    }
    return { providerMessageId, raw: payload };
  }

  /** GET /sender/singlemessage/{id} — status pojedynczej wiadomości. */
  async getMessage(id: string): Promise<JustsendMessage> {
    const payload = await this.requestOk(
      "GET",
      `/sender/singlemessage/${encodeURIComponent(id)}`,
    );
    return { providerMessageId: extractMessageId(payload) ?? id, raw: payload };
  }

  /** GET /health — nigdy nie rzuca; ok=false przy błędzie HTTP/sieci. */
  async health(): Promise<JustsendHealth> {
    try {
      const { status, payload } = await this.request("GET", "/health");
      return { ok: status >= 200 && status < 300, status, raw: payload };
    } catch {
      return { ok: false, status: 0, raw: null };
    }
  }
}

/** Klient z konfiguracji domenowej; null przy not_configured (jawny stan). */
export function justsendClientFromConfig(
  config: JustsendConfig,
  fetchFn: FetchFn = fetch,
): JustsendClient | null {
  if (config.status !== "configured") return null;
  return new JustsendClient(
    {
      appKey: config.appKey,
      sender: config.sender,
      variant: config.variant,
      baseUrl: config.baseUrl,
    },
    fetchFn,
  );
}

export function justsendClientFromEnv(
  env: SignSmsEnv = process.env,
  fetchFn: FetchFn = fetch,
): JustsendClient | null {
  return justsendClientFromConfig(justsendConfigFromEnv(env), fetchFn);
}
