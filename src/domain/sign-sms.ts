/**
 * SALDO SIGN + SMS domain (Etap D, część A) — czysta logika, bez DB i HTTP.
 *
 * Dostawcy wybrani przez właściciela: AutoSignly (podpisy elektroniczne,
 * za SALDO SIGN) i JustSend (SMS; Twilio nie jest domyślny).
 *
 * Źródła oficjalne zweryfikowane 2026-12-14:
 * - docs.16it.eu/docs/autosignly/integrations/api (+ /webhooks),
 *   OpenAPI app.autosignly.eu/api/q/openapi, cennik autosignly.eu,
 * - justsend.pl/api-docs/download/v3 (REST API 3.0: singlemessage,
 *   postback sekcja 11), cennik justsend.pl (BASIC/UNIQUE/DYNAMIC).
 *
 * Zasady uczciwości:
 * - Środkowy poziom AutoSignly nazywamy SES_SMS. API przyjmuje dla niego
 *   signatureType=AES + verificationMethod=SMS, ale bez pisemnego
 *   potwierdzenia dostawcy NIE jest to zaawansowany podpis elektroniczny
 *   w rozumieniu eIDAS (AES) i tak go nie prezentujemy użytkownikowi.
 * - API AutoSignly v1 NIE ma endpointu anulowania ani przypomnienia
 *   (ścieżki OpenAPI) — anulowanie istnieje tylko po stronie dostawcy
 *   (webhook DOCUMENT_CANCELLED / DOCUMENT_RESTORED); SALDO nie udaje,
 *   że potrafi anulować wysłaną kopertę przez API.
 * - Dokumentacja postbacków JustSend nie opisuje podpisu HMAC, więc
 *   autentyczność postbacku opieramy na własnym sekrecie operatora
 *   (JUSTSEND_WEBHOOK_SECRET w URL/nagłówku), nie na rzekomym podpisie.
 * - Ceny poniżej to ceny NETTO dostawców w groszach na dzień weryfikacji;
 *   koszt dla SALDO, nie cena dla klienta. Brak konfiguracji = jawny
 *   status not_configured, nigdy atrapa wysyłki.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGN_SMS_PRICING_VERIFIED_AT = "2026-12-14";

/* ------------------------------ podpisy ------------------------------ */

/**
 * Poziom podpisu w SALDO. SES_SMS mapuje na API AutoSignly AES+SMS
 * (signatureType=AES, verificationMethod=SMS) — patrz uwaga w nagłówku:
 * to nie jest eIDAS AES bez pisemnego potwierdzenia dostawcy.
 */
export type SignatureLevel = "SES" | "SES_SMS" | "QES";

export const SIGNATURE_LEVELS: readonly SignatureLevel[] = [
  "SES",
  "SES_SMS",
  "QES",
];

export const SIGNATURE_LEVEL_TO_API: Record<SignatureLevel, "SES" | "AES" | "QES"> = {
  SES: "SES",
  SES_SMS: "AES",
  QES: "QES",
};

/** Metoda weryfikacji tożsamości dla poziomu; null = brak dodatkowej. */
export function signatureVerificationMethod(
  level: SignatureLevel,
): "SMS" | null {
  return level === "SES_SMS" ? "SMS" : null;
}

export function isSignatureLevel(value: unknown): value is SignatureLevel {
  return value === "SES" || value === "SES_SMS" || value === "QES";
}

/** Status koperty podpisowej w SALDO (znormalizowany ze statusów API). */
export type EnvelopeStatus =
  | "prepared"
  | "sent"
  | "in_progress"
  | "signed"
  | "cancelled"
  | "error"
  | "needs_attention"
  | "unknown";

/**
 * Cennik AutoSignly netto w groszach (zweryfikowany 2026-12-14).
 * Progi wolumenowe miesięczne: do 100 / do 300 / powyżej 300 podpisów.
 * SES ma dwa progi (30 gr do 100/mies., potem 25 gr). SMS weryfikacyjny
 * dla SES_SMS kosztuje od 18 gr netto — liczymy dolną granicę jawnie.
 */
