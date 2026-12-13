import type { Pool } from "pg";
import {
  convertInvoiceAmounts,
  rateToMicro,
  vatFxRateDate,
  type CurrencyCode,
  type FxConversion,
} from "@/domain/currencies";

export interface CachedFxRate {
  readonly currency: CurrencyCode;
  readonly rateMicro: number;
  readonly rateDate: string;
  readonly tableNo: string;
}

/**
 * Exact-date NBP table-A rate from the local cache. VAT conversion
 * needs the rate announced on a specific working day; silently using
 * a neighbouring day's rate would misstate the tax base, so a missing
 * exact date returns null and callers surface an explicit error.
 */
export async function cachedFxRate(
  pool: Pool,
  currency: CurrencyCode,
  rateDate: string,
): Promise<CachedFxRate | null> {
  if (currency === "PLN") {
    return { currency, rateMicro: 1_000_000, rateDate, tableNo: "PLN" };
  }
  const { rows } = await pool.query(
    `select currency_code, mid_rate, table_no, effective_date::text as effective_date
       from fx_rates
      where currency_code = $1 and effective_date = $2::date
      order by fetched_at desc
      limit 1`,
    [currency, rateDate],
  );
  const row = rows[0] as
    | { currency_code: string; mid_rate: string | number; table_no: string; effective_date: string }
    | undefined;
  if (!row) return null;
  return {
    currency,
    rateMicro: rateToMicro(String(row.mid_rate)),
    rateDate: row.effective_date,
    tableNo: row.table_no,
  };
}

/** Latest cached rate on or before a date — for valuation/exposure only. */
export async function latestFxRate(
  pool: Pool,
  currency: CurrencyCode,
  asOf: string,
): Promise<CachedFxRate | null> {
  if (currency === "PLN") {
    return { currency, rateMicro: 1_000_000, rateDate: asOf, tableNo: "PLN" };
  }
  const { rows } = await pool.query(
    `select currency_code, mid_rate, table_no, effective_date::text as effective_date
       from fx_rates
      where currency_code = $1 and effective_date <= $2::date
      order by effective_date desc, fetched_at desc
      limit 1`,
    [currency, asOf],
  );
  const row = rows[0] as
    | { currency_code: string; mid_rate: string | number; table_no: string; effective_date: string }
    | undefined;
  if (!row) return null;
  return {
    currency,
    rateMicro: rateToMicro(String(row.mid_rate)),
    rateDate: row.effective_date,
    tableNo: row.table_no,
  };
}

export async function latestFxRates(
  pool: Pool,
  asOf: string,
): Promise<Map<CurrencyCode, CachedFxRate>> {
  const result = new Map<CurrencyCode, CachedFxRate>();
  for (const currency of ["EUR", "USD"] as const) {
    const rate = await latestFxRate(pool, currency, asOf);
    if (rate) result.set(currency, rate);
  }
  return result;
}

export type InvoiceFxResult =
  | { readonly ok: true; readonly conversion: FxConversion }
  | { readonly ok: false; readonly currency: CurrencyCode; readonly rateDate: string };

/**
 * Convert invoice amounts to PLN at the art. 31a VAT rate. Foreign
 * currency without the exact cached NBP rate is an explicit failure —
 * the caller must not store a guessed conversion.
 */
export async function convertInvoiceForVat(
  pool: Pool,
  input: {
    readonly currency: CurrencyCode;
    readonly issueDate: string;
    readonly taxPointDate?: string | null;
    readonly netMinor: number;
    readonly vatMinor: number;
    readonly grossMinor: number;
  },
): Promise<InvoiceFxResult> {
  const rateDate = vatFxRateDate({
    issueDate: input.issueDate,
    taxPointDate: input.taxPointDate ?? null,
  });
  const rate = await cachedFxRate(pool, input.currency, rateDate);
  if (!rate) return { ok: false, currency: input.currency, rateDate };
  const conversion = convertInvoiceAmounts({
    currency: input.currency,
    netMinor: input.netMinor,
    vatMinor: input.vatMinor,
    grossMinor: input.grossMinor,
    rateMicro: rate.rateMicro,
    rateDate: rate.rateDate,
    tableNo: input.currency === "PLN" ? null : rate.tableNo,
  });
  if (!conversion) return { ok: false, currency: input.currency, rateDate };
  return { ok: true, conversion };
}

export interface PurchaseFxFields {
  readonly fxRateMicro: number | null;
  readonly fxRateDate: string | null;
  readonly fxTableNo: string | null;
  readonly baseNetMinor: number | null;
  readonly baseVatMinor: number | null;
  readonly baseGrossMinor: number | null;
}

/**
 * Purchase-invoice PLN equivalents. Unlike sales creation, extraction
 * must not lose a confirmed document just because the NBP table is not
 * cached yet: foreign rows are stored explicitly unvalued (NULL base
 * amounts) and tax/accounting skip them with a warning until the rate
 * is available and the document is re-confirmed/backfilled.
 */
export async function purchaseFxFields(
  pool: Pool,
  input: {
    readonly currency: string | null;
    readonly issueDate: string | null;
    readonly saleDate: string | null;
    readonly netMinor: number | null;
    readonly vatMinor: number | null;
    readonly grossMinor: number | null;
  },
): Promise<PurchaseFxFields> {
  const currency =
    input.currency === "EUR" || input.currency === "USD"
      ? input.currency
      : "PLN";
  const issueDate = input.issueDate ?? input.saleDate;
  if (!issueDate || input.netMinor === null || input.grossMinor === null) {
    return {
      fxRateMicro: currency === "PLN" ? 1_000_000 : null,
      fxRateDate: issueDate,
      fxTableNo: null,
      baseNetMinor: currency === "PLN" ? input.netMinor : null,
      baseVatMinor: currency === "PLN" ? input.vatMinor : null,
      baseGrossMinor: currency === "PLN" ? input.grossMinor : null,
    };
  }
  const result = await convertInvoiceForVat(pool, {
    currency,
    issueDate,
    taxPointDate: input.saleDate,
    netMinor: input.netMinor,
    vatMinor: input.vatMinor ?? 0,
    grossMinor: input.grossMinor,
  });
  if (!result.ok) {
    return {
      fxRateMicro: null,
      fxRateDate: result.rateDate,
      fxTableNo: null,
      baseNetMinor: null,
      baseVatMinor: null,
      baseGrossMinor: null,
    };
  }
  return {
    fxRateMicro: result.conversion.rateMicro,
    fxRateDate: result.conversion.rateDate,
    fxTableNo: result.conversion.tableNo,
    baseNetMinor: result.conversion.netPlnMinor,
    baseVatMinor: input.vatMinor === null ? null : result.conversion.vatPlnMinor,
    baseGrossMinor: result.conversion.grossPlnMinor,
  };
}
