/**
 * SALDO FUTURE — deterministic liquidity forecast (30/90/180 days).
 *
 * The forecast is arithmetic over explicit assumptions, never an AI guess.
 * Inflows: open receivables at due dates shifted by each counterparty's
 * observed payment delay, collection installments, and — only with at
 * least 12 months of history — a seasonal residual of expected
 * not-yet-invoiced inflow. Outflows: purchase payables (incl. advances
 * to suppliers), tax/ZUS obligations from the Tax Engine calendar,
 * payroll, contract payments (incl. loan/leasing installments booked as
 * contract obligations) and recurring charges detected in history.
 * Grant tranches are restricted cash (Grant Firewall): reported as
 * excluded, never spent by the free-cash projection. Four scenarios
 * vary the assumptions openly; the optimistic–crisis spread is the
 * uncertainty range. Every event carries its source and certainty.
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
  /** Seasonal not-yet-invoiced inflow counted at this percent. */
  readonly seasonalPercent: number;
  readonly description: string;
}

export const SCENARIOS: readonly ScenarioAssumptions[] = [
  {
    id: "base", label: "Bazowy", extraDelayDays: 0, inflowPercent: 100,
    outflowPercent: 100, seasonalPercent: 50,
    description: "Należności wpływają w terminie powiększonym o historyczne opóźnienie kontrahenta; obciążenia cykliczne bez zmian.",
  },
  {
    id: "optimistic", label: "Optymistyczny", extraDelayDays: -7, inflowPercent: 100,
    outflowPercent: 100, seasonalPercent: 100,
    description: "Kontrahenci płacą tydzień wcześniej niż zwykle.",
  },
  {
    id: "pessimistic", label: "Pesymistyczny", extraDelayDays: 14, inflowPercent: 90,
    outflowPercent: 100, seasonalPercent: 25,
    description: "Wpływy opóźnione o 14 dni i o 10% niższe niż należności.",
  },
  {
    id: "crisis", label: "Kryzysowy", extraDelayDays: 30, inflowPercent: 70,
    outflowPercent: 110, seasonalPercent: 0,
    description: "Wpływy opóźnione o 30 dni i o 30% niższe; obciążenia cykliczne o 10% wyższe.",
  },
];

export type ForecastEventKind =
  | "receivable" | "payable" | "advance-out" | "advance-in"
  | "tax" | "zus" | "vat" | "payroll" | "contract" | "loan"
  | "installment" | "grant" | "recurring" | "seasonal";

export type ForecastCertainty = "confirmed" | "estimated" | "planned";

export interface ForecastEvent {
  readonly date: string;
  readonly kind: ForecastEventKind;
  readonly label: string;
  readonly amountMinor: number; // signed
  /** Where the event came from, e.g. "purchase-invoice", "tax-calendar". */
  readonly source: string;
  readonly certainty: ForecastCertainty;
}

/**
 * A known future flow loaded from organization data: purchase payable,
 * supplier advance, tax/ZUS obligation, payroll, contract or loan
 * installment, collection installment. amountMinor is signed.
 * Confirmed/estimated obligations are never scaled by scenarios —
 * taxes and payables do not shrink because a scenario is optimistic;
 * only timing/collection of inflows and detected recurring charges vary.
 */
export interface ScheduledFlow {
  readonly date: string;
  readonly label: string;
  readonly amountMinor: number; // signed, non-zero
  readonly kind: ForecastEventKind;
  readonly source: string;
  readonly certainty: ForecastCertainty;
}

export interface MonthlyHistory {
  /** YYYY-MM, complete months only. */
  readonly month: string;
  readonly inflowMinor: number;
  readonly outflowMinor: number;
}

export interface SeasonalityProfile {
  readonly sufficient: boolean;
  readonly monthsObserved: number;
  readonly averageMonthlyInflowMinor: number;
  /** Calendar month 1-12 -> percent of the average month (100 = average). */
  readonly factors: Readonly<Record<number, number>>;
  readonly note: string;
}

/**
 * Seasonality from real history only. Below 12 complete months the
 * profile is explicitly insufficient and contributes nothing — a
 * seasonal guess from a quarter of data would be fiction.
 */
