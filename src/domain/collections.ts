/**
 * SALDO COLLECTIONS domain: deterministic late-payment interest,
 * statutory recovery compensation, reminder sequences and payment
 * allocation. Money is integer grosze; rates are basis points.
 *
 * Rate tables are seeded ONLY from verified official notices
 * (docs/COLLECTIONS.md). A day outside the seeded range is an explicit
 * missing-rate result — SALDO never extrapolates a statutory rate.
 */

export type InterestKind = "commercial" | "commercial-healthcare" | "statutory";

export interface InterestRatePeriod {
  readonly kind: InterestKind;
  readonly validFrom: string; // YYYY-MM-DD inclusive
  readonly validTo: string; // YYYY-MM-DD inclusive
  readonly rateBps: number;
  readonly source: string;
}

/**
 * Commercial-transaction interest (NBP reference +10 pp, public
 * healthcare debtor +8 pp; half-year fixing on 1 Jan / 1 Jul):
 *  H1 2025 15.75/13.75, H2 2025 15.25/13.25 (M.P. 2025 poz. 602),
 *  H1 2026 14.00/12.00 (M.P. 2025 poz. 1257),
 *  H2 2026 13.75/11.75 (M.P. 2026 poz. 642).
 * Statutory interest for delay (art. 481 §2 KC, NBP reference +5.5 pp)
 * follows reference-rate changes; latest notice M.P. 2026 poz. 367
 * (9.25% from 2026-03-05). Seeded through 2026-12-31; 2027+ is an
 * explicit missing rate until the next notice is verified.
 */
export const INTEREST_RATES: readonly InterestRatePeriod[] = [
  { kind: "commercial", validFrom: "2025-01-01", validTo: "2025-06-30", rateBps: 1575, source: "ustawa z 8.03.2013, stopa referencyjna NBP 5,75% + 10 pp (półrocze I 2025)" },
  { kind: "commercial-healthcare", validFrom: "2025-01-01", validTo: "2025-06-30", rateBps: 1375, source: "ustawa z 8.03.2013, stopa referencyjna NBP 5,75% + 8 pp (półrocze I 2025)" },
  { kind: "commercial", validFrom: "2025-07-01", validTo: "2025-12-31", rateBps: 1525, source: "M.P. 2025 poz. 602" },
  { kind: "commercial-healthcare", validFrom: "2025-07-01", validTo: "2025-12-31", rateBps: 1325, source: "M.P. 2025 poz. 602" },
  { kind: "commercial", validFrom: "2026-01-01", validTo: "2026-06-30", rateBps: 1400, source: "M.P. 2025 poz. 1257" },
  { kind: "commercial-healthcare", validFrom: "2026-01-01", validTo: "2026-06-30", rateBps: 1200, source: "M.P. 2025 poz. 1257" },
  { kind: "commercial", validFrom: "2026-07-01", validTo: "2026-12-31", rateBps: 1375, source: "M.P. 2026 poz. 642" },
  { kind: "commercial-healthcare", validFrom: "2026-07-01", validTo: "2026-12-31", rateBps: 1175, source: "M.P. 2026 poz. 642" },
  { kind: "statutory", validFrom: "2025-01-01", validTo: "2025-05-07", rateBps: 1125, source: "art. 481 §2 KC, stopa referencyjna NBP 5,75% + 5,5 pp" },
  { kind: "statutory", validFrom: "2025-05-08", validTo: "2025-07-02", rateBps: 1075, source: "art. 481 §2 KC, stopa referencyjna NBP 5,25% + 5,5 pp" },
  { kind: "statutory", validFrom: "2025-07-03", validTo: "2025-09-03", rateBps: 1050, source: "art. 481 §2 KC, stopa referencyjna NBP 5,00% + 5,5 pp" },
  { kind: "statutory", validFrom: "2025-09-04", validTo: "2025-10-08", rateBps: 1025, source: "art. 481 §2 KC, stopa referencyjna NBP 4,75% + 5,5 pp" },
  { kind: "statutory", validFrom: "2025-10-09", validTo: "2025-11-05", rateBps: 1000, source: "art. 481 §2 KC, stopa referencyjna NBP 4,50% + 5,5 pp" },
  { kind: "statutory", validFrom: "2025-11-06", validTo: "2025-12-03", rateBps: 975, source: "art. 481 §2 KC, stopa referencyjna NBP 4,25% + 5,5 pp" },
  { kind: "statutory", validFrom: "2025-12-04", validTo: "2026-03-04", rateBps: 950, source: "art. 481 §2 KC, stopa referencyjna NBP 4,00% + 5,5 pp" },
  { kind: "statutory", validFrom: "2026-03-05", validTo: "2026-12-31", rateBps: 925, source: "M.P. 2026 poz. 367" },
];

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function diffDays(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
}