export const AUTOSIGNLY_PRICING_MINOR = {
  SES: { upTo100: 30, above100: 25 },
  SES_SMS: { upTo100: 70, upTo300: 65, above300: 60 },
  QES: { upTo100: 199, upTo300: 149, above300: 99 },
  smsVerificationFrom: 18,
} as const;

/**
 * Koszt netto jednego podpisu w groszach przy danym wolumenie miesięcznym
 * (monthlyCount = liczba podpisów tego poziomu w miesiącu łącznie z tym;
 * 0 traktujemy jak pierwszy podpis). smsVerification: true = jeden SMS
 * weryfikacyjny (tylko SES_SMS), liczba = tyle SMS-ów weryfikacyjnych.
 */
export function signatureCostMinor(
  level: SignatureLevel,
  monthlyCount: number,
  smsVerification?: boolean | number,
): number {
  if (!Number.isFinite(monthlyCount) || monthlyCount < 0) {
    throw new RangeError("monthlyCount musi być liczbą >= 0");
  }
  const count = Math.max(1, monthlyCount);
  let base: number;
  if (level === "SES") {
    const p = AUTOSIGNLY_PRICING_MINOR.SES;
    base = count <= 100 ? p.upTo100 : p.above100;
  } else {
    const p = AUTOSIGNLY_PRICING_MINOR[level];
    base = count <= 100 ? p.upTo100 : count <= 300 ? p.upTo300 : p.above300;
  }
  if (level !== "SES_SMS" || !smsVerification) return base;
  const smsCount =
    smsVerification === true ? 1 : Math.max(0, Math.floor(smsVerification));
  return base + smsCount * AUTOSIGNLY_PRICING_MINOR.smsVerificationFrom;
}

/** Mapowanie statusu dokumentu AutoSignly na status koperty SALDO. */
export function mapAutosignlyStatus(
  status: string | null | undefined,
): EnvelopeStatus {
  if (!status) return "unknown";
  const s = status.trim().toUpperCase();
  switch (s) {
    case "GENERATED":
    case "SIGNERS_ASSIGNED":
      return "prepared";
    case "WAITING_FOR_SIGNATURE":
      return "sent";
    case "SIGNING_IN_PROGRESS":
    case "PARTIALLY_SIGNED":
    case "AWAITING_FINAL_USB_SIGN":
    // Finalizacja USB do ponowienia to wciąż trwający proces, nie błąd.
    case "NEED_RETRY_USB_FINALIZE":
      return "in_progress";
    case "SIGNED":
      return "signed";
    case "CANCELLED":
    case "CANCELLED_REMOVABLE":
      return "cancelled";
    default:
      break;
  }
  // USB*_FAILED i inne *_FAILED: operacja się nie powiodła — błąd.
  if (s.endsWith("_FAILED") || s === "FAILED" || s === "ERROR") return "error";
  // Pozostałe NEED_RETRY*: wymagają interwencji, ale nie są porażką.
  if (s.startsWith("NEED_RETRY")) return "needs_attention";
  return "unknown";
}

/* --------------------------- webhook AutoSignly --------------------------- */

export const AUTOSIGNLY_WEBHOOK_TOLERANCE_SECONDS = 300;

export type AutosignlyEventType =
  | "DOCUMENT_SIGNED"
  | "DOCUMENT_ALL_SIGNATURES_DONE"
  | "DOCUMENT_CANCELLED"
  | "DOCUMENT_RESTORED";

export const AUTOSIGNLY_EVENT_TYPES: readonly AutosignlyEventType[] = [
  "DOCUMENT_SIGNED",
  "DOCUMENT_ALL_SIGNATURES_DONE",
  "DOCUMENT_CANCELLED",
  "DOCUMENT_RESTORED",
];

export interface AutosignlyWebhookEvent {
  readonly eventId: string | null;
  readonly eventType: AutosignlyEventType;
  readonly documentId: string | null;
  readonly signerId: string | null;
  readonly email: string | null;
  readonly cancellationReason: string | null;
  readonly cancelledAt: string | null;
  readonly restoredAt: string | null;
  readonly companyApiId: string | null;
}

