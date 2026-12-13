/**
 * SALDO FUTURE — deterministic 90-day cash-flow forecast.
 *
 * The forecast is arithmetic over explicit assumptions, never an AI guess:
 * expected inflows come from open receivables at their due dates (shifted
 * by each counterparty's observed payment delay), expected outflows from
 * recurring charges detected in transaction history plus the estimated VAT
 * payment. Four scenarios vary the assumptions openly; the spread between
 * optimistic and crisis is reported as the uncertainty range.
 *
 * Money is integer grosze; dates are YYYY-MM-DD.
 */
import { addDays, diffDays, type TwinTransactionInput } from "./twin.ts";

export interface RecurringCharge {
  readonly counterparty: string;
  readonly category: string;
  /** Positive amount in grosze (an outflow). */
  readonly amountMinor: number;
  readonly occurrences: number;
  readonly lastDate: string;
  /** Next expected date (monthly cadence from the last occurrence). */
  readonly nextDate: string;
}

function normalizeCounterparty(name: string | null, category: string): string {
  const base = (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return base || `category:${category}`;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function addMonth(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m, d));
  // Guard month overflow (e.g. Jan 31 → Mar 3): clamp back to month end.
  if (next.getUTCDate() !== d) next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

/**
 * Detect monthly recurring outflows: same counterparty (or category when
 * unnamed), similar amount (±15% of the median), at least two occurrences
 * in distinct calendar months. Deliberately conservative — a one-off
 * payment is never projected as recurring.
 */
export function detectRecurringCharges(
  transactions: readonly TwinTransactionInput[],
): RecurringCharge[] {
  const groups = new Map<string, TwinTransactionInput[]>();
  for (const tx of transactions) {
    if (tx.amountMinor >= 0) continue;
    const key = normalizeCounterparty(tx.counterpartyName, tx.category);
    const list = groups.get(key) ?? [];
    list.push(tx);
    groups.set(key, list);
  }

  const charges: RecurringCharge[] = [];
  for (const [key, list] of groups) {
    const months = new Set(list.map((tx) => tx.bookingDate.slice(0, 7)));
    if (list.length < 2 || months.size < 2) continue;
    const amounts = list.map((tx) => -tx.amountMinor);
    const med = median(amounts);
    const similar = list.filter(
      (tx) => Math.abs(-tx.amountMinor - med) <= Math.max(100, med * 0.15),
    );
    const similarMonths = new Set(similar.map((tx) => tx.bookingDate.slice(0, 7)));
    if (similar.length < 2 || similarMonths.size < 2) continue;
    const sorted = [...similar].sort((a, b) => a.bookingDate.localeCompare(b.bookingDate));
    const last = sorted[sorted.length - 1];
    charges.push({
      counterparty: last.counterpartyName?.trim() || key,
      category: last.category,
      amountMinor: median(similar.map((tx) => -tx.amountMinor)),
      occurrences: similar.length,
      lastDate: last.bookingDate,
      nextDate: addMonth(last.bookingDate),
    });
  }
  return charges.sort((a, b) => b.amountMinor - a.amountMinor);
}

export interface ForecastReceivable {
  readonly invoiceId: string;
  readonly number: string;
  readonly buyerName: string;
  readonly dueDate: string;
  readonly openMinor: number;
  /** Observed average delay beyond due date for this buyer, days (≥0). */
  readonly historicalDelayDays: number;
}

export type ScenarioId = "base" | "optimistic" | "pessimistic" | "crisis";

export interface ScenarioAssumptions {
  readonly id: ScenarioId;
  readonly label: string;
  /** Extra delay added to every expected inflow, days. */
  readonly extraDelayDays: number;
  /** Share of expected inflows that actually arrives, percent. */
  readonly inflowPercent: number;
  /** Recurring outflows scaled by this percent. */
  readonly outflowPercent: number;
  readonly description: string;
}

export const SCENARIOS: readonly ScenarioAssumptions[] = [
  {
    id: "base", label: "Bazowy", extraDelayDays: 0, inflowPercent: 100,
    outflowPercent: 100,
    description: "Należności wpływają w terminie powiększonym o historyczne opóźnienie kontrahenta; obciążenia cykliczne bez zmian.",
  },
  {
    id: "optimistic", label: "Optymistyczny", extraDelayDays: -7, inflowPercent: 100,
    outflowPercent: 100,
    description: "Kontrahenci płacą tydzień wcześniej niż zwykle.",
  },
  {
    id: "pessimistic", label: "Pesymistyczny", extraDelayDays: 14, inflowPercent: 90,
    outflowPercent: 100,
    description: "Wpływy opóźnione o 14 dni i o 10% niższe niż należności.",
  },
  {
    id: "crisis", label: "Kryzysowy", extraDelayDays: 30, inflowPercent: 70,
    outflowPercent: 110,
    description: "Wpływy opóźnione o 30 dni i o 30% niższe; obciążenia cykliczne o 10% wyższe.",
  },
];

export interface ForecastEvent {
  readonly date: string;
  readonly kind: "receivable" | "recurring" | "vat" | "payroll";
  readonly label: string;
  readonly amountMinor: number; // signed
}

export interface ScenarioResult {
  readonly assumptions: ScenarioAssumptions;
  /** Daily projected balance, index 0 = asOf. */
  readonly dailyBalanceMinor: readonly number[];
  readonly endingMinor: number;
  readonly minBalanceMinor: number;
  readonly minBalanceDate: string;
  readonly firstNegativeDate: string | null;
  readonly events: readonly ForecastEvent[];
}

export interface CashflowForecast {
  readonly asOf: string;
  readonly days: number;
  readonly startingMinor: number;
  readonly startingKnown: boolean;
  /** Grant-restricted cash excluded from the starting balance (NGO). */
  readonly restrictedExcludedMinor: number;
  readonly scenarios: readonly ScenarioResult[];
  /** Optimistic minus crisis ending balance: the honest uncertainty band. */
  readonly uncertaintyRangeMinor: number;
  readonly recurringCharges: readonly RecurringCharge[];
  readonly note: string;
}

export function forecastCashflow(input: {
  asOf: string;
  days: number;
  startingMinor: number | null;
  receivables: readonly ForecastReceivable[];
  recurringCharges: readonly RecurringCharge[];
  vatDue: { readonly amountMinor: number; readonly dueDate: string } | null;
  /** Scheduled payroll outflows (net pay, ZUS, PIT) from approved runs. */
  readonly scheduledOutflows?: readonly {
    readonly date: string;
    readonly label: string;
    readonly amountMinor: number;
  }[];
  /**
   * GRANT FIREWALL: startingMinor must already be FREE cash; this amount
   * is reported so the forecast never silently spends restricted grant
   * money.
   */
  readonly restrictedExcludedMinor?: number;
}): CashflowForecast {
  const days = Math.max(1, Math.min(365, Math.floor(input.days)));
  const startingMinor = input.startingMinor ?? 0;
  const horizonEnd = addDays(input.asOf, days);

  const scenarios = SCENARIOS.map((assumptions) => {
    const events: ForecastEvent[] = [];

    for (const receivable of input.receivables) {
      const expected = addDays(
        receivable.dueDate,
        receivable.historicalDelayDays + assumptions.extraDelayDays,
      );
      const date = expected < input.asOf ? input.asOf : expected;
      if (date > horizonEnd) continue;
      events.push({
        date,
        kind: "receivable",
        label: `Należność ${receivable.number} (${receivable.buyerName})`,
        amountMinor: Math.round(
          (receivable.openMinor * assumptions.inflowPercent) / 100,
        ),
      });
    }

    for (const charge of input.recurringCharges) {
      let date = charge.nextDate;
      // A charge whose next date already passed is expected immediately,
      // then monthly from there.
      while (date < input.asOf) date = addMonth(date);
      while (date <= horizonEnd) {
        events.push({
          date,
          kind: "recurring",
          label: `Obciążenie cykliczne: ${charge.counterparty}`,
          amountMinor: -Math.round(
            (charge.amountMinor * assumptions.outflowPercent) / 100,
          ),
        });
        date = addMonth(date);
      }
    }

    if (input.vatDue && input.vatDue.amountMinor > 0) {
      const date =
        input.vatDue.dueDate < input.asOf ? input.asOf : input.vatDue.dueDate;
      if (date <= horizonEnd) {
        events.push({
          date,
          kind: "vat",
          label: "Szacowany VAT do zapłaty (Tax Engine)",
          amountMinor: -input.vatDue.amountMinor,
        });
      }
    }

    for (const outflow of input.scheduledOutflows ?? []) {
      if (outflow.amountMinor <= 0) continue;
      const date = outflow.date < input.asOf ? input.asOf : outflow.date;
      if (date > horizonEnd) continue;
      events.push({
        date,
        kind: "payroll",
        label: outflow.label,
        amountMinor: -outflow.amountMinor,
      });
    }

    events.sort((a, b) => a.date.localeCompare(b.date));
    const byDate = new Map<string, number>();
    for (const event of events) {
      byDate.set(event.date, (byDate.get(event.date) ?? 0) + event.amountMinor);
    }
    const daily: number[] = [];
    let balance = startingMinor;
    let minBalance = startingMinor;
    let minDate = input.asOf;
    let firstNegative: string | null = balance < 0 ? input.asOf : null;
    for (let i = 0; i <= days; i += 1) {
      const date = addDays(input.asOf, i);
      balance += byDate.get(date) ?? 0;
      daily.push(balance);
      if (balance < minBalance) {
        minBalance = balance;
        minDate = date;
      }
      if (firstNegative === null && balance < 0) firstNegative = date;
    }

    return {
      assumptions,
      dailyBalanceMinor: daily,
      endingMinor: balance,
      minBalanceMinor: minBalance,
      minBalanceDate: minDate,
      firstNegativeDate: firstNegative,
      events,
    } satisfies ScenarioResult;
  });

  const optimistic = scenarios.find((s) => s.assumptions.id === "optimistic");
  const crisis = scenarios.find((s) => s.assumptions.id === "crisis");

  return {
    asOf: input.asOf,
    days,
    startingMinor,
    startingKnown: input.startingMinor !== null,
    restrictedExcludedMinor: input.restrictedExcludedMinor ?? 0,
    scenarios,
    uncertaintyRangeMinor:
      (optimistic?.endingMinor ?? 0) - (crisis?.endingMinor ?? 0),
    recurringCharges: input.recurringCharges,
    note:
      input.startingMinor === null
        ? "Brak salda startowego z banku — prognoza liczona od zera i pokazuje wyłącznie przepływy, nie stan konta."
        : `Prognoza deterministyczna z należności, wykrytych obciążeń cyklicznych i szacowanego VAT${(input.restrictedExcludedMinor ?? 0) > 0 ? "; saldo startowe to gotówka swobodna po wyłączeniu środków zastrzeżonych projektowo (Grant Firewall)" : ""}. Założenia każdego scenariusza są jawne; różnica optymistyczny–kryzysowy to zakres niepewności.`,
  };
}

/** Average delay (days beyond due date) from confirmed invoice payments. */
export function historicalDelayDays(
  payments: readonly { dueDate: string; paidDate: string }[],
): number {
  if (payments.length === 0) return 0;
  const delays = payments.map((p) => Math.max(0, diffDays(p.dueDate, p.paidDate)));
  return Math.round(delays.reduce((a, b) => a + b, 0) / delays.length);
}
