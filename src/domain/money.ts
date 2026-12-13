/**
 * Money is always stored as an integer count of minor units (grosze, cents).
 * Floating point must never touch a financial amount.
 */
import { CURRENCIES, type CurrencyCode } from "./currencies.ts";

export type Currency = CurrencyCode;

export interface Money {
  readonly minor: number;
  readonly currency: Currency;
}

export function money(minor: number, currency: Currency = "PLN"): Money {
  if (!Number.isSafeInteger(minor)) {
    throw new Error(`Money minor units must be a safe integer, got ${minor}`);
  }
  return { minor, currency };
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.minor + b.minor, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.minor - b.minor, a.currency);
}

export function isZero(a: Money): boolean {
  return a.minor === 0;
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
}

export function formatMoney(a: Money, locale = "pl-PL"): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: a.currency,
  }).format(a.minor / 10 ** CURRENCIES[a.currency].minorUnits);
}