/**
 * Weryfikacja podpisu webhooka AutoSignly: HMAC-SHA256 (hex) z
 * `${timestamp}.${rawBody}` kluczem webhookKey. Nagłówek podpisu ma
 * format v1=<hex>; przy rotacji klucza może zawierać kilka wartości
 * rozdzielonych przecinkami — wystarczy, że jedna pasuje. Znacznik czasu
 * (sekundy Unix) musi mieścić się w tolerancji 300 s. Porównanie
 * stałoczasowe. Brak klucza/nagłówków = false, nigdy wyjątek.
 */
export function verifyAutosignlyWebhook(
  rawBody: string,
  timestampHeader: string | null | undefined,
  signatureHeader: string | null | undefined,
  webhookKey: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!webhookKey || !timestampHeader || !signatureHeader) return false;
  const timestampRaw = timestampHeader.trim();
  if (!/^\d+$/.test(timestampRaw)) return false;
  let timestamp = Number(timestampRaw);
  // Tolerujemy znacznik w milisekundach, choć dokumentacja mówi o sekundach.
  if (timestamp > 1e12) timestamp = Math.floor(timestamp / 1000);
  if (Math.abs(nowSeconds - timestamp) > AUTOSIGNLY_WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }
  const expected = createHmac("sha256", webhookKey)
    .update(`${timestampRaw}.${rawBody}`, "utf8")
    .digest();
  for (const part of signatureHeader.split(",")) {
    const candidate = part.trim().replace(/^v1=/i, "");
    if (!/^[0-9a-fA-F]{64}$/.test(candidate)) continue;
    const given = Buffer.from(candidate, "hex");
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return true;
    }
  }
  return false;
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

/**
 * Parsowanie payloadu webhooka AutoSignly. Nieznany eventType (albo brak)
 * = null — zdarzenia spoza kontraktu nie udajemy, że rozumiemy.
 */
export function parseAutosignlyWebhook(
  json: unknown,
): AutosignlyWebhookEvent | null {
  const root = asRecord(json);
  // Payload bywa zagnieżdżony w data/payload — tolerancyjnie, bez zgadywania.
  const nested = asRecord(root.data ?? root.payload);
  const src = Object.keys(nested).length > 0 ? { ...root, ...nested } : root;
  const eventType = asString(src.eventType ?? src.event_type ?? src.type);
  if (
    !eventType ||
    !(AUTOSIGNLY_EVENT_TYPES as readonly string[]).includes(eventType)
  ) {
    return null;
  }
  return {
    eventId: asId(src.eventId ?? src.event_id ?? src.id),
    eventType: eventType as AutosignlyEventType,
    documentId: asId(src.documentId ?? src.document_id),
    signerId: asId(src.signerId ?? src.signer_id),
    email: asString(src.email ?? src.signerEmail),
    cancellationReason: asString(
      src.cancellationReason ?? src.cancellation_reason,
    ),
    cancelledAt: asString(src.cancelledAt ?? src.cancelled_at),
    restoredAt: asString(src.restoredAt ?? src.restored_at),
    companyApiId: asId(src.companyApiId ?? src.company_api_id),
  };
}

/* --------------------------------- SMS --------------------------------- */

/** Wariant SMS w SALDO; mapowanie na bulkVariant API JustSend. */
export type SmsVariant = "BASIC" | "UNIQUE" | "DYNAMIC";

export const SMS_VARIANTS: readonly SmsVariant[] = [
  "BASIC",
  "UNIQUE",
  "DYNAMIC",
];

export const SMS_VARIANT_TO_API: Record<SmsVariant, "ECO" | "FULL" | "PRO"> = {
  BASIC: "ECO",
  UNIQUE: "FULL",
  DYNAMIC: "PRO",
};

export function isSmsVariant(value: unknown): value is SmsVariant {
  return value === "BASIC" || value === "UNIQUE" || value === "DYNAMIC";
}

/** Cennik JustSend netto w groszach za segment (zweryfikowany 2026-12-14). */
export const JUSTSEND_SMS_PRICE_MINOR: Record<SmsVariant, number> = {
  BASIC: 7,
  UNIQUE: 8,
  DYNAMIC: 9,
};

