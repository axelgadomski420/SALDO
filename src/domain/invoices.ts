import { convertToPlnMinor, normalizeCurrency, type CurrencyCode } from "./currencies.ts";
import { isValidNip, normalizeNip } from "./organizations.ts";

/**
 * Sales invoices (faktury sprzedażowe) — deterministic domain core.
 *
 * Money is integer grosze everywhere; quantity is integer milli-units
 * (1000 = 1). No float ever touches an amount: line net is
 * round-half-up(quantityMilli * unitNetMinor / 1000) computed in BigInt,
 * line VAT is round-half-up(net * rate / 100), and the per-rate FA(3)
 * summaries (P_13_x / P_14_x) are exact sums of the rounded lines, so the
 * XML always adds up to P_15 to the grosz.
 *
 * The XML generator targets the FA(3) logical structure
 * (namespace http://crd.gov.pl/wzor/2025/06/25/13775/, form code
 * "FA (3)" / schema 1-0E) — see docs/KSEF.md for sources.
 */

export type VatRate = "23" | "8" | "5" | "0" | "zw";
export const VAT_RATES: readonly VatRate[] = ["23", "8", "5", "0", "zw"];

export type SalesInvoiceStatus =
  | "draft"
  | "sending"
  | "sent"
  | "accepted"
  | "rejected"
  | "error"
  | "needs_reconciliation"
  | "imported";

export interface InvoiceLineInput {
  readonly name: string;
  readonly unit: string | null;
  /** Quantity × 1000 (1500 = 1.5). */
  readonly quantityMilli: number;
  /** Net unit price in grosze. */
  readonly unitNetMinor: number;
  readonly vatRate: VatRate;
}

export interface ComputedInvoiceLine extends InvoiceLineInput {
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
}

export interface VatSummary {
  readonly vatRate: VatRate;
  readonly netMinor: number;
  readonly vatMinor: number;
}

export interface InvoiceTotals {
  readonly lines: readonly ComputedInvoiceLine[];
  readonly summaries: readonly VatSummary[];
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
}

export interface SalesInvoiceInput {
  readonly sellerName: string;
  readonly sellerNip: string;
  readonly sellerAddressLine1: string;
  readonly sellerAddressLine2: string | null;
  readonly buyerName: string;
  /** Null for a consumer without a NIP (FA(3) BrakID). */
  readonly buyerNip: string | null;
  readonly buyerAddressLine1: string | null;
  readonly buyerAddressLine2: string | null;
  /** P_1, YYYY-MM-DD. */
  readonly issueDate: string;
  /** P_6, YYYY-MM-DD; null when the sale date equals the issue date. */
  readonly saleDate: string | null;
  /** Payment due date YYYY-MM-DD; null = twin assumes issue + 14 days. */
  readonly paymentDueDate: string | null;
  readonly currency?: CurrencyCode;
  /** NBP micro-rate for foreign currency; null for PLN drafts before conversion. */
  readonly fxRateMicro?: number | null;
  /** Legal basis required by FA(3) Adnotacje/Zwolnienie when a line is "zw". */
  readonly exemptionBasis: string | null;
  readonly lines: readonly InvoiceLineInput[];
}

export type InvoiceValidation =
  | {
      readonly ok: true;
      readonly value: SalesInvoiceInput;
      readonly totals: InvoiceTotals;
    }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

const MAX_LINES = 200;
const MAX_QUANTITY_MILLI = 1_000_000_000; // 1 000 000 units
const MAX_UNIT_NET_MINOR = 100_000_000_00; // 100 000 000 zł

/** Round half up for non-negative BigInt division. */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export function computeLine(line: InvoiceLineInput): ComputedInvoiceLine {
  const netMinor = Number(
    divRoundHalfUp(
      BigInt(line.quantityMilli) * BigInt(line.unitNetMinor),
      1000n,
    ),
  );
  const ratePercent = line.vatRate === "zw" ? 0 : Number(line.vatRate);
  const vatMinor = Number(
    divRoundHalfUp(BigInt(netMinor) * BigInt(ratePercent), 100n),
  );
  return { ...line, netMinor, vatMinor, grossMinor: netMinor + vatMinor };
}

