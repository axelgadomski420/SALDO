import { isWorkingDay } from "./tax/calendar.ts";

/**
 * Multi-currency domain (Etap V).
 *
 * Amounts are integer minor units in their own currency. Exchange rates
 * are integer micro-PLN per one major unit (4.312300 PLN/EUR is stored
 * as 4_312_300), so conversion is exact BigInt arithmetic with one
 * explicit round-half-up at the end — floats never touch money.
 */

export const CURRENCIES = {
  PLN: { code: "PLN", minorUnits: 2, namePl: "złoty polski", nameEn: "Polish złoty" },
  EUR: { code: "EUR", minorUnits: 2, namePl: "euro", nameEn: "euro" },
  USD: { code: "USD", minorUnits: 2, namePl: "dolar amerykański", nameEn: "US dollar" },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;
export const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && value in CURRENCIES;
}

export function normalizeCurrency(value: unknown): CurrencyCode | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return isCurrencyCode(code) ? code : null;
}

/** NBP table A publishes rates such as 4.3123; store six decimal places. */
export function rateToMicro(rate: number | string): number {
  const text = typeof rate === "number" ? rate.toFixed(6) : rate.trim().replace(",", ".");
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!match) throw new Error(`Invalid exchange rate: ${rate}`);
  const micro = Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"));
  if (!Number.isSafeInteger(micro) || micro <= 0) {
    throw new Error(`Invalid exchange rate: ${rate}`);
  }
  return micro;
}

export function microToRate(rateMicro: number): number {
  return rateMicro / 1_000_000;
}

function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = (abs * 2n + denominator) / (denominator * 2n);
  return negative ? -rounded : rounded;
}

/**
 * Convert minor units of `currency` to PLN grosze at an NBP micro-rate.
 * PLN itself is identity and needs no rate.
 */
export function convertToPlnMinor(
  amountMinor: number,
  currency: CurrencyCode,
  rateMicro: number | null,
): number | null {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new Error("Amount minor units must be a safe integer.");
  }
  if (currency === "PLN") return amountMinor;
  if (rateMicro === null) return null;
  if (!Number.isSafeInteger(rateMicro) || rateMicro <= 0) {
    throw new Error("Exchange rate micro value must be a positive integer.");
  }
  const fromMinor = 10n ** BigInt(CURRENCIES[currency].minorUnits);
  const toMinor = 10n ** BigInt(CURRENCIES.PLN.minorUnits);
  const converted = divRoundHalfUp(
    BigInt(amountMinor) * BigInt(rateMicro) * toMinor,
    1_000_000n * fromMinor,
  );
  const result = Number(converted);
  if (!Number.isSafeInteger(result)) throw new Error("Converted amount exceeds safe integer range.");
  return result;
}

export interface FxConversion {
  readonly currency: CurrencyCode;
  readonly rateMicro: number;
  readonly rateDate: string;
  readonly tableNo: string | null;
  readonly netPlnMinor: number | null;
  readonly vatPlnMinor: number | null;
  readonly grossPlnMinor: number | null;
}

export function convertInvoiceAmounts(input: {
  readonly currency: CurrencyCode;
  readonly netMinor: number;
  readonly vatMinor: number;
  readonly grossMinor: number;
  readonly rateMicro: number | null;
  readonly rateDate: string;
  readonly tableNo?: string | null;
}): FxConversion | null {
  if (input.currency !== "PLN" && input.rateMicro === null) return null;
  const rateMicro = input.currency === "PLN" ? 1_000_000 : (input.rateMicro as number);
  return {
    currency: input.currency,
    rateMicro,
    rateDate: input.rateDate,
    tableNo: input.tableNo ?? null,
    netPlnMinor: convertToPlnMinor(input.netMinor, input.currency, rateMicro),
    vatPlnMinor: convertToPlnMinor(input.vatMinor, input.currency, rateMicro),
    grossPlnMinor: convertToPlnMinor(input.grossMinor, input.currency, rateMicro),
  };
}

function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/** Last Polish working day strictly before `date` (weekends + holidays). */
export function previousWorkingDay(date: string): string {
  let candidate = addDays(date, -1);
  while (!isWorkingDay(candidate)) candidate = addDays(candidate, -1);
  return candidate;
}

/**
 * VAT exchange-rate date under art. 31a of the Polish VAT Act:
 * - invoice issued before the tax point: last working day before issue;
 * - otherwise: last working day before the tax point.
 * The relevant anchor is therefore the earlier of issue date and tax
 * point (sale/service date when known).
 */
export function vatFxRateDate(input: {
  readonly issueDate: string;
  readonly taxPointDate?: string | null;
}): string {
  const taxPoint = input.taxPointDate ?? input.issueDate;
  const anchor = input.issueDate < taxPoint ? input.issueDate : taxPoint;
  return previousWorkingDay(anchor);
}