export interface InterestSegment {
  readonly from: string;
  readonly to: string;
  readonly days: number;
  readonly rateBps: number;
  readonly source: string;
  readonly principalMinor: number;
  readonly interestMinor: number;
}

export type InterestResult =
  | {
      readonly ok: true;
      readonly totalMinor: number;
      readonly days: number;
      readonly segments: readonly InterestSegment[];
    }
  | { readonly ok: false; readonly missingFrom: string; readonly missingTo: string };

/**
 * Interest for delay: from the day AFTER the due date through the
 * calculation/payment date inclusive, split at every rate change,
 * principal × rate × days / 365, each segment rounded half-up to the
 * grosz (BigInt arithmetic, no floats).
 */
export function calculateInterest(input: {
  principalMinor: number;
  dueDate: string;
  asOf: string;
  kind: InterestKind;
  rates?: readonly InterestRatePeriod[];
}): InterestResult {
  const rates = input.rates ?? INTEREST_RATES;
  const from = addDays(input.dueDate, 1);
  if (input.principalMinor <= 0 || diffDays(from, input.asOf) < 0) {
    return { ok: true, totalMinor: 0, days: 0, segments: [] };
  }
  const segments: InterestSegment[] = [];
  let cursor = from;
  while (diffDays(cursor, input.asOf) >= 0) {
    const period = rates.find(
      (r) => r.kind === input.kind && r.validFrom <= cursor && cursor <= r.validTo,
    );
    if (!period) {
      return { ok: false, missingFrom: cursor, missingTo: input.asOf };
    }
    const segmentTo = period.validTo < input.asOf ? period.validTo : input.asOf;
    const days = diffDays(cursor, segmentTo) + 1;
    // half-up: (principal * bps * days * 2 + denom) / (2*denom)
    const numerator =
      BigInt(input.principalMinor) * BigInt(period.rateBps) * BigInt(days);
    const denominator = 10_000n * 365n;
    const interestMinor = Number((numerator * 2n + denominator) / (denominator * 2n));
    segments.push({
      from: cursor,
      to: segmentTo,
      days,
      rateBps: period.rateBps,
      source: period.source,
      principalMinor: input.principalMinor,
      interestMinor,
    });
    cursor = addDays(segmentTo, 1);
  }
  return {
    ok: true,
    totalMinor: segments.reduce((s, x) => s + x.interestMinor, 0),
    days: segments.reduce((s, x) => s + x.days, 0),
    segments,
  };
}

/**
 * Art. 10 ust. 1 of the 2013 act: flat recovery-cost compensation per
 * commercial transaction, by the value of the monetary performance.
 */
export function compensationEur(performanceMinor: number): 40 | 70 | 100 {
  if (performanceMinor <= 500_000) return 40;
  if (performanceMinor < 5_000_000) return 70;
  return 100;
}

/** EUR amount converted at an NBP mid rate given in micro-PLN. */
export function compensationPlnMinor(eur: number, rateMicro: number): number {
  const numerator = BigInt(eur) * 100n * BigInt(rateMicro);
  return Number((numerator * 2n + 1_000_000n) / 2_000_000n);
}

/**
 * Art. 10 ust. 1a: conversion uses the NBP average EUR rate of the
 * last working day of the month preceding the month in which the
 * performance became due. Returns the month whose last cached table-A
 * rate must be used (the cache holds working days only).
 */
export function compensationRateMonth(dueDate: string): string {
  const [y, m] = dueDate.split("-").map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1));
  return prev.toISOString().slice(0, 7);
}

export type AllocationBucket = "costs" | "interest" | "principal";
export const ALLOCATION_ORDERS: readonly string[] = [
  "costs-interest-principal",
  "interest-costs-principal",
  "principal-interest-costs",
  "principal-costs-interest",
];

export interface AllocationResult {
  readonly costsMinor: number;
  readonly interestMinor: number;
  readonly principalMinor: number;
  readonly unallocatedMinor: number;
}

/**
 * Partial-payment allocation in the configured order (default
 * costs → interest → principal, mirroring art. 451 KC practice when
 * the debtor does not indicate otherwise).
 */
export function allocatePayment(input: {
  amountMinor: number;
  openCostsMinor: number;
  openInterestMinor: number;
  openPrincipalMinor: number;
  order: string;
}): AllocationResult {
  const open: Record<AllocationBucket, number> = {
    costs: Math.max(0, input.openCostsMinor),
    interest: Math.max(0, input.openInterestMinor),
    principal: Math.max(0, input.openPrincipalMinor),
  };
  const order = (
    ALLOCATION_ORDERS.includes(input.order)
      ? input.order
      : "costs-interest-principal"
  ).split("-") as AllocationBucket[];
  const result: Record<AllocationBucket, number> = {
    costs: 0, interest: 0, principal: 0,
  };
  let remaining = Math.max(0, input.amountMinor);
  for (const bucket of order) {
    const take = Math.min(remaining, open[bucket]);
    result[bucket] = take;
    remaining -= take;
  }
  return {
    costsMinor: result.costs,
    interestMinor: result.interest,
    principalMinor: result.principal,
    unallocatedMinor: remaining,
  };
}

