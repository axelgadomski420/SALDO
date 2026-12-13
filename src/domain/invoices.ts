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
/**
 * A line rate is a Polish VatRate for domestic/WSTO-PL sales, or a
 * destination-country OSS rate string ("19", "25.5") for OSS sales.
 * Manual invoice validation still restricts input to Polish rates;
 * only the e-commerce OSS automation creates foreign-rate lines.
 */
export type LineVatRate = VatRate | (string & {});

/** Basis points of a rate string: "23" -> 2300, "25.5" -> 2550, "zw" -> 0. */
export function vatRateBps(rate: string): number {
  if (rate === "zw") return 0;
  const match = /^(\d{1,2})(?:\.(\d))?$/.exec(rate);
  if (!match) return 0;
  return Number(match[1]) * 100 + Number(match[2] ?? "0") * 10;
}

export type SalesInvoiceStatus =
  | "draft"
  | "issued_offline"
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
  readonly vatRate: LineVatRate;
  /** Stocked product this line issues from the warehouse, when picked. */
  readonly productId?: string | null;
  /** FA(3) GTU code (GTU_01–GTU_13) from the product card, when set. */
  readonly gtuCode?: string | null;
}

export interface ComputedInvoiceLine extends InvoiceLineInput {
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
}

export interface VatSummary {
  readonly vatRate: LineVatRate;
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
  const vatMinor = Number(
    divRoundHalfUp(BigInt(netMinor) * BigInt(vatRateBps(line.vatRate)), 10000n),
  );
  return { ...line, netMinor, vatMinor, grossMinor: netMinor + vatMinor };
}