export function seasonalityProfile(
  history: readonly MonthlyHistory[],
): SeasonalityProfile {
  const months = history.filter((h) => /^\d{4}-\d{2}$/.test(h.month));
  if (months.length < 12) {
    return {
      sufficient: false,
      monthsObserved: months.length,
      averageMonthlyInflowMinor: 0,
      factors: {},
      note: `Sezonowość: za mało historii (${months.length} pełnych miesięcy, potrzeba 12) — prognoza nie zgaduje sezonowości.`,
    };
  }
  const average = Math.round(
    months.reduce((sum, h) => sum + h.inflowMinor, 0) / months.length,
  );
  const byCalendar = new Map<number, number[]>();
  for (const h of months) {
    const calendar = Number(h.month.slice(5, 7));
    const list = byCalendar.get(calendar) ?? [];
    list.push(h.inflowMinor);
    byCalendar.set(calendar, list);
  }
  const factors: Record<number, number> = {};
  for (const [calendar, values] of byCalendar) {
    const monthAverage = values.reduce((a, b) => a + b, 0) / values.length;
    factors[calendar] = average > 0 ? Math.round((monthAverage / average) * 100) : 100;
  }
  return {
    sufficient: true,
    monthsObserved: months.length,
    averageMonthlyInflowMinor: average,
    factors,
    note: `Sezonowość z ${months.length} miesięcy historii wpływów; resztowy wpływ sezonowy liczony tylko ponad należności już wystawione na dany miesiąc.`,
  };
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

export interface HorizonSummary {
  readonly days: number;
  readonly baseEndingMinor: number;
  readonly baseMinMinor: number;
  readonly pessimisticEndingMinor: number;
  readonly crisisEndingMinor: number;
}

export interface LiquidityGap {
  readonly firstNegativeDate: string;
  readonly minBalanceMinor: number;
  readonly minBalanceDate: string;
  /** Amount needed to keep the balance at zero at the deepest point. */
  readonly gapMinor: number;
  readonly daysUntilGap: number;
  readonly preventiveActions: readonly string[];
}

export interface ForecastSourceTotal {
  readonly kind: ForecastEventKind;
  readonly count: number;
  readonly inflowMinor: number;
  readonly outflowMinor: number;
  readonly netMinor: number;
}

export interface CashflowForecast {
  readonly asOf: string;
  readonly days: number;
  readonly startingMinor: number;
  readonly startingKnown: boolean;
  /** Grant-restricted cash excluded from the starting balance (NGO). */
  readonly restrictedExcludedMinor: number;
  /** Planned grant tranches: restricted inflow, excluded from free cash. */
  readonly restrictedInflows: readonly ScheduledFlow[];
  /**
   * Expected public-law inflows awaiting confirmation (e.g. PFRON
   * wage subsidy packages prepared/submitted in SODiR): reported for
   * visibility, NEVER added to free cash or any scenario until the
   * payment is confirmed.
   */
  readonly expectedInflows: readonly ScheduledFlow[];
  readonly scenarios: readonly ScenarioResult[];
  /** Optimistic minus crisis ending balance: the honest uncertainty band. */
  readonly uncertaintyRangeMinor: number;
  readonly recurringCharges: readonly RecurringCharge[];
  readonly horizons: readonly HorizonSummary[];
  readonly liquidityGap: LiquidityGap | null;
  readonly sourceTotals: readonly ForecastSourceTotal[];
  readonly seasonality: SeasonalityProfile;
  readonly note: string;
}

function monthEnd(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function nextMonthStart(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

export function forecastCashflow(input: {
  asOf: string;
  days: number;
  startingMinor: number | null;
  receivables: readonly ForecastReceivable[];
  recurringCharges: readonly RecurringCharge[];
  vatDue: { readonly amountMinor: number; readonly dueDate: string } | null;
  /** Legacy scheduled outflows (payroll); prefer scheduledFlows. */
  readonly scheduledOutflows?: readonly {
    readonly date: string;
    readonly label: string;
    readonly amountMinor: number;
  }[];
  /** All known obligations and planned inflows with sources (F-13). */
  readonly scheduledFlows?: readonly ScheduledFlow[];
  /** Grant tranches — restricted, reported but never in free cash. */
  readonly restrictedInflows?: readonly ScheduledFlow[];
  /** Expected unconfirmed inflows (PFRON) — reported only, never spent. */
  readonly expectedInflows?: readonly ScheduledFlow[];
  /** Complete-month inflow history for seasonality (12+ months). */
  readonly monthlyHistory?: readonly MonthlyHistory[];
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
  const seasonality = seasonalityProfile(input.monthlyHistory ?? []);

  const flows: ScheduledFlow[] = [
    ...(input.scheduledFlows ?? []),
    ...(input.scheduledOutflows ?? [])
      .filter((o) => o.amountMinor > 0)
      .map((o) => ({
        date: o.date, label: o.label, amountMinor: -o.amountMinor,
        kind: "payroll" as const, source: "payroll-run",
        certainty: "confirmed" as const,
      })),
  ].filter((flow) => flow.amountMinor !== 0);

  // Seasonal residual per future month: expected inflow from history
  // minus receivables already issued for that month, floored at zero.
  // The current (partial) month is skipped — receivables cover it.
  const seasonalResiduals: { date: string; amountMinor: number }[] = [];
  if (seasonality.sufficient) {
    const receivablesByMonth = new Map<string, number>();
    for (const receivable of input.receivables) {
      const month = receivable.dueDate.slice(0, 7);
      receivablesByMonth.set(
        month, (receivablesByMonth.get(month) ?? 0) + receivable.openMinor);
    }
    let cursor = nextMonthStart(input.asOf);
    while (cursor <= horizonEnd) {
      const month = cursor.slice(0, 7);
      const factor = seasonality.factors[Number(month.slice(5, 7))] ?? 100;
      const expected = Math.round(
        (seasonality.averageMonthlyInflowMinor * factor) / 100);
      const residual = Math.max(
        0, expected - (receivablesByMonth.get(month) ?? 0));
      if (residual > 0) {
        const end = monthEnd(cursor);
        seasonalResiduals.push({
          date: end <= horizonEnd ? end : horizonEnd,
          amountMinor: residual,
        });
      }
      cursor = nextMonthStart(cursor);
    }
  }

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
        source: "sales-invoice",
        certainty: "confirmed",
      });
    }

    for (const flow of flows) {
      // Inflow installments behave like receivables (delay + collection
      // share); obligations are paid in full on their date in every
      // scenario — pessimism must not shrink taxes or payables.
      const isInflow = flow.amountMinor > 0;
      const shifted = isInflow
        ? addDays(flow.date, assumptions.extraDelayDays)
        : flow.date;
      const date = shifted < input.asOf ? input.asOf : shifted;
      if (date > horizonEnd) continue;
      events.push({
        date,
        kind: flow.kind,
        label: flow.label,
        amountMinor: isInflow
          ? Math.round((flow.amountMinor * assumptions.inflowPercent) / 100)
          : flow.amountMinor,
        source: flow.source,
        certainty: flow.certainty,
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
          source: "transaction-history",
          certainty: "estimated",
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
          source: "tax-engine",
          certainty: "estimated",
        });
      }
    }

    for (const residual of seasonalResiduals) {
      const amountMinor = Math.round(
        (residual.amountMinor * assumptions.seasonalPercent) / 100);
      if (amountMinor <= 0) continue;
      events.push({
        date: residual.date,
        kind: "seasonal",
        label: "Wpływ sezonowy (resztowy, ponad wystawione należności)",
        amountMinor,
        source: "seasonality-history",
        certainty: "planned",
      });
    }

    events.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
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

  const byId = (id: ScenarioId) =>
    scenarios.find((s) => s.assumptions.id === id) as ScenarioResult;
  const base = byId("base");
  const optimistic = byId("optimistic");
  const crisis = byId("crisis");

  const horizons: HorizonSummary[] = [30, 90, 180]
    .filter((h) => h <= days)
    .map((h) => ({
      days: h,
      baseEndingMinor: base.dailyBalanceMinor[h],
      baseMinMinor: Math.min(...base.dailyBalanceMinor.slice(0, h + 1)),
      pessimisticEndingMinor: byId("pessimistic").dailyBalanceMinor[h],
      crisisEndingMinor: crisis.dailyBalanceMinor[h],
    }));

  const sourceTotalsMap = new Map<ForecastEventKind, ForecastSourceTotal>();
  for (const event of base.events) {
    const entry = sourceTotalsMap.get(event.kind) ?? {
      kind: event.kind, count: 0, inflowMinor: 0, outflowMinor: 0, netMinor: 0,
    };
    sourceTotalsMap.set(event.kind, {
      kind: event.kind,
      count: entry.count + 1,
      inflowMinor: entry.inflowMinor + Math.max(0, event.amountMinor),
      outflowMinor: entry.outflowMinor + Math.min(0, event.amountMinor),
      netMinor: entry.netMinor + event.amountMinor,
    });
  }

  let liquidityGap: LiquidityGap | null = null;
  if (input.startingMinor !== null && base.firstNegativeDate) {
    const gapMinor = -base.minBalanceMinor;
    const overdueReceivables = input.receivables
      .filter((r) => r.dueDate < input.asOf)
      .reduce((sum, r) => sum + r.openMinor, 0);
    const payablesBeforeGap = flows
      .filter((f) => f.amountMinor < 0 && f.kind === "payable" &&
        f.date <= (base.firstNegativeDate as string))
      .reduce((sum, f) => sum - f.amountMinor, 0);
    const actions: string[] = [
      `Zabezpiecz co najmniej ${(gapMinor / 100).toFixed(2)} zł przed ${base.firstNegativeDate} (najgłębszy punkt ${base.minBalanceDate}).`,
    ];
    if (overdueReceivables > 0) {
      actions.push(
        `Przyspiesz przeterminowane należności ${(overdueReceivables / 100).toFixed(2)} zł — przypomnienia i windykacja od najstarszych.`);
    }
    if (payablesBeforeGap > 0) {
      actions.push(
        `Negocjuj przesunięcie zobowiązań zakupowych ${(payablesBeforeGap / 100).toFixed(2)} zł przypadających przed luką; podatków, ZUS i płac nie przesuwaj bez formalnej decyzji organu.`);
    }
    actions.push(
      "Rozważ zaliczki od klientów, skrócenie terminów płatności i finansowanie pomostowe; SALDO nie zaciąga zobowiązań samodzielnie.");
    liquidityGap = {
      firstNegativeDate: base.firstNegativeDate,
      minBalanceMinor: base.minBalanceMinor,
      minBalanceDate: base.minBalanceDate,
      gapMinor,
      daysUntilGap: Math.max(0, diffDays(input.asOf, base.firstNegativeDate)),
      preventiveActions: actions,
    };
  }

  return {
    asOf: input.asOf,
    days,
    startingMinor,
    startingKnown: input.startingMinor !== null,
    restrictedExcludedMinor: input.restrictedExcludedMinor ?? 0,
    restrictedInflows: (input.restrictedInflows ?? []).filter(
      (flow) => flow.date <= horizonEnd),
    expectedInflows: (input.expectedInflows ?? []).filter(
      (flow) => flow.date <= horizonEnd),
    scenarios,
    uncertaintyRangeMinor: optimistic.endingMinor - crisis.endingMinor,
    recurringCharges: input.recurringCharges,
    horizons,
    liquidityGap,
    sourceTotals: [...sourceTotalsMap.values()]
      .sort((a, b) => Math.abs(b.netMinor) - Math.abs(a.netMinor)),
    seasonality,
    note:
      input.startingMinor === null
        ? "Brak salda startowego z banku — prognoza liczona od zera i pokazuje wyłącznie przepływy, nie stan konta."
        : `Prognoza deterministyczna: należności, zobowiązania zakupowe i zaliczki, podatki/ZUS z kalendarza, płace, umowy i raty, obciążenia cykliczne${seasonality.sufficient ? ", wpływ sezonowy" : ""}${(input.restrictedExcludedMinor ?? 0) > 0 ? "; saldo startowe to gotówka swobodna po wyłączeniu środków zastrzeżonych projektowo (Grant Firewall)" : ""}. Zobowiązania nie są skalowane scenariuszami; różnica optymistyczny–kryzysowy to zakres niepewności.`,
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