export type ReminderTone = "friendly" | "firm" | "final";

export interface ReminderStep {
  readonly offsetDays: number; // relative to due date; negative = before
  readonly tone: ReminderTone;
  readonly subjectPl: string;
  readonly subjectEn: string;
  readonly bodyPl: string;
  readonly bodyEn: string;
}

const PLACEHOLDERS =
  "{numer} {kwota} {termin} {kontrahent} {dni} {odsetki} {razem}";

export const DEFAULT_REMINDER_STEPS: readonly ReminderStep[] = [
  {
    offsetDays: -3, tone: "friendly",
    subjectPl: "Przypomnienie o płatności — faktura {numer}",
    subjectEn: "Payment reminder — invoice {numer}",
    bodyPl: `Dzień dobry,\n\nprzypominamy, że termin płatności faktury {numer} na kwotę {kwota} upływa {termin}. Jeśli płatność została już wykonana, prosimy zignorować tę wiadomość.\n\nZ poważaniem`,
    bodyEn: `Hello,\n\nthis is a reminder that invoice {numer} for {kwota} is due on {termin}. If you have already paid, please ignore this message.\n\nKind regards`,
  },
  {
    offsetDays: 0, tone: "friendly",
    subjectPl: "Termin płatności faktury {numer} — dziś",
    subjectEn: "Invoice {numer} is due today",
    bodyPl: `Dzień dobry,\n\ndziś upływa termin płatności faktury {numer} na kwotę {kwota}. Prosimy o terminową zapłatę.\n\nZ poważaniem`,
    bodyEn: `Hello,\n\ninvoice {numer} for {kwota} is due today. Please arrange payment on time.\n\nKind regards`,
  },
  {
    offsetDays: 7, tone: "firm",
    subjectPl: "Faktura {numer} po terminie płatności",
    subjectEn: "Invoice {numer} is overdue",
    bodyPl: `Dzień dobry,\n\nfaktura {numer} na kwotę {kwota} jest {dni} dni po terminie płatności ({termin}). Prosimy o niezwłoczną zapłatę. Odsetki za opóźnienie wynoszą obecnie {odsetki}, łącznie do zapłaty {razem}.\n\nZ poważaniem`,
    bodyEn: `Hello,\n\ninvoice {numer} for {kwota} is {dni} days overdue (due {termin}). Please pay without delay. Late-payment interest currently amounts to {odsetki}, total payable {razem}.\n\nKind regards`,
  },
  {
    offsetDays: 21, tone: "firm",
    subjectPl: "Ponowne wezwanie — faktura {numer}",
    subjectEn: "Second reminder — invoice {numer}",
    bodyPl: `Dzień dobry,\n\nmimo wcześniejszego przypomnienia faktura {numer} ({kwota}, termin {termin}) pozostaje nieopłacona od {dni} dni. Łącznie z odsetkami {odsetki} do zapłaty pozostaje {razem}. Prosimy o zapłatę w ciągu 7 dni albo kontakt w sprawie planu spłaty.\n\nZ poważaniem`,
    bodyEn: `Hello,\n\ndespite our earlier reminder, invoice {numer} ({kwota}, due {termin}) remains unpaid for {dni} days. Including interest of {odsetki}, the total payable is {razem}. Please pay within 7 days or contact us about a repayment plan.\n\nKind regards`,
  },
  {
    offsetDays: 45, tone: "final",
    subjectPl: "Ostateczne wezwanie do zapłaty — faktura {numer}",
    subjectEn: "Final demand for payment — invoice {numer}",
    bodyPl: `Dzień dobry,\n\nostatecznie wzywamy do zapłaty faktury {numer} ({kwota}, termin {termin}, {dni} dni po terminie) wraz z odsetkami {odsetki}; łącznie {razem}. Brak zapłaty w ciągu 7 dni spowoduje przekazanie sprawy do windykacji zewnętrznej albo na drogę sądową, co może obciążyć Państwa dodatkowymi kosztami.\n\nZ poważaniem`,
    bodyEn: `Hello,\n\nwe hereby make a final demand for payment of invoice {numer} ({kwota}, due {termin}, {dni} days overdue) plus interest of {odsetki}; total {razem}. Failure to pay within 7 days will result in referral to external debt collection or court proceedings, which may incur additional costs.\n\nKind regards`,
  },
];

export function renderTemplate(
  template: string,
  values: Record<string, string>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    values[key] ?? match,
  );
}

