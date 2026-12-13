/**
 * SALDO DIGITAL TWIN — deterministic aggregation of an organization's
 * financial state from confirmed source data (bank, KSeF invoices,
 * documents). Every value carries provenance: where it came from, as of
 * when, and how much we trust it. Nothing here is invented: a missing
 * source yields an explicit empty/unknown value, never a plausible number.
 *
 * Money is integer grosze. Dates are YYYY-MM-DD strings.
 */

import {
  normalizeCurrency,
  type CurrencyCode,
} from "./currencies.ts";

export type ProvenanceSource =
  | "bank"
  | "ksef"
  | "invoice"
  | "document"
  | "calculated"
  | "grant";
export type Confidence = "high" | "medium" | "low";

export interface Provenance {
  readonly source: ProvenanceSource;
  /** ISO timestamp or date the underlying data is current as of. */
  readonly asOf: string;
  readonly confidence: Confidence;
  readonly note: string;
}

export interface TwinAccountInput {
  readonly id: string;
  readonly name: string | null;
  readonly currency: string;
  readonly balanceMinor: number | null;
  readonly balanceUpdatedAt: string | null;
  /** User-declared opening balance (onboarding) — never bank-verified. */
  readonly declared?: boolean;
}

export interface TwinTransactionInput {
  readonly id: string;
  readonly bookingDate: string;
  readonly amountMinor: number;
  readonly category: string;
  readonly counterpartyName: string | null;
  readonly title: string;
  readonly matchStatus: string;
}

export interface TwinInvoiceInput {
  readonly id: string;
  readonly number: string;
  readonly buyerName: string;
  readonly buyerNip: string | null;
  readonly issueDate: string;
  readonly paymentDueDate: string | null;
  readonly grossMinor: number;
  readonly vatMinor: number;
  readonly status: string;
  /** Sum of user-confirmed bank matches against this invoice, grosze. */
  readonly paidMinor: number;
}

export interface TwinDocumentInput {
  readonly id: string;
  readonly status: string;
  readonly source: string;
  readonly receivedAt: string;
}

export interface TwinIntegrationsInput {
  readonly ksefConnected: boolean;
  readonly ksefLastSyncAt: string | null;
  readonly bankingActiveConnections: number;
  readonly bankingLastSyncAt: string | null;
}

/** Tax Engine summary injected by the server (deterministic rules). */
export interface TwinTaxSummary {
  readonly period: string;
  readonly vatOutputMinor: number;
  readonly vatInputMinor: number;
  /** VAT to pay after input VAT, rounded to full złoty; null if not a VAT payer. */
  readonly vatPayableMinor: number | null;
  readonly vatExcessMinor: number;
  readonly vatDueDate: string;
  readonly complete: boolean;
  readonly warnings: readonly string[];
  readonly nextObligation: {
    readonly kind: string;
    readonly period: string;
    readonly title: string;
    readonly dueDate: string;
    readonly estimatedAmountMinor: number | null;
    readonly status: string;
  } | null;
}

export interface TwinInput {
  readonly organizationId: string;
  /** YYYY-MM-DD "today" for aging and windows (injected for testability). */
  readonly asOf: string;
  readonly accounts: readonly TwinAccountInput[];
  readonly transactions: readonly TwinTransactionInput[];
  readonly invoices: readonly TwinInvoiceInput[];
  readonly documents: readonly TwinDocumentInput[];
  readonly integrations: TwinIntegrationsInput;
  /** Tax Engine summary; absent only in pure-domain tests. */
  readonly tax?: TwinTaxSummary;
  /**
   * GRANT FIREWALL summary for NGO organizations, computed by the NGO
   * domain from projects/tranches/allocations/donations. Absent for
   * non-NGO organizations and pure-domain tests.
   */
  readonly fxRates?: ReadonlyMap<
    CurrencyCode,
    { rateMicro: number; rateDate: string; tableNo: string | null }
  >;
  readonly fixedAssets?: {
    readonly netMinor: number;
    readonly grossMinor: number;
    readonly count: number;
  };
  readonly inventory?: {
    readonly valueMinor: number;
    readonly productCount: number;
    readonly warehouseCount: number;
    readonly lowStockCount: number;
  };
  readonly payroll?: {
    readonly employeeCount: number;
    readonly monthlyEmployerCostMinor: number;
    readonly unpaidNetMinor: number;
    readonly zusDueMinor: number;
    readonly pitDueMinor: number;
  };
  readonly grantFirewall?: {
    readonly restrictedMinor: number;
    readonly restrictedGrantMinor: number;
    readonly restrictedDonationsMinor: number;
    readonly projects: readonly {
      readonly projectId: string;
      readonly name: string;
      readonly status: string;
      readonly projectBalanceMinor: number;
      readonly restrictedCashMinor: number;
      readonly preFinancingMinor: number;
    }[];
  };
}