export interface RealizedFxDifference {
  readonly currency: CurrencyCode;
  readonly amountMinor: number;
  readonly bookedPlnMinor: number;
  readonly settledPlnMinor: number;
  /** Positive = gain for a receivable / loss sign is interpreted by caller. */
  readonly differencePlnMinor: number;
  readonly direction: "gain" | "loss" | "none";
  readonly proposal: {
    readonly debitAccount: string;
    readonly creditAccount: string;
    readonly amountPlnMinor: number;
    readonly justificationPl: string;
    readonly justificationEn: string;
  } | null;
}

/**
 * Realized FX difference when an invoice booked at one NBP rate is
 * settled at another. For a sales receivable, settlement above the
 * booked PLN value is a gain (Wn Bank / Ma Przychody finansowe 750);
 * below it is a loss (Wn Koszty finansowe 751 / Ma Rozrachunki 200).
 * For a purchase payable the signs reverse. This returns a posting
 * *proposal* only — booking still goes through human approval or a
 * mandate, exactly like every other proposal.
 */
export function realizedFxDifference(input: {
  readonly kind: "receivable" | "payable";
  readonly currency: CurrencyCode;
  readonly amountMinor: number;
  readonly bookedRateMicro: number;
  readonly settlementRateMicro: number;
}): RealizedFxDifference {
  const bookedPlnMinor = convertToPlnMinor(
    input.amountMinor,
    input.currency,
    input.bookedRateMicro,
  ) as number;
  const settledPlnMinor = convertToPlnMinor(
    input.amountMinor,
    input.currency,
    input.settlementRateMicro,
  ) as number;
  const rawDifference = settledPlnMinor - bookedPlnMinor;
  const gain =
    input.kind === "receivable" ? rawDifference : -rawDifference;
  const direction = gain > 0 ? "gain" : gain < 0 ? "loss" : "none";
  const amount = Math.abs(gain);
  const proposal =
    direction === "none"
      ? null
      : direction === "gain"
        ? {
            debitAccount: input.kind === "receivable" ? "130" : "201",
            creditAccount: "750",
            amountPlnMinor: amount,
            justificationPl: `Dodatnia zrealizowana różnica kursowa ${input.currency} przy rozliczeniu faktury.`,
            justificationEn: `Positive realized ${input.currency} exchange difference on invoice settlement.`,
          }
        : {
            debitAccount: "751",
            creditAccount: input.kind === "receivable" ? "200" : "130",
            amountPlnMinor: amount,
            justificationPl: `Ujemna zrealizowana różnica kursowa ${input.currency} przy rozliczeniu faktury.`,
            justificationEn: `Negative realized ${input.currency} exchange difference on invoice settlement.`,
          };
  return {
    currency: input.currency,
    amountMinor: input.amountMinor,
    bookedPlnMinor,
    settledPlnMinor,
    differencePlnMinor: gain,
    direction,
    proposal,
  };
}

export interface CurrencyExposureItem {
  readonly currency: CurrencyCode;
  readonly receivableMinor: number;
  readonly payableMinor: number;
  readonly cashMinor: number;
  readonly netMinor: number;
  readonly rateMicro: number | null;
  readonly rateDate: string | null;
  readonly tableNo: string | null;
  /** Null when no rate is cached — explicitly unvalued, never zero. */
  readonly netPlnMinor: number | null;
}

export function currencyExposure(
  items: readonly {
    readonly currency: CurrencyCode;
    readonly receivableMinor?: number;
    readonly payableMinor?: number;
    readonly cashMinor?: number;
  }[],
  rates: ReadonlyMap<
    CurrencyCode,
    { readonly rateMicro: number; readonly rateDate: string; readonly tableNo: string | null }
  >,
): CurrencyExposureItem[] {
  const byCurrency = new Map<CurrencyCode, { receivable: number; payable: number; cash: number }>();
  for (const item of items) {
    const entry = byCurrency.get(item.currency) ?? { receivable: 0, payable: 0, cash: 0 };
    entry.receivable += item.receivableMinor ?? 0;
    entry.payable += item.payableMinor ?? 0;
    entry.cash += item.cashMinor ?? 0;
    byCurrency.set(item.currency, entry);
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, entry]) => {
      const netMinor = entry.cash + entry.receivable - entry.payable;
      const rate = currency === "PLN"
        ? { rateMicro: 1_000_000, rateDate: null, tableNo: null }
        : rates.get(currency);
      return {
        currency,
        receivableMinor: entry.receivable,
        payableMinor: entry.payable,
        cashMinor: entry.cash,
        netMinor,
        rateMicro: rate?.rateMicro ?? null,
        rateDate: rate?.rateDate ?? null,
        tableNo: rate?.tableNo ?? null,
        netPlnMinor: convertToPlnMinor(netMinor, currency, rate?.rateMicro ?? null),
      };
    });
}