export function validateReminderSteps(raw: unknown): ReminderStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 12) return null;
  const steps: ReminderStep[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const row = item as Record<string, unknown>;
    const offsetDays = row.offsetDays;
    if (
      typeof offsetDays !== "number" || !Number.isInteger(offsetDays) ||
      offsetDays < -60 || offsetDays > 365 || seen.has(offsetDays)
    ) return null;
    seen.add(offsetDays);
    const tone = row.tone;
    if (tone !== "friendly" && tone !== "firm" && tone !== "final") return null;
    const subjectPl = typeof row.subjectPl === "string" ? row.subjectPl.trim() : "";
    const bodyPl = typeof row.bodyPl === "string" ? row.bodyPl.trim() : "";
    if (!subjectPl || !bodyPl || subjectPl.length > 300 || bodyPl.length > 5000) {
      return null;
    }
    steps.push({
      offsetDays, tone, subjectPl, bodyPl,
      subjectEn: typeof row.subjectEn === "string" && row.subjectEn.trim()
        ? row.subjectEn.trim() : subjectPl,
      bodyEn: typeof row.bodyEn === "string" && row.bodyEn.trim()
        ? row.bodyEn.trim() : bodyPl,
    });
  }
  return steps.sort((a, b) => a.offsetDays - b.offsetDays);
}

export { PLACEHOLDERS as REMINDER_PLACEHOLDERS };

export interface AgingBuckets {
  readonly currentMinor: number;
  readonly d1_30Minor: number;
  readonly d31_60Minor: number;
  readonly d61_90Minor: number;
  readonly over90Minor: number;
}

export function agingBuckets(
  items: readonly { dueDate: string; openMinor: number }[],
  asOf: string,
): AgingBuckets {
  const buckets: AgingBuckets = {
    currentMinor: 0, d1_30Minor: 0, d31_60Minor: 0, d61_90Minor: 0,
    over90Minor: 0,
  };
  const mutable = { ...buckets };
  for (const item of items) {
    if (item.openMinor <= 0) continue;
    const overdue = diffDays(item.dueDate, asOf);
    if (overdue <= 0) mutable.currentMinor += item.openMinor;
    else if (overdue <= 30) mutable.d1_30Minor += item.openMinor;
    else if (overdue <= 60) mutable.d31_60Minor += item.openMinor;
    else if (overdue <= 90) mutable.d61_90Minor += item.openMinor;
    else mutable.over90Minor += item.openMinor;
  }
  return mutable;
}

/**
 * VAT bad-debt relief (art. 89a): irrecoverability is substantiated
 * when the receivable was not settled or disposed of within 90 days
 * of the payment deadline. Eligibility day = due date + 91 (the first
 * day the 90-day window has fully elapsed unpaid).
 */
export function badDebtReliefDate(dueDate: string): string {
  return addDays(dueDate, 91);
}

export function badDebtReliefEligible(input: {
  dueDate: string;
  issueDate: string;
  asOf: string;
  openMinor: number;
}): { eligible: boolean; reliefDate: string; reason: string } {
  const reliefDate = badDebtReliefDate(input.dueDate);
  if (input.openMinor <= 0) {
    return { eligible: false, reliefDate, reason: "Należność rozliczona — brak podstaw do ulgi." };
  }
  // 3 years from the end of the issue year (art. 89a ust. 2 pkt 5).
  const limit = `${Number(input.issueDate.slice(0, 4)) + 3}-12-31`;
  if (input.asOf > limit) {
    return { eligible: false, reliefDate, reason: `Upłynęły 3 lata od końca roku wystawienia faktury (limit ${limit}).` };
  }
  if (input.asOf < reliefDate) {
    return { eligible: false, reliefDate, reason: `90 dni od terminu płatności upływa ${addDays(input.dueDate, 90)}; korekta możliwa od ${reliefDate}.` };
  }
  return { eligible: true, reliefDate, reason: "Wierzytelność nieuregulowana 90 dni po terminie — nieściągalność uprawdopodobniona (art. 89a ust. 1a)." };
}

/** Split a total into n monthly installments, remainder on the last. */
export function installmentSchedule(input: {
  totalMinor: number;
  count: number;
  firstDueDate: string;
}): { ordinal: number; dueDate: string; amountMinor: number }[] {
  const count = Math.min(60, Math.max(1, Math.floor(input.count)));
  const base = Math.floor(input.totalMinor / count);
  const [y, m, d] = input.firstDueDate.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(y, m - 1 + i, 1));
    const lastDay = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    ).getUTCDate();
    date.setUTCDate(Math.min(d, lastDay));
    return {
      ordinal: i + 1,
      dueDate: date.toISOString().slice(0, 10),
      amountMinor: i === count - 1
        ? input.totalMinor - base * (count - 1)
        : base,
    };
  });
}