export interface ReceivableItem {
  readonly invoiceId: string;
  readonly number: string;
  readonly buyerName: string;
  readonly buyerNip: string | null;
  readonly dueDate: string;
  readonly openMinor: number;
  readonly daysOverdue: number;
}

export interface HealthComponent {
  readonly id: "liquidity" | "overdue-receivables" | "inflow-regularity" | "tax-buffer";
  readonly label: string;
  readonly weight: number;
  /** 0–100, or null when there is no data to judge this component. */
  readonly score: number | null;
  readonly explanation: string;
}

export interface DigitalTwin {
  readonly organizationId: string;
  readonly asOf: string;
  readonly hasData: boolean;
  readonly cash: {
    readonly totalMinor: number | null;
    /** Cash earmarked for grant projects / restricted donations (NGO). */
    readonly restrictedMinor: number;
    /** total − restricted; the only cash liquidity judgements may use. */
    readonly freeMinor: number | null;
    readonly accountsWithBalance: number;
    readonly accountsTotal: number;
    readonly byCurrency: readonly {
      readonly currency: string;
      readonly balanceMinor: number | null;
      readonly plnEquivalentMinor: number | null;
      readonly rateMicro: number | null;
      readonly rateDate: string | null;
      readonly tableNo: string | null;
      readonly valued: boolean;
    }[];
    readonly provenance: Provenance;
  };
  readonly flows: {
    readonly inflow30Minor: number;
    readonly outflow30Minor: number;
    readonly inflow90Minor: number;
    readonly outflow90Minor: number;
    readonly provenance: Provenance;
  };
  readonly receivables: {
    readonly openMinor: number;
    readonly overdueMinor: number;
    readonly openCount: number;
    readonly overdueCount: number;
    readonly aging: {
      readonly currentMinor: number;
      readonly days1To30Minor: number;
      readonly days31To60Minor: number;
      readonly days61To90Minor: number;
      readonly over90Minor: number;
    };
    readonly items: readonly ReceivableItem[];
    readonly provenance: Provenance;
  };
  readonly tax: {
    /** Current-period output VAT from issued invoices. */
    readonly vatOutputCurrentPeriodMinor: number;
    /** Input VAT from extracted purchase invoices (FA XML). */
    readonly vatInputCurrentPeriodMinor: number;
    /** Estimated VAT to pay (output − input, full złoty); null when the
     *  organization is not a VAT payer. Estimate, not a declaration. */
    readonly vatPayableMinor: number | null;
    /** Excess input VAT to refund or carry forward. */
    readonly vatExcessMinor: number;
    readonly period: string;
    /** VAT/JPK deadline for the period, shifted to a working day. */
    readonly vatDueDate: string;
    /** False when purchase data or settings are incomplete. */
    readonly complete: boolean;
    readonly warnings: readonly string[];
    readonly nextObligation: TwinTaxSummary["nextObligation"];
    readonly provenance: Provenance;
  };
  readonly costsByCategory90: readonly {
    readonly category: string;
    readonly outflowMinor: number;
  }[];
  readonly documents: {
    readonly pendingCount: number;
    readonly totalCount: number;
    readonly provenance: Provenance;
  };
  readonly integrations: TwinIntegrationsInput & { readonly provenance: Provenance };
  readonly grantFirewall: {
    readonly restrictedMinor: number;
    readonly restrictedGrantMinor: number;
    readonly restrictedDonationsMinor: number;
    readonly freeMinor: number | null;
    readonly projects: readonly {
      readonly projectId: string;
      readonly name: string;
      readonly status: string;
      readonly projectBalanceMinor: number;
      readonly restrictedCashMinor: number;
      readonly preFinancingMinor: number;
    }[];
    readonly provenance: Provenance;
  };
  readonly inventory: {
    readonly valueMinor: number;
    readonly productCount: number;
    readonly warehouseCount: number;
    readonly lowStockCount: number;
    readonly provenance: Provenance;
  };
  readonly fixedAssets: {
    readonly netMinor: number;
    readonly grossMinor: number;
    readonly count: number;
    readonly provenance: Provenance;
  };
  readonly payroll: {
    readonly employeeCount: number;
    readonly monthlyEmployerCostMinor: number;
    readonly unpaidNetMinor: number;
    readonly zusDueMinor: number;
    readonly pitDueMinor: number;
    readonly provenance: Provenance;
  };
  readonly health: {
    /** 0–100 weighted score, null when there is not enough data. */
    readonly score: number | null;
    readonly components: readonly HealthComponent[];
    readonly provenance: Provenance;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseDateUtc(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function addDays(date: string, days: number): string {
  return new Date(parseDateUtc(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function diffDays(from: string, to: string): number {
  return Math.round((parseDateUtc(to) - parseDateUtc(from)) / DAY_MS);
}

/** Default payment term when an invoice carries no explicit due date. */
export const DEFAULT_PAYMENT_TERM_DAYS = 14;

export function invoiceDueDate(invoice: {
  issueDate: string;
  paymentDueDate: string | null;
}): string {
  return invoice.paymentDueDate ?? addDays(invoice.issueDate, DEFAULT_PAYMENT_TERM_DAYS);
}

/** Open receivable = issued (sent/accepted) and not fully matched as paid. */
export function openReceivables(
  invoices: readonly TwinInvoiceInput[],
  asOf: string,
): ReceivableItem[] {
  const items: ReceivableItem[] = [];
  for (const invoice of invoices) {
    if (invoice.status !== "sent" && invoice.status !== "accepted" && invoice.status !== "imported") continue;
    const openMinor = invoice.grossMinor - invoice.paidMinor;
    if (openMinor <= 0) continue;
    const dueDate = invoiceDueDate(invoice);
    items.push({
      invoiceId: invoice.id,
      number: invoice.number,
      buyerName: invoice.buyerName,
      buyerNip: invoice.buyerNip,
      dueDate,
      openMinor,
      daysOverdue: Math.max(0, diffDays(dueDate, asOf)),
    });
  }
  return items.sort((a, b) => b.daysOverdue - a.daysOverdue || b.openMinor - a.openMinor);
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Company Health Score — a transparent weighted formula over four explicit
 * components (weights in code, breakdown always shown). It is deliberately
 * NOT an AI judgement: the same data always yields the same score, and a
 * component without data is excluded and the weights renormalized.
 */
export function healthScore(input: {
  cashMinor: number | null;
  outflow90Minor: number;
  openReceivablesMinor: number;
  overdueReceivablesMinor: number;
  inflowMonthsOfLast3: number | null;
  vatDueMinor: number;
}): { score: number | null; components: HealthComponent[] } {
  const components: HealthComponent[] = [];

  // Liquidity (35): months of average outflow covered by cash; 3+ months = 100.
  const monthlyOutflow = input.outflow90Minor / 3;
  if (input.cashMinor === null) {
    components.push({
      id: "liquidity", label: "Płynność (bufor gotówki)", weight: 35, score: null,
      explanation: "Brak salda rachunku — podłącz bank lub zaimportuj wyciąg z saldem.",
    });
  } else if (monthlyOutflow <= 0) {
    components.push({
      id: "liquidity", label: "Płynność (bufor gotówki)", weight: 35,
      score: input.cashMinor > 0 ? 100 : 0,
      explanation: "Brak obciążeń w ostatnich 90 dniach; ocena wyłącznie na podstawie salda.",
    });
  } else {
    const months = input.cashMinor / monthlyOutflow;
    components.push({
      id: "liquidity", label: "Płynność (bufor gotówki)", weight: 35,
      score: clampScore((months / 3) * 100),
      explanation: `Gotówka pokrywa ok. ${months.toFixed(1)} mies. przeciętnych obciążeń (cel: 3 mies.).`,
    });
  }

  // Overdue receivables (25): share of open receivables already overdue.
  if (input.openReceivablesMinor <= 0) {
    components.push({
      id: "overdue-receivables", label: "Przeterminowane należności", weight: 25,
      score: 100,
      explanation: "Brak otwartych należności z wystawionych faktur.",
    });
  } else {
    const share = input.overdueReceivablesMinor / input.openReceivablesMinor;
    components.push({
      id: "overdue-receivables", label: "Przeterminowane należności", weight: 25,
      score: clampScore(100 - share * 100),
      explanation: `${Math.round(share * 100)}% otwartych należności jest po terminie płatności.`,
    });
  }

  // Inflow regularity (20): in how many of the last 3 months money came in.
  if (input.inflowMonthsOfLast3 === null) {
    components.push({
      id: "inflow-regularity", label: "Regularność wpływów", weight: 20, score: null,
      explanation: "Brak historii transakcji do oceny regularności wpływów.",
    });
  } else {
    components.push({
      id: "inflow-regularity", label: "Regularność wpływów", weight: 20,
      score: clampScore((input.inflowMonthsOfLast3 / 3) * 100),
      explanation: `Wpływy wystąpiły w ${input.inflowMonthsOfLast3} z ostatnich 3 miesięcy.`,
    });
  }

  // Tax buffer (20): cash versus current-period output VAT estimate.
  if (input.vatDueMinor <= 0) {
    components.push({
      id: "tax-buffer", label: "Bufor na VAT", weight: 20, score: 100,
      explanation: "Brak szacowanego VAT do zapłaty za bieżący okres.",
    });
  } else if (input.cashMinor === null) {
    components.push({
      id: "tax-buffer", label: "Bufor na VAT", weight: 20, score: null,
      explanation: "Brak salda rachunku do porównania z szacowanym VAT.",
    });
  } else {
    components.push({
      id: "tax-buffer", label: "Bufor na VAT", weight: 20,
      score: clampScore((input.cashMinor / input.vatDueMinor) * 100),
      explanation: "Gotówka względem szacowanego VAT do zapłaty (Tax Engine) za bieżący okres.",
    });
  }

  const scored = components.filter((c) => c.score !== null);
  const totalWeight = scored.reduce((sum, c) => sum + c.weight, 0);
  const score =
    totalWeight === 0
      ? null
      : clampScore(
          scored.reduce((sum, c) => sum + (c.score as number) * c.weight, 0) / totalWeight,
        );
  return { score, components };
}

export function buildTwin(input: TwinInput): DigitalTwin {
  const { asOf } = input;

  const byCurrencyMap = new Map<string, number | null>();
  for (const account of input.accounts) {
    const current = byCurrencyMap.get(account.currency);
    if (account.balanceMinor === null) {
      if (!byCurrencyMap.has(account.currency)) byCurrencyMap.set(account.currency, null);
    } else {
      byCurrencyMap.set(account.currency, (current ?? 0) + account.balanceMinor);
    }
  }
  const byCurrency = [...byCurrencyMap.entries()].map(([currency, balanceMinor]) => {
    const code = normalizeCurrency(currency);
    const rate = code && code !== "PLN" ? input.fxRates?.get(code) : undefined;
    const plnEquivalentMinor =
      balanceMinor === null
        ? null
        : currency === "PLN"
          ? balanceMinor
          : rate
            ? Math.round((balanceMinor * rate.rateMicro) / 1_000_000)
            : null;
    return {
      currency,
      balanceMinor,
      plnEquivalentMinor,
      rateMicro: currency === "PLN" ? 1_000_000 : (rate?.rateMicro ?? null),
      rateDate: currency === "PLN" ? asOf : (rate?.rateDate ?? null),
      tableNo: rate?.tableNo ?? null,
      valued: plnEquivalentMinor !== null,
    };
  });
  const withBalance = input.accounts.filter((a) => a.balanceMinor !== null);
  const valuedCash = byCurrency.filter((row) => row.plnEquivalentMinor !== null);
  const cashTotal =
    valuedCash.length === 0
      ? null
      : valuedCash.reduce((sum, row) => sum + (row.plnEquivalentMinor as number), 0);
  const newestBalanceAt = withBalance
    .map((a) => a.balanceUpdatedAt)
    .filter((v): v is string => v !== null)
    .sort()
    .at(-1);

  const flowWindow = (days: number) => {
    const from = addDays(asOf, -days);
    let inflow = 0;
    let outflow = 0;
    for (const tx of input.transactions) {
      if (tx.bookingDate <= from || tx.bookingDate > asOf) continue;
      if (tx.amountMinor > 0) inflow += tx.amountMinor;
      else outflow += -tx.amountMinor;
    }
    return { inflow, outflow };
  };
  const flow30 = flowWindow(30);
  const flow90 = flowWindow(90);

  const items = openReceivables(input.invoices, asOf);
  const openMinor = items.reduce((sum, i) => sum + i.openMinor, 0);
  const overdueItems = items.filter((i) => i.daysOverdue > 0);
  const overdueMinor = overdueItems.reduce((sum, i) => sum + i.openMinor, 0);
  const aging = {
    currentMinor: 0, days1To30Minor: 0, days31To60Minor: 0,
    days61To90Minor: 0, over90Minor: 0,
  };
  for (const item of items) {
    if (item.daysOverdue === 0) aging.currentMinor += item.openMinor;
    else if (item.daysOverdue <= 30) aging.days1To30Minor += item.openMinor;
    else if (item.daysOverdue <= 60) aging.days31To60Minor += item.openMinor;
    else if (item.daysOverdue <= 90) aging.days61To90Minor += item.openMinor;
    else aging.over90Minor += item.openMinor;
  }

  const period = input.tax?.period ?? asOf.slice(0, 7);
  const [year, month] = asOf.slice(0, 7).split("-").map(Number);
  // Fallback only when no Tax Engine summary was injected (pure-domain
  // tests): output VAT of the current month, clearly marked incomplete.
  const fallbackVatOutput = input.invoices
    .filter(
      (inv) =>
        inv.issueDate.startsWith(asOf.slice(0, 7)) &&
        inv.status !== "draft" &&
        inv.status !== "rejected" &&
        inv.status !== "error",
    )
    .reduce((sum, inv) => sum + inv.vatMinor, 0);
  const vatOutput = input.tax?.vatOutputMinor ?? fallbackVatOutput;
  const vatPayable = input.tax
    ? input.tax.vatPayableMinor
    : fallbackVatOutput;
  const vatDueDate =
    input.tax?.vatDueDate ??
    new Date(Date.UTC(year, month, 25)).toISOString().slice(0, 10);

  const costMap = new Map<string, number>();
  const from90 = addDays(asOf, -90);
  for (const tx of input.transactions) {
    if (tx.amountMinor >= 0 || tx.bookingDate <= from90 || tx.bookingDate > asOf) continue;
    costMap.set(tx.category, (costMap.get(tx.category) ?? 0) + -tx.amountMinor);
  }
  const costsByCategory90 = [...costMap.entries()]
    .map(([category, outflowMinor]) => ({ category, outflowMinor }))
    .sort((a, b) => b.outflowMinor - a.outflowMinor);

  const pendingDocuments = input.documents.filter(
    (d) => d.status === "received" || d.status === "processing",
  ).length;

  // Inflow regularity: distinct year-months with an inflow among the last 3
  // calendar months including the current one; null without any history.
  let inflowMonthsOfLast3: number | null = null;
  if (input.transactions.length > 0) {
    const months = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      const d = new Date(Date.UTC(year, month - 1 - i, 1));
      months.add(d.toISOString().slice(0, 7));
    }
    const withInflow = new Set(
      input.transactions
        .filter((tx) => tx.amountMinor > 0 && months.has(tx.bookingDate.slice(0, 7)))
        .map((tx) => tx.bookingDate.slice(0, 7)),
    );
    inflowMonthsOfLast3 = withInflow.size;
  }

  const hasData =
    input.accounts.length > 0 ||
    input.transactions.length > 0 ||
    input.invoices.length > 0 ||
    input.documents.length > 0 ||
    (input.grantFirewall?.projects.length ?? 0) > 0;

  const restrictedMinor = input.grantFirewall?.restrictedMinor ?? 0;
  const freeMinor = cashTotal === null ? null : cashTotal - restrictedMinor;
  const health = hasData
    ? healthScore({
        // GRANT FIREWALL: liquidity and tax-buffer components judge FREE
        // cash only — restricted grant money is not the company's buffer.
        cashMinor: freeMinor,
        outflow90Minor: flow90.outflow,
        openReceivablesMinor: openMinor,
        overdueReceivablesMinor: overdueMinor,
        inflowMonthsOfLast3,
        vatDueMinor: vatPayable ?? 0,
      })
    : { score: null, components: [] as HealthComponent[] };

  return {
    organizationId: input.organizationId,
    asOf,
    hasData,
    cash: {
      totalMinor: cashTotal,
      restrictedMinor,
      freeMinor,
      accountsWithBalance: withBalance.length,
      accountsTotal: input.accounts.length,
      byCurrency,
      provenance: {
        source: "bank",
        asOf: newestBalanceAt ?? asOf,
        confidence:
          cashTotal === null
            ? "low"
            : withBalance.some((a) => a.declared)
              ? "medium"
              : "high",
        note:
          cashTotal === null
            ? "Brak salda z banku lub wyciągu — SALDO nie zgaduje stanu konta."
            : `Suma sald ${withBalance.length} rachunku/rachunków PLN.${withBalance.some((a) => a.declared) ? " Uwaga: saldo początkowe zadeklarowane przez użytkownika w onboardingu — niezweryfikowane w banku." : ""}${restrictedMinor > 0 ? ` W tym zastrzeżone projektowo/darowizny celowe: ${restrictedMinor} gr (Grant Firewall); gotówka swobodna to saldo pomniejszone o środki zastrzeżone.` : ""}`,
      },
    },
    flows: {
      inflow30Minor: flow30.inflow,
      outflow30Minor: flow30.outflow,
      inflow90Minor: flow90.inflow,
      outflow90Minor: flow90.outflow,
      provenance: {
        source: "bank",
        asOf,
        confidence: input.transactions.length > 0 ? "high" : "low",
        note: "Sumy transakcji bankowych i zaimportowanych wyciągów w oknach 30/90 dni.",
      },
    },
    receivables: {
      openMinor,
      overdueMinor,
      openCount: items.length,
      overdueCount: overdueItems.length,
      aging,
      items,
      provenance: {
        source: "invoice",
        asOf,
        confidence: "medium",
        note: "Faktury wysłane/przyjęte w KSeF pomniejszone o potwierdzone dopasowania wpływów; termin z faktury lub domyślnie 14 dni od wystawienia.",
      },
    },
    tax: {
      vatOutputCurrentPeriodMinor: vatOutput,
      vatInputCurrentPeriodMinor: input.tax?.vatInputMinor ?? 0,
      vatPayableMinor: vatPayable,
      vatExcessMinor: input.tax?.vatExcessMinor ?? 0,
      period,
      vatDueDate,
      complete: input.tax?.complete ?? false,
      warnings: input.tax?.warnings ?? [
        "Brak podsumowania Tax Engine — pokazano wyłącznie VAT należny z faktur.",
      ],
      nextObligation: input.tax?.nextObligation ?? null,
      provenance: {
        source: "calculated",
        asOf,
        confidence: input.tax?.complete ? "medium" : "low",
        note: input.tax
          ? "SALDO Tax Engine: VAT należny minus naliczony z ekstrakcji faktur zakupowych FA XML, zaokrąglenie do pełnych złotych. Szacunek do weryfikacji księgowej, nie deklaracja."
          : "Szacunek do planowania płynności: VAT należny z faktur bieżącego okresu, bez VAT naliczonego z zakupów. To nie jest deklaracja podatkowa.",
      },
    },
    costsByCategory90,
    documents: {
      pendingCount: pendingDocuments,
      totalCount: input.documents.length,
      provenance: {
        source: "document",
        asOf,
        confidence: "high",
        note: "Dokumenty przyjęte do pipeline'u oczekujące na przetworzenie.",
      },
    },
    integrations: {
      ...input.integrations,
      provenance: {
        source: "calculated",
        asOf,
        confidence: "high",
        note: "Stan połączeń KSeF i bankowości zapisany w SALDO.",
      },
    },
    grantFirewall: {
      restrictedMinor,
      restrictedGrantMinor: input.grantFirewall?.restrictedGrantMinor ?? 0,
      restrictedDonationsMinor:
        input.grantFirewall?.restrictedDonationsMinor ?? 0,
      freeMinor,
      projects: input.grantFirewall?.projects ?? [],
      provenance: {
        source: "grant",
        asOf,
        confidence: "high",
        note: "Grant Firewall: środki dotacji (transze otrzymane minus koszty kwalifikowalne finansowane z dotacji, per projekt) i niewykorzystane darowizny celowe nie są gotówką swobodną. Płynność i prognoza liczone są od gotówki swobodnej.",
      },
    },
    inventory: {
      valueMinor: input.inventory?.valueMinor ?? 0,
      productCount: input.inventory?.productCount ?? 0,
      warehouseCount: input.inventory?.warehouseCount ?? 0,
      lowStockCount: input.inventory?.lowStockCount ?? 0,
      provenance: {
        source: "calculated",
        asOf,
        confidence: "high",
        note: "Ewidencja magazynowa SALDO: wartość zapasów wg wybranej metody wyceny (FIFO albo średnia ważona), stany per magazyn.",
      },
    },
    fixedAssets: {
      netMinor: input.fixedAssets?.netMinor ?? 0,
      grossMinor: input.fixedAssets?.grossMinor ?? 0,
      count: input.fixedAssets?.count ?? 0,
      provenance: {
        source: "calculated",
        asOf,
        confidence: "high",
        note: "Ewidencja środków trwałych SALDO: wartość bilansowa netto aktywnych środków po umorzeniu.",
      },
    },
    payroll: {
      employeeCount: input.payroll?.employeeCount ?? 0,
      monthlyEmployerCostMinor: input.payroll?.monthlyEmployerCostMinor ?? 0,
      unpaidNetMinor: input.payroll?.unpaidNetMinor ?? 0,
      zusDueMinor: input.payroll?.zusDueMinor ?? 0,
      pitDueMinor: input.payroll?.pitDueMinor ?? 0,
      provenance: {
        source: "calculated",
        asOf,
        confidence: "high",
        note: "Kadry i płace SALDO: zatwierdzone listy płac; zobowiązania netto/ZUS/PIT do wypłaty, bez danych osobowych.",
      },
    },
    health: {
      ...health,
      provenance: {
        source: "calculated",
        asOf,
        confidence: health.score === null ? "low" : "medium",
        note: "Przejrzysta formuła wagowa (płynność 35, przeterminowane należności 25, regularność wpływów 20, bufor VAT 20); składniki bez danych są wyłączane i wagi renormalizowane.",
      },
    },
  };
}