export function computeInvoice(
  lines: readonly InvoiceLineInput[],
): InvoiceTotals {
  const computed = lines.map(computeLine);
  const summaries: VatSummary[] = [];
  const presentRates = [
    ...VAT_RATES.filter((rate) => computed.some((line) => line.vatRate === rate)),
    ...[...new Set(computed.map((line) => line.vatRate))].filter(
      (rate) => !(VAT_RATES as readonly string[]).includes(rate),
    ),
  ];
  for (const vatRate of presentRates) {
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


export type CorrectionType = 1 | 2 | 3;
export type CorrectionDirection = "in_minus" | "in_plus" | "mixed" | "formal";

export interface CorrectionComputation {
  readonly before: InvoiceTotals;
  readonly after: InvoiceTotals;
  /** Signed differences (after - before), per VAT rate and in total. */
  readonly summaries: readonly VatSummary[];
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  readonly direction: CorrectionDirection;
}

/**
 * Deterministic correction arithmetic. FA(3) P_13/P_14/P_15 on a KOR
 * invoice are signed differences, never the after-state (art. 106j
 * ust. 2 pkt 5 VAT Act; MF KSeF handbook part II). A correction to zero
 * therefore carries negative differences equal to the original amounts.
 */
export function computeCorrection(
  beforeLines: readonly InvoiceLineInput[],
  afterLines: readonly InvoiceLineInput[],
): CorrectionComputation {
  const before = computeInvoice(beforeLines);
  const after = computeInvoice(afterLines);
  const summaries: VatSummary[] = [];
  for (const vatRate of VAT_RATES) {
    const b = before.summaries.find((summary) => summary.vatRate === vatRate);
    const a = after.summaries.find((summary) => summary.vatRate === vatRate);
    if (!b && !a) continue;
    const netMinor = (a?.netMinor ?? 0) - (b?.netMinor ?? 0);
    const vatMinor = (a?.vatMinor ?? 0) - (b?.vatMinor ?? 0);
    if (netMinor !== 0 || vatMinor !== 0) {
      summaries.push({ vatRate, netMinor, vatMinor });
    }
  }
  const netMinor = after.netMinor - before.netMinor;
  const vatMinor = after.vatMinor - before.vatMinor;
  const grossMinor = after.grossMinor - before.grossMinor;
  const signs = new Set(
    summaries.flatMap((summary) => [summary.netMinor, summary.vatMinor])
      .filter((value) => value !== 0)
      .map((value) => Math.sign(value)),
  );
  const direction: CorrectionDirection =
    grossMinor === 0 && netMinor === 0 && vatMinor === 0
      ? "formal"
      : signs.size > 1
        ? "mixed"
        : grossMinor < 0 || (grossMinor === 0 && netMinor < 0)
          ? "in_minus"
          : "in_plus";
  return { before, after, summaries, netMinor, vatMinor, grossMinor, direction };
}

/* --------------------- advance invoices (ZAL/ROZ) --------------------- */
/**
 * Advance invoices, art. 106f VAT Act; FA(3) RodzajFaktury ZAL/ROZ,
 * corrections KOR_ZAL/KOR_ROZ (art. 106j). See docs/INVENTORY_ADVANCES.md
 * for official MF sources.
 *
 * Canonical SALDO semantics: a ZAL document stores only the advance
 * portion, a ROZ document only the remainder (full sale minus prior
 * advances), per VAT rate — so VAT registers/JPK/Tax Engine sum every
 * document exactly once and VAT lands in the receipt period (ZAL,
 * art. 19a ust. 8) and the delivery period (ROZ remainder) with no
 * double counting. Revenue is recognised in full at delivery (ROZ),
 * never on the advance.
 *
 * Allocation product decision (MF does not prescribe an algorithm for
 * splitting one gross advance across VAT rates): the gross advance is
 * split across rates in proportion to the order gross per rate
 * (largest-remainder, exact to the grosz), then VAT per rate comes
 * from the gross formula KP = ZB * SP / (100 + SP) of art. 106f
 * ust. 1 pkt 3. The advance completing the order to 100% allocates
 * exactly order-minus-prior, so cumulative amounts always reconcile
 * with the order totals to the grosz.
 */

export interface AdvanceAllocation {
  readonly summaries: readonly VatSummary[];
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  /** True when this advance completes the order to 100%. */
  readonly completesOrder: boolean;
}

function summariesByRate(
  summaries: readonly VatSummary[],
): Map<string, VatSummary> {
  return new Map(summaries.map((summary) => [summary.vatRate, summary]));
}

/** VAT contained in a gross amount at a rate (art. 106f ust. 1 pkt 3). */
export function vatFromGrossMinor(grossMinor: number, vatRate: LineVatRate): number {
  const rateBps = vatRateBps(vatRate);
  if (rateBps === 0) return 0;
  return Number(
    divRoundHalfUp(
      BigInt(grossMinor) * BigInt(rateBps),
      BigInt(10000 + rateBps),
    ),
  );
}

export function allocateAdvance(input: {
  /** Order totals per VAT rate. */
  readonly orderSummaries: readonly VatSummary[];
  /** Advances already invoiced for this order, per VAT rate. */
  readonly priorSummaries: readonly VatSummary[];
  /** Gross amount of this advance, grosze, positive. */
  readonly advanceGrossMinor: number;
}): AdvanceAllocation | { readonly error: string } {
  const orderGross = input.orderSummaries.reduce(
    (sum, s) => sum + s.netMinor + s.vatMinor,
    0,
  );
  const priorGross = input.priorSummaries.reduce(
    (sum, s) => sum + s.netMinor + s.vatMinor,
    0,
  );
  if (!Number.isSafeInteger(input.advanceGrossMinor) || input.advanceGrossMinor <= 0) {
    return { error: "Kwota zaliczki brutto musi być dodatnia." };
  }
  if (priorGross + input.advanceGrossMinor > orderGross) {
    return {
      error:
        "Suma zaliczek przekracza wartość zamówienia. Zmniejsz kwotę zaliczki albo skoryguj zamówienie.",
    };
  }
  const prior = summariesByRate(input.priorSummaries);
  const completesOrder = priorGross + input.advanceGrossMinor === orderGross;

  let grossByRate: Map<string, number>;
  if (completesOrder) {
    grossByRate = new Map(
      input.orderSummaries.map((s) => [
        s.vatRate,
        s.netMinor + s.vatMinor -
          ((prior.get(s.vatRate)?.netMinor ?? 0) +
            (prior.get(s.vatRate)?.vatMinor ?? 0)),
      ]),
    );
  } else {
    // Proportional split by order gross share, largest remainder.
    const shares = input.orderSummaries.map((s) => {
      const rateGross = s.netMinor + s.vatMinor;
      const exact =
        BigInt(input.advanceGrossMinor) * BigInt(rateGross);
      return {
        vatRate: s.vatRate,
        floor: Number(exact / BigInt(orderGross)),
        remainder: exact % BigInt(orderGross),
      };
    });
    let distributed = shares.reduce((sum, s) => sum + s.floor, 0);
    const byRemainder = [...shares].sort((a, b) =>
      a.remainder === b.remainder
        ? VAT_RATES.indexOf(a.vatRate as VatRate) - VAT_RATES.indexOf(b.vatRate as VatRate)
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
    for (const share of byRemainder) {
      if (distributed >= input.advanceGrossMinor) break;
      share.floor += 1;
      distributed += 1;
    }
    grossByRate = new Map(shares.map((s) => [s.vatRate as string, s.floor]));
  }

  const summaries: VatSummary[] = [];
  for (const vatRate of VAT_RATES) {
    const grossMinor = grossByRate.get(vatRate);
    if (grossMinor === undefined || grossMinor === 0) continue;
    const orderSummary = input.orderSummaries.find((s) => s.vatRate === vatRate);
    const priorSummary = prior.get(vatRate);
    let vatMinor: number;
    let netMinor: number;
    if (completesOrder && orderSummary) {
      netMinor = orderSummary.netMinor - (priorSummary?.netMinor ?? 0);
      vatMinor = orderSummary.vatMinor - (priorSummary?.vatMinor ?? 0);
    } else {
      vatMinor = vatFromGrossMinor(grossMinor, vatRate);
      netMinor = grossMinor - vatMinor;
    }
    summaries.push({ vatRate, netMinor, vatMinor });
  }
  return {
    summaries,
    netMinor: summaries.reduce((sum, s) => sum + s.netMinor, 0),
    vatMinor: summaries.reduce((sum, s) => sum + s.vatMinor, 0),
    grossMinor: input.advanceGrossMinor,
    completesOrder,
  };
}

/**
 * ROZ increment: final sale totals minus advances already invoiced, per
 * VAT rate. May be zero (100% advance) or negative (advances exceeded
 * the final value — refund due). P_13/P_14/P_15 of the ROZ carry
 * exactly this increment; FaWiersz carries the full final lines.
 */
export function settlementIncrement(input: {
  readonly finalSummaries: readonly VatSummary[];
  readonly priorSummaries: readonly VatSummary[];
}): AdvanceAllocation {
  const prior = summariesByRate(input.priorSummaries);
  const summaries: VatSummary[] = [];
  for (const vatRate of VAT_RATES) {
    const final = input.finalSummaries.find((s) => s.vatRate === vatRate);
    const before = prior.get(vatRate);
    if (!final && !before) continue;
    const netMinor = (final?.netMinor ?? 0) - (before?.netMinor ?? 0);
    const vatMinor = (final?.vatMinor ?? 0) - (before?.vatMinor ?? 0);
    if (netMinor !== 0 || vatMinor !== 0) {
      summaries.push({ vatRate, netMinor, vatMinor });
    }
  }
  const netMinor = summaries.reduce((sum, s) => sum + s.netMinor, 0);
  const vatMinor = summaries.reduce((sum, s) => sum + s.vatMinor, 0);
  return {
    summaries,
    netMinor,
    vatMinor,
    grossMinor: netMinor + vatMinor,
    completesOrder: true,
  };
}

/** Stored pseudo-lines for a ZAL: one per VAT rate, incremental amounts. */
export function advancePseudoLines(
  allocation: AdvanceAllocation,
  orderNumber: string,
): ComputedInvoiceLine[] {
  return allocation.summaries.map((summary) => ({
    name: `Zaliczka do zamówienia ${orderNumber}`,
    unit: null,
    quantityMilli: 1000,
    unitNetMinor: summary.netMinor,
    vatRate: summary.vatRate,
    netMinor: summary.netMinor,
    vatMinor: summary.vatMinor,
    grossMinor: summary.netMinor + summary.vatMinor,
  }));
}

/**
 * VAT settlement date for a sales correction (art. 29a VAT Act, rules
 * from 2026-02-01; see docs/KSEF_CORRECTIONS.md):
 * - in minus via KSeF: issue/submission of the structured correction;
 * - in minus outside KSeF: only once the buyer confirmed receipt
 *   (null = not yet settleable, never guessed);
 * - in plus / mixed: the date the cause arose — TypKorekty 1 maps to
 *   the original tax point, 2 to the correction issue date, 3 needs an
 *   explicit cause date;
 * - formal (zero difference): issue date, no VAT effect.
 */
export function correctionSettlementDate(input: {
  direction: CorrectionDirection;
  typKorekty: CorrectionType;
  issueDate: string;
  originalTaxPointDate: string;
  causeDate: string | null;
  path: "ksef" | "offline";
  buyerConfirmationDate: string | null;
}): string | null {
  if (input.direction === "formal") return input.issueDate;
  if (input.direction === "in_minus") {
    if (input.path === "ksef") return input.issueDate;
    return input.buyerConfirmationDate;
  }
  if (input.typKorekty === 1) return input.originalTaxPointDate;
  if (input.typKorekty === 2) return input.issueDate;
  return input.causeDate;
}

/** Validate after-state correction lines: zero quantity/price is allowed
 * (a removed line / correction to zero), negatives are not — the sign
 * lives in the difference, not in the after-state. */
export function validateCorrectionLines(raw: unknown):
  | { ok: true; lines: InvoiceLineInput[] }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!Array.isArray(raw)) {
    return { ok: false, errors: { lines: "Podaj pozycje po korekcie." } };
  }
  if (raw.length > MAX_LINES) {
    return {
      ok: false,
      errors: { lines: `Korekta może mieć najwyżej ${MAX_LINES} pozycji.` },
    };
  }
  const lines: InvoiceLineInput[] = [];
  raw.forEach((item, index) => {
    const line = (item ?? {}) as Record<string, unknown>;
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
      quantityMilli < 0 ||
      quantityMilli > MAX_QUANTITY_MILLI
    ) {
      errors[`lines.${index}.quantity`] =
        "Ilość po korekcie nie może być ujemna (0 = pozycja usunięta).";
    }
    if (
      !Number.isSafeInteger(unitNetMinor) ||
      unitNetMinor < 0 ||
      unitNetMinor > MAX_UNIT_NET_MINOR
    ) {
      errors[`lines.${index}.price`] =
        "Cena netto po korekcie nie może być ujemna.";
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
  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : { ok: true, lines };
}

export function isCorrectionDate(value: unknown): value is string {
  return typeof value === "string" && isRealDate(value);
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

/** Milli-units → decimal string without trailing zeros ("1.5", "2", "-0.5"). */
export function formatQuantityMilli(milli: number): string {
  const sign = milli < 0 ? "-" : "";
  const abs = Math.abs(milli);
  const whole = Math.floor(abs / 1000);
  const fraction = String(abs % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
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
        productId:
          typeof line.productId === "string" && line.productId
            ? line.productId
            : null,
        gtuCode:
          typeof line.gtuCode === "string" &&
          /^GTU_(0[1-9]|1[0-3])$/.test(line.gtuCode)
            ? line.gtuCode
            : null,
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
    case "issued_offline":
      return {
        action: "blocked",
        reason:
          "Korekta została już wystawiona poza KSeF (ścieżka offline) — nie wysyłamy jej ponownie do KSeF, aby nie utworzyć duplikatu.",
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
const P12_VALUE: Record<string, string> = {
  "23": "23",
  "8": "8",
  "5": "5",
  "0": "0 KR",
  zw: "zw",
};

/** FA(3) summary fields per rate (net P_13_x, VAT P_14_x when applicable). */
const SUMMARY_FIELDS: Record<string, { net: string; vat: string | null }> = {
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

function summariesXml(
  summaries: readonly VatSummary[],
  currency: CurrencyCode,
  fxRateMicro: number | null | undefined,
): string {
  return summaries
    .map((summary) => {
      // Foreign OSS rates aggregate into P_13_5/P_14_5 (special
      // procedure of chapter 6a, dział XII VAT Act — FA(3) schema).
      const fields = SUMMARY_FIELDS[summary.vatRate] ?? {
        net: "P_13_5",
        vat: "P_14_5",
      };
      const vatPlnMinor =
        currency !== "PLN" && fields.vat && fxRateMicro
          ? convertToPlnMinor(summary.vatMinor, currency, fxRateMicro)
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
}

function faWierszXml(
  line: ComputedInvoiceLine,
  ordinal: number,
  currency: CurrencyCode,
  fxRateMicro: number | null | undefined,
  stanPrzed: boolean,
): string {
  return [
    "<FaWiersz>",
    element("NrWierszaFa", ordinal),
    element("P_7", line.name),
    ...(line.unit ? [element("P_8A", line.unit)] : []),
    element("P_8B", formatQuantityMilli(line.quantityMilli)),
    element("P_9A", formatMinor(line.unitNetMinor)),
    element("P_11", formatMinor(line.netMinor)),
    element("P_12", P12_VALUE[line.vatRate] ?? line.vatRate),
    ...(currency !== "PLN" && fxRateMicro
      ? [element("KursWaluty", (fxRateMicro / 1_000_000).toFixed(6))]
      : []),
    ...(stanPrzed ? [element("StanPrzed", 1)] : []),
    "</FaWiersz>",
  ].join("");
}

export interface AdvanceInvoiceRef {
  readonly number: string;
  readonly ksefNumber: string | null;
}

export interface AdvanceXmlData {
  readonly kind: "advance" | "settlement";
  /** Incremental P_13/P_14 summaries of this document only. */
  readonly summaries: readonly VatSummary[];
  /** P_15: advance gross (ZAL) or amount still due (ROZ), may be <= 0. */
  readonly p15Minor: number;
  /** Order lines for FA(3) Zamowienie (ZAL); empty for ROZ. */
  readonly orderLines: readonly InvoiceLineInput[];
  /** WartoscZamowienia: order value with VAT (ZAL). */
  readonly orderGrossMinor: number;
  /** Prior advance invoices (FakturaZaliczkowa): all of them on ROZ,
   * earlier ones on the ZAL completing the order to 100%. */
  readonly priorAdvanceRefs: readonly AdvanceInvoiceRef[];
}

function fakturaZaliczkowaXml(
  refs: readonly AdvanceInvoiceRef[],
): string {
  return refs
    .map((ref) =>
      [
        "<FakturaZaliczkowa>",
        ...(ref.ksefNumber
          ? [element("NrKSeFFaZaliczkowej", ref.ksefNumber)]
          : [element("NrKSeFZN", 1), element("NrFaZaliczkowej", ref.number)]),
        "</FakturaZaliczkowa>",
      ].join(""),
    )
    .join("");
}

function zamowienieWierszXml(
  line: ComputedInvoiceLine,
  ordinal: number,
  stanPrzed: boolean,
): string {
  return [
    "<ZamowienieWiersz>",
    element("NrWierszaZam", ordinal),
    element("P_7Z", line.name),
    ...(line.unit ? [element("P_8AZ", line.unit)] : []),
    element("P_8BZ", formatQuantityMilli(line.quantityMilli)),
    element("P_9AZ", formatMinor(line.unitNetMinor)),
    element("P_11NettoZ", formatMinor(line.netMinor)),
    element("P_11VatZ", formatMinor(line.vatMinor)),
    element("P_12Z", P12_VALUE[line.vatRate] ?? line.vatRate),
    ...(line.gtuCode ? [element("GTUZ", line.gtuCode)] : []),
    ...(stanPrzed ? [element("StanPrzedZ", 1)] : []),
    "</ZamowienieWiersz>",
  ].join("");
}

function zamowienieXml(
  orderGrossMinor: number,
  beforeLines: readonly InvoiceLineInput[] | null,
  afterLines: readonly InvoiceLineInput[],
): string {
  const before = beforeLines ? computeInvoice(beforeLines).lines : [];
  const after = computeInvoice(afterLines).lines;
  return [
    "<Zamowienie>",
    element("WartoscZamowienia", formatMinor(orderGrossMinor)),
    ...before.map((line, index) => zamowienieWierszXml(line, index + 1, true)),
    ...after.map((line, index) =>
      zamowienieWierszXml(line, before.length + index + 1, false),
    ),
    "</Zamowienie>",
  ].join("");
}

export interface CorrectionXmlData {
  readonly reason: string | null;
  readonly typKorekty: CorrectionType;
  /** Root original invoice (DaneFaKorygowanej always points at it). */
  readonly correctedNumber: string;
  readonly correctedIssueDate: string;
  readonly correctedKsefNumber: string | null;
  readonly beforeLines: readonly InvoiceLineInput[];
  /** What the root document is: drives KOR vs KOR_ZAL vs KOR_ROZ. */
  readonly targetKind?: "invoice" | "advance" | "settlement";
  /** Exact signed-difference summaries/P_15 when line recomputation
   * would not reproduce stored amounts (advance allocation). */
  readonly summariesOverride?: readonly VatSummary[];
  readonly p15OverrideMinor?: number;
  /** P_15ZK: amount before correction (KOR_ZAL/KOR_ROZ). */
  readonly p15BeforeMinor?: number | null;
  /** KOR_ZAL order lines before/after (Zamowienie, StanPrzedZ). */
  readonly orderBeforeLines?: readonly InvoiceLineInput[] | null;
  readonly orderAfterLines?: readonly InvoiceLineInput[] | null;
  /** WartoscZamowienia after correction (KOR_ZAL: correct value). */
  readonly orderGrossAfterMinor?: number | null;
  /** KOR_ROZ: advance invoices settled by the corrected ROZ. */
  readonly priorAdvanceRefs?: readonly AdvanceInvoiceRef[];
  /** Party data before correction, when seller/buyer data is corrected. */
  readonly sellerBefore?: {
    readonly name: string;
    readonly nip: string;
    readonly addressLine1: string;
    readonly addressLine2: string | null;
  } | null;
  readonly buyerBefore?: {
    readonly name: string;
    readonly nip: string | null;
    readonly addressLine1: string | null;
    readonly addressLine2: string | null;
  } | null;
}

function buildFa3Xml(
  invoice: SalesInvoiceInput & { readonly number: string },
  createdAt: Date,
  correction: CorrectionXmlData | null,
  advance: AdvanceXmlData | null = null,
): string {
  const currency = invoice.currency ?? "PLN";
  const computed = correction
    ? computeCorrection(correction.beforeLines, invoice.lines)
    : null;
  const totals = computed ? computed.after : computeInvoice(invoice.lines);
  const formal =
    computed?.direction === "formal" && !correction?.summariesOverride;
  // Formal correction: P_13/P_14 omitted, P_15 = 0.00 (MF handbook).
  // Zero ROZ (100% advance): summaries omitted, P_15 = 0.00.
  const summaryRows = correction?.summariesOverride
    ? correction.summariesOverride
    : advance
      ? advance.summaries
      : computed
        ? computed.summaries
        : totals.summaries;
  const summaries = formal
    ? ""
    : summariesXml(summaryRows, currency, invoice.fxRateMicro);
  const p15 =
    correction?.p15OverrideMinor ??
    advance?.p15Minor ??
    (computed ? computed.grossMinor : totals.grossMinor);
  const targetKind = correction?.targetKind ?? "invoice";
  const rodzajFaktury = correction
    ? targetKind === "advance"
      ? "KOR_ZAL"
      : targetKind === "settlement"
        ? "KOR_ROZ"
        : "KOR"
    : advance
      ? advance.kind === "advance"
        ? "ZAL"
        : "ROZ"
      : "VAT";

  const exemption = invoice.lines.some((line) => line.vatRate === "zw") ||
    (advance?.orderLines.some((line) => line.vatRate === "zw") ?? false) ||
    (correction?.orderAfterLines?.some((line) => line.vatRate === "zw") ??
      false) ||
    (correction?.beforeLines.some((line) => line.vatRate === "zw") ?? false)
    ? `<Zwolnienie>${element("P_19", 1)}${element("P_19A", invoice.exemptionBasis ?? "")}</Zwolnienie>`
    : `<Zwolnienie>${element("P_19N", 1)}</Zwolnienie>`;

  let lines = "";
  // ZAL and KOR_ZAL carry no FaWiersz: the order lives in Zamowienie
  // (MF handbook part II). ROZ FaWiersz carries full transaction values.
  const omitFaWiersz =
    advance?.kind === "advance" ||
    (correction !== null && targetKind === "advance");
  if (!formal && !omitFaWiersz) {
    if (computed && correction) {
      // Before/after method: StanPrzed rows carry the pre-correction
      // state, plain rows the corrected state; summaries stay signed
      // differences. Zero after-lines are kept so a correction to zero
      // shows the removed position explicitly.
      const beforeRows = computed.before.lines.map((line, index) =>
        faWierszXml(line, index + 1, currency, invoice.fxRateMicro, true),
      );
      const afterRows = computed.after.lines.map((line, index) =>
        faWierszXml(
          line,
          computed.before.lines.length + index + 1,
          currency,
          invoice.fxRateMicro,
          false,
        ),
      );
      lines = [...beforeRows, ...afterRows].join("");
    } else {
      lines = totals.lines
        .map((line, index) =>
          faWierszXml(line, index + 1, currency, invoice.fxRateMicro, false),
        )
        .join("");
    }
  }

  const correctionBlock = correction
    ? [
        ...(correction.reason
          ? [element("PrzyczynaKorekty", correction.reason)]
          : []),
        element("TypKorekty", correction.typKorekty),
        "<DaneFaKorygowanej>",
        element("DataWystFaKorygowanej", correction.correctedIssueDate),
        element("NrFaKorygowanej", correction.correctedNumber),
        ...(correction.correctedKsefNumber
          ? [
              element("NrKSeF", 1),
              element("NrKSeFFaKorygowanej", correction.correctedKsefNumber),
            ]
          : [element("NrKSeFN", 1)]),
        "</DaneFaKorygowanej>",
        ...(correction.sellerBefore
          ? [
              "<Podmiot1K>",
              "<DaneIdentyfikacyjne>",
              element("NIP", correction.sellerBefore.nip),
              element("Nazwa", correction.sellerBefore.name),
              "</DaneIdentyfikacyjne>",
              addressXml(
                correction.sellerBefore.addressLine1,
                correction.sellerBefore.addressLine2,
              ),
              "</Podmiot1K>",
            ]
          : []),
        ...(correction.buyerBefore
          ? [
              "<Podmiot2K>",
              "<DaneIdentyfikacyjne>",
              correction.buyerBefore.nip
                ? element("NIP", correction.buyerBefore.nip)
                : element("BrakID", 1),
              element("Nazwa", correction.buyerBefore.name),
              "</DaneIdentyfikacyjne>",
              ...(correction.buyerBefore.addressLine1
                ? [
                    addressXml(
                      correction.buyerBefore.addressLine1,
                      correction.buyerBefore.addressLine2,
                    ),
                  ]
                : []),
              element("IDNabywcy", "SALDO-KOR"),
              "</Podmiot2K>",
            ]
          : []),
        ...(correction.p15BeforeMinor !== null &&
        correction.p15BeforeMinor !== undefined
          ? [element("P_15ZK", formatMinor(correction.p15BeforeMinor))]
          : []),
      ].join("")
    : "";

  const advanceRefsXml = fakturaZaliczkowaXml(
    advance?.priorAdvanceRefs ?? correction?.priorAdvanceRefs ?? [],
  );
  const zamowienie =
    advance?.kind === "advance"
      ? zamowienieXml(advance.orderGrossMinor, null, advance.orderLines)
      : correction && targetKind === "advance" && correction.orderAfterLines
        ? zamowienieXml(
            correction.orderGrossAfterMinor ?? 0,
            correction.orderBeforeLines ?? null,
            correction.orderAfterLines,
          )
        : "";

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
    ...(correction?.buyerBefore ? [element("IDNabywcy", "SALDO-KOR")] : []),
    element("JST", 2),
    element("GV", 2),
    "</Podmiot2>",
    "<Fa>",
    element("KodWaluty", currency),
    element("P_1", invoice.issueDate),
    element("P_2", invoice.number),
    ...(invoice.saleDate ? [element("P_6", invoice.saleDate)] : []),
    summaries,
    element("P_15", formatMinor(p15)),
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
    element("RodzajFaktury", rodzajFaktury),
    correctionBlock,
    advanceRefsXml,
    lines,
    zamowienie,
    "</Fa>",
    "</Faktura>",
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
  return buildFa3Xml(invoice, createdAt, null);
}

/**
 * Generate the FA(3) XML for a corrective invoice (RodzajFaktury=KOR).
 * `invoice.lines` is the after-state; summaries and P_15 are signed
 * differences; rows use the before/after (StanPrzed) method.
 * DaneFaKorygowanej points at the root original invoice, with
 * NrKSeF/NrKSeFFaKorygowanej when it was issued in KSeF and NrKSeFN=1
 * when it was issued outside KSeF. See docs/KSEF_CORRECTIONS.md.
 */
export function generateCorrectionFa3Xml(
  invoice: SalesInvoiceInput & { readonly number: string },
  correction: CorrectionXmlData,
  createdAt: Date,
): string {
  return buildFa3Xml(invoice, createdAt, correction);
}

/**
 * FA(3) advance invoice (RodzajFaktury=ZAL, art. 106f): P_6 is the
 * advance receipt date when it differs from P_1 (carried in
 * invoice.saleDate), P_13/P_14/P_15 refer only to the advance amount,
 * FaWiersz is omitted and Zamowienie (last element) carries the order.
 * The ZAL completing the order to 100% also references earlier advance
 * invoices in FakturaZaliczkowa. See docs/INVENTORY_ADVANCES.md.
 */
export function generateAdvanceFa3Xml(
  invoice: SalesInvoiceInput & { readonly number: string },
  advance: AdvanceXmlData,
  createdAt: Date,
): string {
  return buildFa3Xml(invoice, createdAt, null, advance);
}

/**
 * FA(3) settlement invoice (RodzajFaktury=ROZ, art. 106f ust. 3):
 * P_13/P_14/P_15 refer only to the remainder after advances, FaWiersz
 * carries the full transaction values, Zamowienie is omitted and
 * FakturaZaliczkowa lists every prior advance invoice. A zero ROZ
 * after a 100% advance omits the summaries and carries P_15 = 0.00.
 */
export function generateSettlementFa3Xml(
  invoice: SalesInvoiceInput & { readonly number: string },
  advance: AdvanceXmlData,
  createdAt: Date,
): string {
  return buildFa3Xml(invoice, createdAt, null, advance);
}