/**
 * Alfabet GSM 03.38 (podstawowy). Polskie znaki diakrytyczne (ą ć ę ł ń ó
 * ś ź ż) NIE należą do GSM-7 — ich obecność wymusza kodowanie Unicode.
 */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
/** Znaki rozszerzone GSM-7 zajmują 2 septety (escape + znak). */
const GSM7_EXTENDED = new Set("^{}\\[~]|€\f");

export type SmsEncoding = "GSM7" | "UNICODE";

export function smsEncoding(content: string): SmsEncoding {
  for (const ch of content) {
    if (!GSM7_BASIC.has(ch) && !GSM7_EXTENDED.has(ch)) return "UNICODE";
  }
  return "GSM7";
}

/** Długość treści w jednostkach kodowania (septety GSM-7 / jednostki UTF-16). */
export function smsContentUnits(content: string): number {
  if (smsEncoding(content) === "UNICODE") return content.length;
  let units = 0;
  for (const ch of content) units += GSM7_EXTENDED.has(ch) ? 2 : 1;
  return units;
}

/**
 * Liczba segmentów SMS: GSM-7 160 znaków w jednym, potem 153/segment;
 * Unicode 70, potem 67/segment. Pusta treść = 0 segmentów.
 */
export function smsSegments(content: string): number {
  if (!content) return 0;
  const units = smsContentUnits(content);
  if (smsEncoding(content) === "GSM7") {
    return units <= 160 ? 1 : Math.ceil(units / 153);
  }
  return units <= 70 ? 1 : Math.ceil(units / 67);
}

export interface SmsSegmentInfo {
  readonly encoding: SmsEncoding;
  readonly units: number;
  readonly segments: number;
}

export function smsSegmentInfo(content: string): SmsSegmentInfo {
  return {
    encoding: smsEncoding(content),
    units: smsContentUnits(content),
    segments: smsSegments(content),
  };
}

/** Koszt netto SMS-a w groszach: segmenty × cena wariantu. */
export function smsCostMinor(variant: SmsVariant, content: string): number {
  return smsSegments(content) * JUSTSEND_SMS_PRICE_MINOR[variant];
}

/**
 * Normalizacja polskiego numeru do formatu MSISDN JustSend: 48 + 9 cyfr.
 * Akceptuje 9 cyfr, 48…, +48…, 0048…, ze spacjami/myślnikami/nawiasami.
 * Inny kraj, zła długość albo numer zaczynający się od 0 = null.
 */
export function normalizeMsisdn(input: string | null | undefined): string | null {
  if (!input) return null;
  let digits = input.replace(/[\s\-().]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.startsWith("0048")) digits = digits.slice(2);
  if (digits.length === 9) digits = `48${digits}`;
  if (digits.length !== 11 || !digits.startsWith("48")) return null;
  const national = digits.slice(2);
  if (national.startsWith("0")) return null;
  return digits;
}

/* --------------------------- postback JustSend --------------------------- */

export type JustsendPostbackKind = "send_status" | "delivery_status" | "incoming";

export type SmsDeliveryStatus =
  | "sent"
  | "delivered"
  | "undelivered"
  | "expired"
  | "rejected"
  | "failed"
  | "incoming"
  | "unknown";

export interface JustsendPostback {
  readonly kind: JustsendPostbackKind;
  readonly providerMessageId: string | null;
  readonly msisdn: string | null;
  readonly status: SmsDeliveryStatus;
  /** Surowy status dostawcy (bulkStatus/deliveryStatus), do audytu. */
  readonly rawStatus: string | null;
  /** Czas doręczenia w ms (epoch), jeśli dostawca go podał. */
  readonly deliveryTimeMs: number | null;
  readonly operator: string | null;
  /** Treść wiadomości przychodzącej (tylko kind=incoming). */
  readonly message: string | null;
  /** Prefiks wiadomości przychodzącej (tylko kind=incoming). */
  readonly prefix: string | null;
}