export function computeInvoice(
  lines: readonly InvoiceLineInput[],
): InvoiceTotals {
  const computed = lines.map(computeLine);
  const summaries: VatSummary[] = [];
  for (const vatRate of VAT_RATES) {
    const inRate = computed.filter((line) => line.vatRate === vatRate);
    if (inRate.length === 0) continue;
    summaries.push({
      vatRate,
      netMinor: inRate.reduce((sum, line) => sum + line.netMinor, 0),
      vatMinor: inRate.reduce((sum, line) => sum + line.vatMinor, 0),
    });
  }
  return {
    lines: computed,
    summaries,
    netMinor: computed.reduce((sum, line) => sum + line.netMinor, 0),
    vatMinor: computed.reduce((sum, line) => sum + line.vatMinor, 0),
    grossMinor: computed.reduce((sum, line) => sum + line.grossMinor, 0),
  };
}

/** Parse a decimal quantity string ("1", "1.5", "2,25") into milli-units. */
export function parseQuantityMilli(raw: string): number | null {
  const match = /^(\d{1,9})(?:[.,](\d{1,3}))?$/.exec(raw.trim());
  if (!match) return null;
  const milli =
    Number(match[1]) * 1000 + Number((match[2] ?? "").padEnd(3, "0"));
  return milli > 0 && milli <= MAX_QUANTITY_MILLI ? milli : null;
}

/** Parse a PLN amount string ("123", "123.45", "123,4") into grosze. */
export function parsePlnToMinor(raw: string): number | null {
  const match = /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return minor > 0 && minor <= MAX_UNIT_NET_MINOR ? minor : null;
}