function normalizeDeliveryStatus(raw: string | null): SmsDeliveryStatus {
  if (!raw) return "unknown";
  const s = raw.trim().toUpperCase();
  // UNDELIVERED zawiera DELIVERED — kolejność ma znaczenie.
  if (s.includes("UNDELIVERED") || s.includes("NOT_DELIVERED")) return "undelivered";
  if (s.includes("DELIVERED")) return "delivered";
  if (s.includes("EXPIRED")) return "expired";
  if (s.includes("REJECTED")) return "rejected";
  if (s.includes("FAILED") || s.includes("ERROR")) return "failed";
  if (
    s.includes("SENT") ||
    s.includes("ACCEPTED") ||
    s.includes("QUEUED") ||
    s.includes("PENDING") ||
    s.includes("SENDING")
  ) {
    return "sent";
  }
  return "unknown";
}

function parseDeliveryTimeMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    if (value >= 1e12) return Math.floor(value); // epoch ms
    if (value >= 1e9) return Math.floor(value * 1000); // epoch s
    return Math.floor(value); // już milisekundy
  }
  if (typeof value === "string" && value.trim()) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && /^\d+(\.\d+)?$/.test(value.trim())) {
      return parseDeliveryTimeMs(asNumber);
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * Parsowanie postbacku JustSend (REST API 3.0, sekcja 11): send_status
 * (bulkStatus), delivery_status (deliveryStatus MESSAGE_DELIVERED /
 * UNDELIVERED / EXPIRED / REJECTED) oraz incoming (message/prefix).
 * Nierozpoznawalny payload = null.
 */
export function parseJustsendPostback(json: unknown): JustsendPostback | null {
  const src = asRecord(json);
  if (Object.keys(src).length === 0) return null;

  const declared = asString(src.type ?? src.kind ?? src.eventType)
    ?.toLowerCase()
    .replace(/[-\s]/g, "_");
  const bulkStatus = asString(src.bulkStatus ?? src.bulk_status);
  const deliveryStatus = asString(src.deliveryStatus ?? src.delivery_status);
  const message = asString(src.message ?? src.content ?? src.text);
  const prefix = asString(src.prefix);

  let kind: JustsendPostbackKind | null = null;
  if (
    declared === "send_status" ||
    declared === "delivery_status" ||
    declared === "incoming"
  ) {
    kind = declared;
  } else if (deliveryStatus) {
    kind = "delivery_status";
  } else if (bulkStatus) {
    kind = "send_status";
  } else if (message && (prefix || src.from !== undefined)) {
    kind = "incoming";
  }
  if (!kind) return null;

  const rawStatus =
    kind === "delivery_status"
      ? deliveryStatus
      : kind === "send_status"
        ? bulkStatus
        : null;
  const msisdnRaw = asString(
    src.msisdn ?? src.phone ?? src.from ?? src.number ?? src.sender,
  );
  return {
    kind,
    providerMessageId: asId(src.uuid ?? src.id ?? src.messageId),
    msisdn: normalizeMsisdn(msisdnRaw) ?? msisdnRaw,
    status: kind === "incoming" ? "incoming" : normalizeDeliveryStatus(rawStatus),
    rawStatus,
    deliveryTimeMs: parseDeliveryTimeMs(
      src.deliveryTime ?? src.delivery_time ?? src.deliveredAt,
    ),
    operator: asString(src.operator ?? src.network),
    message: kind === "incoming" ? message : null,
    prefix: kind === "incoming" ? prefix : null,
  };
}

/* ------------------------------ szablony SMS ------------------------------ */

export type SmsTemplateKind = "deadline" | "critical" | "signing";
export type SmsLocale = "pl" | "en";

export interface SmsTemplateVars {
  readonly title?: string | null;
  readonly date?: string | null;
  readonly days?: number | string | null;
  readonly amount?: string | null;
  readonly documentName?: string | null;
  readonly url?: string | null;
  readonly [key: string]: string | number | null | undefined;
}

export interface SmsTemplateResult {
  readonly content: string;
  readonly segments: number;
  readonly encoding: SmsEncoding;
  /** true, gdy treść przycięto do limitu segmentów (jawnie, z „...”). */
  readonly truncated: boolean;
  readonly maxSegments: number;
}

/** Limit segmentów szablonu alertowego — koszt ma być przewidywalny. */
export const SMS_TEMPLATE_MAX_SEGMENTS = 2;

function normalizeSmsLocale(locale: string | null | undefined): SmsLocale {
  return locale?.toLowerCase().startsWith("en") ? "en" : "pl";
}

/**
 * Krótkie szablony SMS PL/EN. Wersja polska celowo bez znaków
 * diakrytycznych (GSM-7 = 160 znaków/segment zamiast 70 w Unicode);
 * zmienne użytkownika mogą wymusić Unicode — wtedy limit segmentów
 * liczony jest dla Unicode. Przycięcie do SMS_TEMPLATE_MAX_SEGMENTS
 * jest jawne (truncated=true, końcówka „...”).
 */
export function smsTemplate(
  kind: SmsTemplateKind,
  locale: string | null | undefined,
  vars: SmsTemplateVars = {},
): SmsTemplateResult {
  const loc = normalizeSmsLocale(locale);
  const title = asString(vars.title ?? vars.documentName);
  const date = asString(vars.date);
  const amount = asString(vars.amount);
  const url = asString(vars.url);
  const days =
    vars.days === null || vars.days === undefined || vars.days === ""
      ? null
      : String(vars.days);

  let content: string;
  if (loc === "pl") {
    if (kind === "deadline") {
      content = `SALDO: zbliza sie termin${title ? `: ${title}` : ""}${
        date ? ` (${date})` : ""
      }${days ? `, za ${days} dni` : ""}. Zaloguj sie do SALDO.`;
    } else if (kind === "critical") {
      content = `SALDO PILNE: ${title ?? "wymagana Twoja decyzja"}${
        date ? `, termin ${date}` : ""
      }${amount ? `, kwota ${amount}` : ""}. Zaloguj sie do SALDO.`;
    } else {
      content = `SALDO: dokument do podpisu${title ? `: ${title}` : ""}.${
        url ? ` Podpisz: ${url}` : " Zaloguj sie do SALDO, aby podpisac."
      }`;
    }
  } else {
    if (kind === "deadline") {
      content = `SALDO: deadline approaching${title ? `: ${title}` : ""}${
        date ? ` (${date})` : ""
      }${days ? `, in ${days} days` : ""}. Sign in to SALDO.`;
    } else if (kind === "critical") {
      content = `SALDO URGENT: ${title ?? "your decision is required"}${
        date ? `, due ${date}` : ""
      }${amount ? `, amount ${amount}` : ""}. Sign in to SALDO.`;
    } else {
      content = `SALDO: document awaiting your signature${
        title ? `: ${title}` : ""
      }.${url ? ` Sign: ${url}` : " Sign in to SALDO to sign."}`;
    }
  }

  let truncated = false;
  if (smsSegments(content) > SMS_TEMPLATE_MAX_SEGMENTS) {
    truncated = true;
    let cut = content;
    while (cut.length > 0 && smsSegments(`${cut}...`) > SMS_TEMPLATE_MAX_SEGMENTS) {
      cut = cut.slice(0, -1);
    }
    content = `${cut.trimEnd()}...`;
  }
  const info = smsSegmentInfo(content);
  return {
    content,
    segments: info.segments,
    encoding: info.encoding,
    truncated,
    maxSegments: SMS_TEMPLATE_MAX_SEGMENTS,
  };
}

/* ------------------------------- konfiguracja ------------------------------- */

export type SignSmsEnv = Record<string, string | undefined>;

const envValue = (env: SignSmsEnv, name: string): string | null => {
  const value = env[name]?.trim();
  return value ? value : null;
};

export const AUTOSIGNLY_API_BASE_URL =
  "https://app.autosignly.eu/api/publics/v1";
export const JUSTSEND_API_BASE_URL = "https://justsend.io/api";

export type AutosignlyConfig =
  | {
      readonly status: "configured";
      readonly missing: readonly string[];
      readonly apiKey: string;
      readonly apiSecret: string;
      readonly webhookKey: string;
      readonly baseUrl: string;
    }
  | {
      readonly status: "not_configured";
      readonly missing: readonly string[];
      readonly apiKey: string | null;
      readonly apiSecret: string | null;
      readonly webhookKey: string | null;
      readonly baseUrl: string;
    };

/**
 * Konfiguracja AutoSignly z env: AUTOSIGNLY_API_KEY, AUTOSIGNLY_API_SECRET,
 * AUTOSIGNLY_WEBHOOK_KEY — wszystkie wymagane (bez klucza webhooka nie
 * da się zweryfikować zdarzeń, więc integracja jest niekompletna).
 */
export function autosignlyConfigFromEnv(
  env: SignSmsEnv = process.env,
): AutosignlyConfig {
  const apiKey = envValue(env, "AUTOSIGNLY_API_KEY");
  const apiSecret = envValue(env, "AUTOSIGNLY_API_SECRET");
  const webhookKey = envValue(env, "AUTOSIGNLY_WEBHOOK_KEY");
  const missing: string[] = [];
  if (!apiKey) missing.push("AUTOSIGNLY_API_KEY");
  if (!apiSecret) missing.push("AUTOSIGNLY_API_SECRET");
  if (!webhookKey) missing.push("AUTOSIGNLY_WEBHOOK_KEY");
  if (missing.length > 0) {
    return {
      status: "not_configured",
      missing,
      apiKey,
      apiSecret,
      webhookKey,
      baseUrl: AUTOSIGNLY_API_BASE_URL,
    };
  }
  return {
    status: "configured",
    missing,
    apiKey: apiKey as string,
    apiSecret: apiSecret as string,
    webhookKey: webhookKey as string,
    baseUrl: AUTOSIGNLY_API_BASE_URL,
  };
}

export type JustsendConfig =
  | {
      readonly status: "configured";
      readonly missing: readonly string[];
      readonly appKey: string;
      readonly sender: string;
      readonly variant: SmsVariant;
      readonly webhookSecret: string | null;
      readonly baseUrl: string;
    }
  | {
      readonly status: "not_configured";
      readonly missing: readonly string[];
      readonly appKey: string | null;
      readonly sender: string | null;
      readonly variant: SmsVariant;
      readonly webhookSecret: string | null;
      readonly baseUrl: string;
    };

/**
 * Konfiguracja JustSend z env: JUSTSEND_APP_KEY i JUSTSEND_SENDER wymagane;
 * JUSTSEND_VARIANT opcjonalny (domyślnie DYNAMIC; nieprawidłowa wartość =
 * not_configured), JUSTSEND_WEBHOOK_SECRET opcjonalny (własny sekret
 * operatora — dokumentacja postbacków nie opisuje podpisu).
 */
export function justsendConfigFromEnv(
  env: SignSmsEnv = process.env,
): JustsendConfig {
  const appKey = envValue(env, "JUSTSEND_APP_KEY");
  const sender = envValue(env, "JUSTSEND_SENDER");
  const variantRaw = envValue(env, "JUSTSEND_VARIANT")?.toUpperCase();
  const webhookSecret = envValue(env, "JUSTSEND_WEBHOOK_SECRET");
  const missing: string[] = [];
  if (!appKey) missing.push("JUSTSEND_APP_KEY");
  if (!sender) missing.push("JUSTSEND_SENDER");
  let variant: SmsVariant = "DYNAMIC";
  if (variantRaw) {
    if (isSmsVariant(variantRaw)) {
      variant = variantRaw;
    } else {
      missing.push("JUSTSEND_VARIANT");
    }
  }
  if (missing.length > 0) {
    return {
      status: "not_configured",
      missing,
      appKey,
      sender,
      variant,
      webhookSecret,
      baseUrl: JUSTSEND_API_BASE_URL,
    };
  }
  return {
    status: "configured",
    missing,
    appKey: appKey as string,
    sender: sender as string,
    variant,
    webhookSecret,
    baseUrl: JUSTSEND_API_BASE_URL,
  };
}