/** Grosze → "123.45" (FA(3) amount format, always two decimal places). */
export function formatMinor(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Milli-units → decimal string without trailing zeros ("1.5", "2"). */
export function formatQuantityMilli(milli: number): string {
  const whole = Math.floor(milli / 1000);
  const fraction = String(milli % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

export function validateInvoiceInput(input: {
  sellerName?: unknown;
  sellerNip?: unknown;
  sellerAddressLine1?: unknown;
  sellerAddressLine2?: unknown;
  buyerName?: unknown;
  buyerNip?: unknown;
  buyerAddressLine1?: unknown;
  buyerAddressLine2?: unknown;
  issueDate?: unknown;
  saleDate?: unknown;
  paymentDueDate?: unknown;
  currency?: unknown;
  fxRateMicro?: unknown;
  exemptionBasis?: unknown;
  lines?: unknown;
}): InvoiceValidation {
  const errors: Record<string, string> = {};

  const sellerName = text(input.sellerName, 256);
  if (sellerName.length < 2) errors.sellerName = "Podaj nazwę sprzedawcy.";
  const sellerNip =
    typeof input.sellerNip === "string" ? normalizeNip(input.sellerNip) : "";
  if (!isValidNip(sellerNip)) {
    errors.sellerNip = "NIP sprzedawcy jest nieprawidłowy (błędna suma kontrolna).";
  }
  const sellerAddressLine1 = text(input.sellerAddressLine1, 512);
  if (!sellerAddressLine1) {
    errors.sellerAddressLine1 = "Podaj adres sprzedawcy (wymagany w FA(3)).";
  }
  const sellerAddressLine2 = text(input.sellerAddressLine2, 512) || null;

  const buyerName = text(input.buyerName, 256);
  if (buyerName.length < 2) errors.buyerName = "Podaj nazwę lub imię i nazwisko nabywcy.";
  const buyerNipRaw =
    typeof input.buyerNip === "string" ? normalizeNip(input.buyerNip) : "";
  let buyerNip: string | null = null;
  if (buyerNipRaw) {
    if (isValidNip(buyerNipRaw)) buyerNip = buyerNipRaw;
    else errors.buyerNip = "NIP nabywcy jest nieprawidłowy (błędna suma kontrolna).";
  }
  const buyerAddressLine1 = text(input.buyerAddressLine1, 512) || null;
  const buyerAddressLine2 = text(input.buyerAddressLine2, 512) || null;

  const issueDate = typeof input.issueDate === "string" ? input.issueDate : "";
  if (!isRealDate(issueDate)) errors.issueDate = "Podaj datę wystawienia (RRRR-MM-DD).";
  let saleDate: string | null = null;
  if (typeof input.saleDate === "string" && input.saleDate) {
    if (isRealDate(input.saleDate)) {
      saleDate = input.saleDate === issueDate ? null : input.saleDate;
    } else {
      errors.saleDate = "Data sprzedaży jest nieprawidłowa (RRRR-MM-DD).";
    }
  }

  let paymentDueDate: string | null = null;
  if (typeof input.paymentDueDate === "string" && input.paymentDueDate) {
    if (isRealDate(input.paymentDueDate)) {
      paymentDueDate = input.paymentDueDate;
      if (isRealDate(issueDate) && paymentDueDate < issueDate) {
        errors.paymentDueDate = "Termin płatności nie może być wcześniejszy niż data wystawienia.";
      }
    } else {
      errors.paymentDueDate = "Termin płatności jest nieprawidłowy (RRRR-MM-DD).";
    }
  }

  const lines: InvoiceLineInput[] = [];
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    errors.lines = "Faktura musi mieć co najmniej jedną pozycję.";
  } else if (input.lines.length > MAX_LINES) {
    errors.lines = `Faktura może mieć najwyżej ${MAX_LINES} pozycji.`;
  } else {
    input.lines.forEach((raw, index) => {
      const line = (raw ?? {}) as Record<string, unknown>;
      const name = text(line.name, 256);
      const unit = text(line.unit, 50) || null;
      const quantityMilli =
        typeof line.quantityMilli === "number" ? line.quantityMilli : NaN;
      const unitNetMinor =
        typeof line.unitNetMinor === "number" ? line.unitNetMinor : NaN;
      const vatRate = line.vatRate;
      if (!name) errors[`lines.${index}.name`] = "Podaj nazwę pozycji.";
      if (
        !Number.isSafeInteger(quantityMilli) ||
        quantityMilli <= 0 ||
        quantityMilli > MAX_QUANTITY_MILLI
      ) {
        errors[`lines.${index}.quantity`] = "Ilość musi być dodatnia.";
      }
      if (
        !Number.isSafeInteger(unitNetMinor) ||
        unitNetMinor <= 0 ||
        unitNetMinor > MAX_UNIT_NET_MINOR
      ) {
        errors[`lines.${index}.price`] = "Cena netto musi być dodatnia.";
      }
      if (typeof vatRate !== "string" || !VAT_RATES.includes(vatRate as VatRate)) {
        errors[`lines.${index}.vatRate`] = "Wybierz stawkę VAT: 23, 8, 5, 0 albo zw.";
      }
      lines.push({
        name,
        unit,
        quantityMilli,
        unitNetMinor,
        vatRate: vatRate as VatRate,
      });
    });
  }

  const currency = normalizeCurrency(input.currency ?? "PLN");
  if (!currency) errors.currency = "Obsługiwane waluty: PLN, EUR, USD.";
  const fxRateMicro =
    typeof input.fxRateMicro === "number" && Number.isSafeInteger(input.fxRateMicro) && input.fxRateMicro > 0
      ? input.fxRateMicro
      : null;
  const exemptionBasis = text(input.exemptionBasis, 256) || null;
  if (lines.some((line) => line.vatRate === "zw") && !exemptionBasis) {
    errors.exemptionBasis =
      "Dla sprzedaży zwolnionej (zw) FA(3) wymaga podstawy zwolnienia.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const value: SalesInvoiceInput = {
    sellerName,
    sellerNip,
    sellerAddressLine1,
    sellerAddressLine2,
    buyerName,
    buyerNip,
    buyerAddressLine1,
    buyerAddressLine2,
    issueDate,
    saleDate,
    paymentDueDate,
    currency: currency ?? "PLN",
    fxRateMicro,
    exemptionBasis,
    lines,
  };
  return { ok: true, value, totals: computeInvoice(lines) };
}

/** Whether a send may start from this status (idempotency guard). */
export function sendDecision(status: SalesInvoiceStatus):
  | { readonly action: "send" }
  | { readonly action: "already-accepted" }
  | { readonly action: "in-flight" }
  | { readonly action: "blocked"; readonly reason: string } {
  switch (status) {
    case "draft":
    case "error":
      return { action: "send" };
    case "accepted":
      return { action: "already-accepted" };
    case "sending":
    case "sent":
      // A send is (or may be) in flight in KSeF: never submit twice.
      return { action: "in-flight" };
    case "needs_reconciliation":
      return {
        action: "blocked",
        reason:
          "Wynik poprzedniej wysyłki jest niejednoznaczny. Najpierw odśwież status, aby uzgodnić fakturę z KSeF — ponowna wysyłka mogłaby utworzyć duplikat.",
      };
    case "rejected":
      return {
        action: "blocked",
        reason:
          "KSeF odrzucił tę fakturę. Popraw dane i wystaw nową fakturę — odrzuconej nie wysyłamy ponownie.",
      };
    case "imported":
      return {
        action: "blocked",
        reason:
          "Faktura historyczna zaimportowana spoza SALDO — nie wysyłamy jej do KSeF, bo została już wystawiona w poprzednim systemie.",
      };
  }
}

/** Map a KSeF invoice status code to the SALDO status. */
export function statusFromKsefCode(code: number): SalesInvoiceStatus {
  if (code === 200) return "accepted";
  if (code === 100 || code === 150) return "sent";
  if (code === 440) return "needs_reconciliation"; // duplicate: original exists
  if (code >= 400 && code < 500) return "rejected";
  return "needs_reconciliation"; // 5xx / unknown: outcome unclear
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function element(name: string, value: string | number): string {
  return `<${name}>${escapeXml(String(value))}</${name}>`;
}

/** FA(3) P_12 value per rate; domestic 0% is "0 KR" in FA(3). */
const P12_VALUE: Record<VatRate, string> = {
  "23": "23",
  "8": "8",
  "5": "5",
  "0": "0 KR",
  zw: "zw",
};

/** FA(3) summary fields per rate (net P_13_x, VAT P_14_x when applicable). */
const SUMMARY_FIELDS: Record<VatRate, { net: string; vat: string | null }> = {
  "23": { net: "P_13_1", vat: "P_14_1" },
  "8": { net: "P_13_2", vat: "P_14_2" },
  "5": { net: "P_13_3", vat: "P_14_3" },
  "0": { net: "P_13_6_1", vat: null },
  zw: { net: "P_13_7", vat: null },
};

function addressXml(line1: string, line2: string | null): string {
  return [
    "<Adres>",
    element("KodKraju", "PL"),
    element("AdresL1", line1),
    ...(line2 ? [element("AdresL2", line2)] : []),
    "</Adres>",
  ].join("");
}

/**
 * Generate the FA(3) XML for a validated invoice. Element order follows the
 * XSD sequence: Naglowek, Podmiot1, Podmiot2 (with mandatory JST/GV), Fa
 * (KodWaluty, P_1, P_2, P_6, P_13/P_14 summaries, P_15, Adnotacje,
 * RodzajFaktury, FaWiersz). Foreign currency: KodWaluty carries the
 * invoice currency, P_14_xW the VAT converted to PLN and each line
 * KursWaluty. Foreign-currency XML has not been XSD-validated here.
 */
export function generateFa3Xml(
  invoice: SalesInvoiceInput & { readonly number: string },
  createdAt: Date,
): string {
  const totals = computeInvoice(invoice.lines);
  const summaries = totals.summaries
    .map((summary) => {
      const fields = SUMMARY_FIELDS[summary.vatRate];
      const vatPlnMinor =
        invoice.currency !== "PLN" && fields.vat && invoice.fxRateMicro
          ? convertToPlnMinor(summary.vatMinor, invoice.currency ?? "PLN", invoice.fxRateMicro)
          : null;
      return [
        element(fields.net, formatMinor(summary.netMinor)),
        ...(fields.vat ? [element(fields.vat, formatMinor(summary.vatMinor))] : []),
        ...(fields.vat && vatPlnMinor !== null
          ? [element(`${fields.vat}W`, formatMinor(vatPlnMinor))]
          : []),
      ].join("");
    })
    .join("");

  const exemption = invoice.lines.some((line) => line.vatRate === "zw")
    ? `<Zwolnienie>${element("P_19", 1)}${element("P_19A", invoice.exemptionBasis ?? "")}</Zwolnienie>`
    : `<Zwolnienie>${element("P_19N", 1)}</Zwolnienie>`;

  const lines = totals.lines
    .map((line, index) =>
      [
        "<FaWiersz>",
        element("NrWierszaFa", index + 1),
        element("P_7", line.name),
        ...(line.unit ? [element("P_8A", line.unit)] : []),
        element("P_8B", formatQuantityMilli(line.quantityMilli)),
        element("P_9A", formatMinor(line.unitNetMinor)),
        element("P_11", formatMinor(line.netMinor)),
        element("P_12", P12_VALUE[line.vatRate]),
        ...(invoice.currency !== "PLN" && invoice.fxRateMicro
          ? [element("KursWaluty", (invoice.fxRateMicro / 1_000_000).toFixed(6))]
          : []),
        "</FaWiersz>",
      ].join(""),
    )
    .join("");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">',
    "<Naglowek>",
    '<KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza>',
    element("WariantFormularza", 3),
    element("DataWytworzeniaFa", createdAt.toISOString().replace(/\.\d{3}Z$/, "Z")),
    element("SystemInfo", "SALDO"),
    "</Naglowek>",
    "<Podmiot1>",
    "<DaneIdentyfikacyjne>",
    element("NIP", invoice.sellerNip),
    element("Nazwa", invoice.sellerName),
    "</DaneIdentyfikacyjne>",
    addressXml(invoice.sellerAddressLine1, invoice.sellerAddressLine2),
    "</Podmiot1>",
    "<Podmiot2>",
    "<DaneIdentyfikacyjne>",
    invoice.buyerNip ? element("NIP", invoice.buyerNip) : element("BrakID", 1),
    element("Nazwa", invoice.buyerName),
    "</DaneIdentyfikacyjne>",
    ...(invoice.buyerAddressLine1
      ? [addressXml(invoice.buyerAddressLine1, invoice.buyerAddressLine2)]
      : []),
    element("JST", 2),
    element("GV", 2),
    "</Podmiot2>",
    "<Fa>",
    element("KodWaluty", invoice.currency ?? "PLN"),
    element("P_1", invoice.issueDate),
    element("P_2", invoice.number),
    ...(invoice.saleDate ? [element("P_6", invoice.saleDate)] : []),
    summaries,
    element("P_15", formatMinor(totals.grossMinor)),
    "<Adnotacje>",
    element("P_16", 2),
    element("P_17", 2),
    element("P_18", 2),
    element("P_18A", 2),
    exemption,
    `<NoweSrodkiTransportu>${element("P_22N", 1)}</NoweSrodkiTransportu>`,
    element("P_23", 2),
    `<PMarzy>${element("P_PMarzyN", 1)}</PMarzy>`,
    "</Adnotacje>",
    element("RodzajFaktury", "VAT"),
    lines,
    "</Fa>",
    "</Faktura>",
  ].join("");
}
