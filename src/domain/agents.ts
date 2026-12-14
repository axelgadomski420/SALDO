/**
 * SALDO agents, Stage II: rule-based analysts over the Digital Twin.
 *
 * Agents in this increment only analyze, warn and recommend — they never
 * execute financial operations (that is Stage IV, behind mandates and
 * Guardian verification). Each agent is a pure function
 * (twin + forecast + extras → findings) so its behaviour is deterministic
 * and unit-testable. Optional AI explanations go through the AI Router,
 * are marked verified:false, and never change a finding.
 */
import type { CashflowForecast } from "./forecast.ts";
import {
  legalFindings,
  type DocumentRiskFlag,
  type LegalChange,
  type LegalObligation,
} from "./legal.ts";
import type { OrganizationKind } from "./organizations.ts";
import { scoutFindings, type ScoutSignal } from "./scout.ts";
import { diffDays, type DigitalTwin, type TwinTransactionInput } from "./twin.ts";
import { brainFindings, type BrainContext } from "./brain.ts";
import type { TermAlert } from "./governance.ts";
import type {
  HouseholdAnomaly,
  HouseholdRecommendation,
  SubscriptionAlert,
} from "./household.ts";

export type AgentId =
  | "cfo"
  | "future"
  | "guardian"
  | "tax"
  | "accountant"
  | "ngo"
  | "ceo"
  | "strategist"
  | "red-team"
  | "scout"
  | "legal"
  | "operator"
  | "learning"
  | "payroll"
  | "banking"
  | "memory"
  | "government"
  | "document"
  | "payment"
  | "supplier"
  | "grant";

export interface AgentDefinition {
  readonly id: AgentId;
  readonly name: string;
  readonly responsibility: string;
  readonly tools: readonly string[];
}

export const AGENTS: readonly AgentDefinition[] = [
  {
    id: "cfo",
    name: "SALDO CFO",
    responsibility: "Płynność, marża, koncentracja kosztów i rozjazd wyniku z gotówką (raporty finansowe)",
    tools: ["digital-twin", "bank-transactions", "receivables"],
  },
  {
    id: "future",
    name: "SALDO FUTURE",
    responsibility: "Ryzyko płynności z prognozy i przeterminowane należności",
    tools: ["digital-twin", "cashflow-forecast"],
  },
  {
    id: "tax",
    name: "SALDO TAX",
    responsibility: "Terminy i kwoty podatkowe z Tax Engine: zbliżające się i przeterminowane obowiązki, braki danych, koniec preferencji ZUS",
    tools: ["tax-engine", "tax-calendar", "digital-twin"],
  },
  {
    id: "accountant",
    name: "SALDO ACCOUNTANT",
    responsibility: "Dekretacja i księgi: propozycje oczekujące, dokumenty bez dekretacji, zamykanie okresów, zgodność rejestrów VAT",
    tools: ["posting-proposals", "journal", "vat-registers", "receivables"],
  },
  {
    id: "ngo",
    name: "SALDO NGO",
    responsibility: "Projekty grantowe: budżety linii, wkład własny, terminy sprawozdań, Grant Firewall i darowizny celowe",
    tools: ["grant-projects", "budget-lines", "donations", "grant-firewall"],
  },
  {
    id: "guardian",
    name: "SALDO GUARDIAN",
    responsibility: "Niezależna kontrola: niedopasowane transakcje, problematyczne faktury, świeżość integracji; weryfikacja pakietów decyzyjnych kolektywu",
    tools: ["digital-twin", "documents", "integrations", "decision-packages"],
  },
  {
    id: "strategist",
    name: "SALDO STRATEGIST",
    responsibility: "Scenariusze decyzyjne what-if na twinie, prognozie i raportach: ceny, koszty, DSO, bufor, tempo dotacji — z założeniami i rankingiem",
    tools: ["digital-twin", "cashflow-forecast", "financial-reports", "strategy-simulations"],
  },
  {
    id: "red-team",
    name: "SALDO RED TEAM",
    responsibility: "Regułowa krytyka scenariuszy z danych: koncentracja, odrzucenia z pamięci doświadczeń, braki danych, sezonowość",
    tools: ["strategy-simulations", "experience-memory", "digital-twin"],
  },
  {
    id: "scout",
    name: "SALDO SCOUT",
    responsibility: "Okazje i sygnały: rosnący i uśpieni kontrahenci, koszty rosnące szybciej niż przychody, sezonowość, nadwyżka gotówki, kursy NBP z oficjalnego źródła",
    tools: ["sales-invoices", "bank-transactions", "digital-twin", "nbp-fx"],
  },
  {
    id: "legal",
    name: "SALDO LEGAL",
    responsibility: "Compliance informacyjnie (nie porada prawna): kalendarz obowiązków z podstawą prawną, rejestr zmian prawnych ze źródłami, flagi ryzyka umów z danych w systemie",
    tools: ["legal-calendar", "legal-changes", "documents"],
  },
  {
    id: "operator",
    name: "SALDO OPERATOR",
    responsibility: "Bezpieczne operacje wewnętrzne z kolejki: odświeżanie ustaleń, propozycje dekretacji, briefing, raporty, kursy NBP, synchronizacja KSeF read-only — bez skutku finansowego i prawnego; operacje mandatowe odrzuca",
    tools: ["operator-queue", "operator-schedules", "pcafe-lite"],
  },
  {
    id: "learning",
    name: "SALDO LEARNING",
    responsibility: "Meta-analiza kolektywu: karty skuteczności, wykrywanie dryfu i propozycje strojenia priorytetów w trybie shadow z backtestem — zmiany tylko za decyzją człowieka, w jawnych granicach i odwracalne",
    tools: ["experience-memory", "scorecards", "shadow-backtest"],
  },
  {
    id: "payroll",
    name: "SALDO HR / PAYROLL",
    responsibility: "Kadry i płace: końce umów, terminy DRA i zaliczek PIT płatnika, brak danych do wypłaty, niezatwierdzone listy płac",
    tools: ["employees", "employment-contracts", "payroll-runs", "tax-calendar"],
  },
  {
    id: "banking",
    name: "SALDO BANKING",
    responsibility: "Połączenia bankowe read-only: wygasające zgody PSD2, nieudane synchronizacje, deterministyczne anomalie transakcji, rosnące opłaty bankowe, nieaktywne rachunki i propozycje dopasowań o wysokiej pewności do mandatu",
    tools: ["bank-connections", "bank-transactions", "bank-accounts", "transaction-matches"],
  },
  {
    id: "memory",
    name: "SALDO MEMORY",
    responsibility: "Pamięć projektu: konflikty decyzji, nieaktualne i niezweryfikowane informacje, propozycje aktualizacji — bez zapisywania hipotez jako faktów",
    tools: ["memory-records", "decision-registry"],
  },
  {
    id: "government",
    name: "SALDO GOVERNMENT",
    responsibility: "Sprawy urzędowe: właściwy organ, terminy odwołań, brakujące dokumenty i zablokowane kroki — przygotowuje, nie składa samodzielnie",
    tools: ["cases", "case-deadlines", "case-checklist"],
  },
  {
    id: "document",
    name: "SALDO DOCUMENT",
    responsibility: "Dokumenty: klasyfikacja, kompletność ekstrakcji, możliwe duplikaty i wygasające dokumenty/umowy",
    tools: ["documents", "document-extractions", "evidence-id"],
  },
  {
    id: "payment",
    name: "SALDO PAYMENT",
    responsibility: "Przygotowanie płatności: odbiorca, kwota, tytuł, blokada duplikatów i limitów, pakiet do akceptacji człowieka — nigdy nie wykonuje przelewu",
    tools: ["payment-packages", "purchase-invoices", "bank-transactions"],
  },
  {
    id: "supplier",
    name: "SALDO SUPPLIER",
    responsibility: "Dostawcy: rosnące zakupy, koncentracja, wygasające umowy i alternatywy z kartoteki kontrahentów",
    tools: ["counterparties", "purchase-invoices", "contracts"],
  },
  {
    id: "grant",
    name: "SALDO GRANT",
    responsibility: "Granty: ręcznie dodane nabory z regulaminem, kwalifikowalność, tempo wydatkowania i terminy rozliczeń — bez wymyślania konkursów",
    tools: ["grant-projects", "grant-calls", "grant-deadlines", "grant-firewall"],
  },
  {
    id: "ceo",
    name: "SALDO CEO",
    responsibility: "Koordynator kolektywu: deduplikacja ustaleń, konflikty między agentami, Top 3 priorytety i pakiety decyzyjne dla człowieka",
    tools: ["agent-findings", "strategy-simulations", "decision-packages", "experience-memory"],
  },
];

export type FindingSeverity = "info" | "warning" | "critical";

export interface FindingEvidence {
  readonly kind:
    | "invoice"
    | "transaction"
    | "document"
    | "integration"
    | "forecast"
    | "tax-obligation"
    | "posting-proposal"
    | "accounting-period"
    | "grant-project"
    | "donation"
    | "grant-deadline"
    | "legal-obligation"
    | "legal-act"
    | "legal-change"
    | "external-source"
    | "operator-task"
    | "learning-proposal"
    | "fixed-asset"
    | "payroll"
    | "financial-statement"
    | "inventory-item"
    | "counterparty"
    | "sales-offer"
    | "sales-order"
    | "bank-connection"
    | "bank-account"
    | "memory-record"
    | "case"
    | "payment-package"
    | "grant-call";
  readonly id: string;
  readonly label: string;
}

export interface FindingDraft {
  readonly agentId: AgentId;
  readonly type: string;
  readonly severity: FindingSeverity;
  readonly title: string;
  readonly description: string;
  readonly evidence: readonly FindingEvidence[];
  readonly recommendation: string;
  /** Stable identity for deduplication of open findings. */
  readonly dedupeKey: string;
}

export interface AgentExtras {
  readonly transactions: readonly TwinTransactionInput[];
  readonly problematicInvoices: readonly {
    id: string;
    number: string;
    status: string;
  }[];
  readonly pendingDocumentsOld: readonly { id: string; receivedAt: string }[];
  readonly rejectedDocuments: readonly { id: string }[];
  /** Tax Engine context; absent only in pure-domain tests. */
  readonly tax?: TaxAgentContext;
  /** Accounting context; absent only in pure-domain tests. */
  readonly accounting?: AccountingAgentContext;
  /** NGO grant context; present only for kind=ngo organizations. */
  readonly ngo?: NgoAgentContext;
  /** Financial-report context for the CFO; absent without report data. */
  readonly reports?: CfoReportContext;
  /** SCOUT signals computed from internal data + cached NBP rates. */
  readonly scout?: ScoutAgentContext;
  /** LEGAL compliance context; absent only in pure-domain tests. */
  readonly legal?: LegalAgentContext;
  /** HR/payroll context; absent only in pure-domain tests. */
  readonly payroll?: PayrollAgentContext;
  /** Financial-statement readiness; absent for JDG without full books. */
  readonly statements?: StatementAgentContext | null;
  /** Annual tax return readiness (CIT-8/PIT) for the TAX agent. */
  readonly annualTax?: AnnualTaxAgentContext | null;
  /** CRM counterparty risk context; absent in pure-domain tests. */
  readonly crm?: CrmAgentContext;
  /** Collections context; absent in pure-domain tests. */
  readonly collections?: CollectionsAgentContext;
  /** Sales offers/orders context; absent in pure-domain tests. */
  readonly sales?: SalesAgentContext;
  /** Banking connections/anomalies context; absent in pure-domain tests. */
  readonly banking?: BankingAgentContext;
  /** SALDO BRAIN contexts (Etap C); absent in pure-domain tests. */
  readonly brain?: BrainContext;
  /** Household budget context (PRIVATE); absent without household data. */
  readonly household?: HouseholdAgentContext;
  /** Governance context (COMPANY/FOUNDATION); absent without a profile. */
  readonly governance?: GovernanceAgentContext;
  /** Controlling context; absent without an approved budget. */
  readonly controlling?: ControllingAgentContext;
  /** Projects & time context; absent without projects or signals. */
  readonly projects?: ProjectsAgentContext;
}

export interface ProjectsAgentContext {
  readonly alerts: readonly {
    projectId: string; projectName: string; alert: string;
    usedMinutesPercent: number | null; usedCostPercent: number | null;
  }[];
  readonly negativeMargin: readonly {
    projectId: string; projectName: string;
    marginMinor: number; marginPercent: number | null;
  }[];
  readonly unbilled: readonly {
    projectId: string; projectName: string; unbilledMinor: number;
  }[];
  readonly overdueTasks: readonly {
    projectName: string; title: string; dueDate: string;
  }[];
}

export interface ControllingAgentContext {
  readonly year: number;
  readonly budgetName: string;
  readonly alerts: readonly {
    costCenterId: string | null; centerName: string | null;
    category: string; plannedYtdMinor: number; actualYtdMinor: number;
    usedPercent: number | null; alert: string;
  }[];
  readonly resultVarianceMinor: number;
  readonly forecastResultMinor: number;
  readonly marginPercent: number | null;
  readonly breakEvenRevenueMinor: number | null;
}

export interface GovernanceAgentContext {
  readonly profileKind: string;
  readonly overdue: readonly {
    id: string; kind: string; title: string; dueDate: string;
    deadlineKind: string; legalBasis: string | null; daysLeft: number;
  }[];
  readonly upcoming: readonly {
    id: string; kind: string; title: string; dueDate: string;
    deadlineKind: string; legalBasis: string | null; daysLeft: number;
  }[];
  readonly termAlerts: readonly TermAlert[];
  readonly volunteersNeedingWritten: readonly {
    id: string; fullName: string; startDate: string;
  }[];
}

export interface HouseholdAgentContext {
  readonly month: string;
  readonly balanceActualMinor: number;
  readonly incomeActualMinor: number;
  readonly expenseActualMinor: number;
  readonly savingsRatePercent: number | null;
  readonly emergencyMonths: number | null;
  readonly subscriptionAlerts: readonly SubscriptionAlert[];
  readonly anomalies: readonly HouseholdAnomaly[];
  readonly recommendations: readonly HouseholdRecommendation[];
  readonly monthEndBaseMinor: number;
  readonly monthEndFirstNegativeDate: string | null;
  readonly overdueBills: readonly {
    id: string;
    title: string;
    amountMinor: number;
    nextDueDate: string;
  }[];
}

export interface BankingAgentContext {
  readonly connections: readonly {
    id: string;
    provider: string;
    providerName: string | null;
    status: string;
    consentExpiresAt: string | null;
    consentDaysLeft: number | null;
    consentLevel: string;
    lastSyncAt: string | null;
    lastError: string | null;
    syncFailures: number;
  }[];
  readonly anomalies: readonly {
    kind: string;
    transactionId: string;
    counterpartyName: string | null;
    amountMinor: number;
    currency: string;
    bookingDate: string;
    detail: string;
    severity: "warning" | "critical";
  }[];
  readonly bankFees: {
    last30Minor: number;
    prior30Minor: number;
    rising: boolean;
  };
  readonly inactiveAccounts: readonly {
    id: string;
    ibanMasked: string | null;
    currency: string;
    balanceMinor: number | null;
    lastTransactionAt: string | null;
  }[];
  readonly foreignCurrencyAccounts: number;
  /** Match proposals at/above the mandate confidence bar (score ≥ 85). */
  readonly highConfidenceMatches: readonly {
    id: string;
    score: number;
    amountMinor: number;
    currency: string;
    label: string;
  }[];
}

export interface CrmAgentContext {
  readonly risky: readonly {
    id: string; name: string; score: number | null; grade: string | null;
    overdueMinor: number; openMinor: number;
    concentrationPct: number | null; vatStatus: string | null;
    creditLimitMinor: number | null; creditExceeded: boolean;
  }[];
  readonly overdueTasks: number;
  readonly pipelineWeightedMinor: number;
}

export interface CollectionsAgentContext {
  readonly overdueTotalMinor: number;
  readonly overdueCount: number;
  readonly over90Minor: number;
  readonly badDebtEligibleCount: number;
  readonly badDebtEligibleVatMinor: number;
  readonly brokenPromises: number;
  readonly dsoDays: number | null;
  readonly topDebtors: readonly {
    name: string; totalDueMinor: number; daysOverdue: number; number: string;
  }[];
}

export interface SalesAgentContext {
  readonly expiringOffers: readonly {
    id: string; number: string; buyerName: string; grossMinor: number;
    currency: string; validUntil: string; status: string;
  }[];
  readonly openOrders: number;
  readonly overdueOrders: readonly {
    id: string; number: string; buyerName: string;
    expectedDeliveryDate: string; backlogNetMinor: number;
  }[];
  readonly backlogNetMinor: number;
}

export interface AnnualTaxAgentContext {
  readonly form: string;
  readonly year: number;
  readonly deadline: string;
  readonly status: string;
  readonly payableMinor: number | null;
  readonly expiringLosses: readonly {
    readonly lossYear: number;
    readonly remainingMinor: number;
  }[];
}

export interface StatementAgentContext {
  readonly year: number;
  readonly prepareDue: string;
  readonly approveDue: string;
  readonly status: string | null;
  readonly blockers: number;
  readonly warnings: number;
  readonly balanced: boolean;
}

export interface PayrollAgentContext {
  readonly employeeCount: number;
  readonly activeContracts: number;
  readonly contractsEndingSoon: readonly {
    readonly employeeName: string;
    readonly kind: string;
    readonly endDate: string;
  }[];
  readonly missingIbanCount: number;
  readonly latestRunPeriod: string | null;
  readonly latestRunStatus: string | null;
  readonly unpaidApproved: readonly {
    readonly period: string;
    readonly paymentDate: string;
    readonly netTotalMinor: number;
    readonly zusTotalMinor: number;
    readonly pitTotalMinor: number;
  }[];
  readonly deadlines: readonly {
    readonly kind: string;
    readonly dueDate: string;
    readonly amountMinor: number | null;
  }[];
}

export interface ScoutAgentContext {
  readonly signals: readonly ScoutSignal[];
}

export interface LegalAgentContext {
  readonly kind: OrganizationKind;
  readonly obligations: readonly LegalObligation[];
  readonly changes: readonly LegalChange[];
  readonly documentFlags: readonly DocumentRiskFlag[];
  readonly acts?: readonly import("./legal.ts").LegalActFindingInput[];
  readonly contracts?: readonly import("./legal.ts").ContractFindingInput[];
}

export interface CfoReportContext {
  readonly periodLabel: string;
  readonly marginPercent: number | null;
  readonly previousMarginPercent: number | null;
  readonly concentrationTop1Percent: number | null;
  readonly concentrationTop3Percent: number | null;
  readonly topCounterpartyName: string | null;
  readonly operatingResultMinor: number | null;
  readonly cashFlowNetMinor: number | null;
}

export interface NgoAgentContext {
  readonly projects: readonly {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly periodStart: string;
    readonly periodEnd: string;
    readonly grantAmountMinor: number;
    readonly grantAllocatedMinor: number;
    readonly ownAllocatedMinor: number;
    readonly requiredOwnMinor: number;
    readonly projectBalanceMinor: number;
    readonly lines: readonly {
      readonly name: string;
      readonly category: string;
      readonly limitMinor: number;
      readonly usedMinor: number;
      readonly usagePercent: number;
    }[];
  }[];
  readonly deadlines: readonly {
    readonly id: string;
    readonly projectId: string;
    readonly projectName: string;
    readonly title: string;
    readonly dueDate: string;
    readonly status: string;
  }[];
  readonly rejectedAllocations: readonly {
    readonly id: string;
    readonly projectName: string;
    readonly description: string;
    readonly reasons: readonly string[];
  }[];
  readonly unusedRestrictedDonations: readonly {
    readonly id: string;
    readonly purpose: string | null;
    readonly unusedMinor: number;
    readonly donationDate: string;
  }[];
}

export interface AccountingAgentContext {
  readonly pendingProposals: readonly {
    readonly id: string;
    readonly description: string;
    readonly createdAt: string;
    readonly period: string;
  }[];
  readonly unpostedDocuments: readonly {
    readonly id: string;
    readonly evidenceId: string;
    readonly receivedAt: string;
  }[];
  /** Open periods older than the current month, ready to close. */
  readonly periodsToClose: readonly {
    readonly period: string;
    readonly proposedCount: number;
  }[];
  /** VAT register vs Tax Engine for the checked period; null = unknown. */
  readonly vatRegisterDifferenceMinor: number | null;
  readonly vatPeriod: string;
  /** Corrective invoices needing attention (pending/unlinked/unsettled). */
  readonly corrections?: readonly {
    readonly kind: string;
    readonly id: string;
    readonly label: string;
    readonly detail: string;
  }[];
  /** Fixed-assets register hygiene; absent without a register. */
  readonly fixedAssets?: {
    readonly missingDepreciation: readonly {
      readonly id: string;
      readonly label: string;
      readonly period: string;
    }[];
    readonly fullyDepreciatedInUse: readonly {
      readonly id: string;
      readonly label: string;
    }[];
    readonly lastInventoryDate: string | null;
    readonly activeCount: number;
  };
}

export interface TaxAgentContext {
  readonly settingsConfigured: boolean;
  readonly obligations: readonly {
    readonly id: string | null;
    readonly kind: string;
    readonly period: string;
    readonly title: string;
    readonly dueDate: string;
    readonly status: string;
    readonly estimatedAmountMinor: number | null;
    readonly amountComplete: boolean;
  }[];
  readonly warnings: readonly string[];
  readonly jpk?: {
    readonly period: string;
    readonly kind: string;
    readonly dueDate: string;
    readonly status: string | null;
    readonly blockers: number;
    readonly warnings: number;
    readonly payableMinor: number | null;
  } | null;
  readonly zusVariant: string;
  readonly zusPreferenceEndDate: string | null;
}

function zl(minor: number): string {
  return `${(minor / 100).toLocaleString("pl-PL", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} zł`;
}

/** SALDO CFO: liquidity buffer, cost growth, counterparty concentration. */
export function cfoFindings(
  twin: DigitalTwin,
  extras: AgentExtras,
): FindingDraft[] {
  const findings: FindingDraft[] = [];
  const monthlyOutflow = twin.flows.outflow90Minor / 3;

  if (twin.cash.totalMinor !== null && monthlyOutflow > 0) {
    const months = twin.cash.totalMinor / monthlyOutflow;
    if (months < 1) {
      findings.push({
        agentId: "cfo",
        type: "liquidity-buffer-low",
        severity: twin.cash.totalMinor < 0 ? "critical" : "warning",
        title: "Niski bufor płynności",
        description: `Gotówka ${zl(twin.cash.totalMinor)} pokrywa ok. ${months.toFixed(1)} mies. przeciętnych obciążeń (${zl(Math.round(monthlyOutflow))}/mies. z ostatnich 90 dni).`,
        evidence: [],
        recommendation:
          "Przyspiesz ściąganie należności lub ogranicz wydatki, aby odbudować bufor do co najmniej 1 miesiąca obciążeń.",
        dedupeKey: "cfo:liquidity-buffer-low",
      });
    }
  }

  // Cost growth: last 30 days vs the previous 30, per category.
  const costWindow = (fromDaysAgo: number, toDaysAgo: number) => {
    const map = new Map<string, number>();
    for (const tx of extras.transactions) {
      if (tx.amountMinor >= 0) continue;
      const age = diffDays(tx.bookingDate, twin.asOf);
      if (age < toDaysAgo || age >= fromDaysAgo) continue;
      map.set(tx.category, (map.get(tx.category) ?? 0) + -tx.amountMinor);
    }
    return map;
  };
  const recent = costWindow(30, 0);
  const previous = costWindow(60, 30);
  for (const [category, recentMinor] of recent) {
    const previousMinor = previous.get(category) ?? 0;
    if (previousMinor < 50_00) continue; // ignore noise below 50 zł
    if (recentMinor > previousMinor * 1.3 && recentMinor - previousMinor > 100_00) {
      findings.push({
        agentId: "cfo",
        type: "cost-growth",
        severity: "warning",
        title: `Rosnące koszty: ${category}`,
        description: `Wydatki kategorii ${category} wzrosły z ${zl(previousMinor)} do ${zl(recentMinor)} (ostatnie 30 dni vs poprzednie 30).`,
        evidence: [],
        recommendation: "Sprawdź przyczynę wzrostu i czy jest jednorazowy, czy stały.",
        dedupeKey: `cfo:cost-growth:${category}`,
      });
    }
  }

  // Counterparty concentration in open receivables.
  const open = twin.receivables.openMinor;
  if (open > 0) {
    const byBuyer = new Map<string, number>();
    for (const item of twin.receivables.items) {
      byBuyer.set(item.buyerName, (byBuyer.get(item.buyerName) ?? 0) + item.openMinor);
    }
    for (const [buyer, amount] of byBuyer) {
      if (amount / open > 0.5) {
        findings.push({
          agentId: "cfo",
          type: "counterparty-concentration",
          severity: "warning",
          title: "Koncentracja należności na jednym kontrahencie",
          description: `${buyer} odpowiada za ${Math.round((amount / open) * 100)}% otwartych należności (${zl(amount)} z ${zl(open)}). Opóźnienie tego jednego płatnika zagrozi płynności.`,
          evidence: twin.receivables.items
            .filter((i) => i.buyerName === buyer)
            .map((i) => ({
              kind: "invoice" as const,
              id: i.invoiceId,
              label: `${i.number}: ${zl(i.openMinor)}`,
            })),
          recommendation:
            "Rozważ krótszy termin płatności, zaliczkę lub dywersyfikację przychodów.",
          dedupeKey: `cfo:concentration:${buyer.toLowerCase()}`,
        });
      }
    }
  }

  // Financial-report findings (previous closed month vs the one before).
  const report = extras.reports;
  if (report) {
    if (
      report.marginPercent !== null &&
      report.previousMarginPercent !== null &&
      report.previousMarginPercent - report.marginPercent > 5
    ) {
      findings.push({
        agentId: "cfo",
        type: "margin-drop",
        severity: "warning",
        title: "Marża operacyjna spada",
        description: `Marża za ${report.periodLabel} wyniosła ${report.marginPercent}% wobec ${report.previousMarginPercent}% w poprzednim okresie — spadek o ponad 5 punktów procentowych (raport finansowy SALDO).`,
        evidence: [{ kind: "forecast", id: "report", label: `Raport ${report.periodLabel}` }],
        recommendation:
          "Sprawdź strukturę kosztów i ceny w raporcie finansowym; ustal, czy spadek jest jednorazowy, czy trwały.",
        dedupeKey: `cfo:margin-drop:${report.periodLabel}`,
      });
    }
    if (
      report.concentrationTop1Percent !== null &&
      report.concentrationTop1Percent > 50
    ) {
      findings.push({
        agentId: "cfo",
        type: "cost-concentration",
        severity: "warning",
        title: "Koncentracja kosztów na jednym dostawcy",
        description: `${report.topCounterpartyName ?? "Największy dostawca"} odpowiada za ${report.concentrationTop1Percent}% kosztów zakupowych za ${report.periodLabel}. Podwyżka lub przerwa u tego dostawcy uderzy w cały wynik.`,
        evidence: [{ kind: "forecast", id: "report", label: `Raport ${report.periodLabel}` }],
        recommendation:
          "Rozważ alternatywnego dostawcę lub negocjację warunków; monitoruj udział w kolejnych raportach miesięcznych.",
        dedupeKey: `cfo:cost-concentration:${report.periodLabel}`,
      });
    }
    if (
      report.operatingResultMinor !== null &&
      report.operatingResultMinor > 0 &&
      report.cashFlowNetMinor !== null &&
      report.cashFlowNetMinor < 0
    ) {
      findings.push({
        agentId: "cfo",
        type: "profit-cash-divergence",
        severity: "warning",
        title: "Zysk bez gotówki: rozjazd wyniku i przepływu",
        description: `Wynik operacyjny za ${report.periodLabel} to ${zl(report.operatingResultMinor)}, ale przepływ pieniężny netto wyniósł ${zl(report.cashFlowNetMinor)}. Firma zarabia na papierze, a gotówka odpływa — zwykle przez rosnące należności lub zapasy zobowiązań.`,
        evidence: [{ kind: "forecast", id: "report", label: `Raport ${report.periodLabel}` }],
        recommendation:
          "Sprawdź wiekowanie należności i DSO w raporcie; przyspiesz ściąganie płatności przed kolejnym zamknięciem miesiąca.",
        dedupeKey: `cfo:profit-cash-divergence:${report.periodLabel}`,
      });
    }
  }

  return findings;
}

/** CFO/FUTURE household findings (PRIVATE budget, deterministic). */
export function householdFindings(extras: AgentExtras): FindingDraft[] {
  const household = extras.household;
  if (!household) return [];
  const findings: FindingDraft[] = [];
  if (household.incomeActualMinor > 0 && household.balanceActualMinor < 0) {
    findings.push({
      agentId: "cfo",
      type: "household-negative-balance",
      severity: "warning",
      title: "Budżet domowy: wydatki przekraczają dochody",
      description: `W miesiącu ${household.month} dochody ${zl(household.incomeActualMinor)}, wydatki ${zl(household.expenseActualMinor)}, saldo ${zl(household.balanceActualMinor)}.`,
      evidence: [{ kind: "forecast", id: "household", label: `Budżet domowy ${household.month}` }],
      recommendation: "Ogranicz wydatki zmienne albo przesuń płatności, aby zamknąć miesiąc bez deficytu.",
      dedupeKey: `cfo:household-negative:${household.month}`,
    });
  }
  for (const alert of household.subscriptionAlerts) {
    findings.push({
      agentId: "cfo",
      type: alert.kind === "price-increase" ? "household-subscription-increase" : "household-subscription-renewal",
      severity: "warning",
      title: alert.kind === "price-increase"
        ? `Podwyżka subskrypcji: ${alert.name}`
        : `Odnowienie subskrypcji: ${alert.name}`,
      description: alert.detailPl,
      evidence: [{ kind: "forecast", id: alert.subscriptionId, label: alert.name }],
      recommendation: "Zdecyduj przed odnowieniem, czy subskrypcja jest nadal potrzebna.",
      dedupeKey: `cfo:household-subscription:${alert.subscriptionId}:${alert.kind}`,
    });
  }
  for (const anomaly of household.anomalies) {
    findings.push({
      agentId: "cfo",
      type: "household-expense-anomaly",
      severity: "warning",
      title: `Anomalia wydatków domowych: ${anomaly.labelPl}`,
      description: anomaly.detailPl,
      evidence: [{ kind: "forecast", id: "household", label: `Budżet domowy ${household.month}` }],
      recommendation: "Sprawdź, czy wzrost jest jednorazowy; jeśli tak, nie zmieniaj planu.",
      dedupeKey: `cfo:household-anomaly:${anomaly.category}:${household.month}`,
    });
  }
  if (household.emergencyMonths !== null && household.emergencyMonths < 3) {
    findings.push({
      agentId: "cfo",
      type: "household-emergency-fund-low",
      severity: "warning",
      title: "Fundusz awaryjny poniżej 3 miesięcy wydatków",
      description: `Fundusz awaryjny pokrywa ${household.emergencyMonths} mies. przeciętnych wydatków domowych.`,
      evidence: [{ kind: "forecast", id: "household", label: "Fundusz awaryjny" }],
      recommendation: "Buduj fundusz awaryjny do 3–6 miesięcy wydatków przed dodatkowymi celami.",
      dedupeKey: "cfo:household-emergency-fund",
    });
  }
  for (const bill of household.overdueBills) {
    findings.push({
      agentId: "future",
      type: "household-bill-overdue",
      severity: "warning",
      title: `Rachunek po terminie: ${bill.title}`,
      description: `Rachunek ${bill.title} ${zl(bill.amountMinor)} miał termin ${bill.nextDueDate} i nie został oznaczony jako opłacony.`,
      evidence: [{ kind: "forecast", id: bill.id, label: bill.title }],
      recommendation: "Opłać rachunek albo oznacz go jako opłacony w budżecie domowym.",
      dedupeKey: `future:household-bill:${bill.id}:${bill.nextDueDate}`,
    });
  }
  if (household.monthEndFirstNegativeDate) {
    findings.push({
      agentId: "future",
      type: "household-month-end-negative",
      severity: "critical",
      title: "Prognoza budżetu domowego: saldo poniżej zera przed końcem miesiąca",
      description: `Future Engine: po rachunkach, subskrypcjach i ratach saldo spada poniżej zera ${household.monthEndFirstNegativeDate}; prognoza końca miesiąca ${zl(household.monthEndBaseMinor)}.`,
      evidence: [{ kind: "forecast", id: "household", label: `Budżet domowy ${household.month}` }],
      recommendation: "Przesuń wydatki, przyspiesz wpływy albo wykorzystaj fundusz awaryjny świadomie, z planem odbudowy.",
      dedupeKey: `future:household-month-end:${household.month}`,
    });
  }
  return findings;
}


/** CFO/STRATEGIST controlling findings (budget variance, deterministic). */
export function controllingFindings(extras: AgentExtras): FindingDraft[] {
  const controlling = extras.controlling;
  if (!controlling) return [];
  const findings: FindingDraft[] = [];
  for (const alert of controlling.alerts) {
    const over = alert.alert === "over";
    findings.push({
      agentId: "cfo",
      type: over ? "budget-overrun" : "budget-threshold",
      severity: over ? "critical" : "warning",
      title: over
        ? `Budżet przekroczony: ${alert.centerName ?? "cała organizacja"} / ${alert.category}`
        : `Budżet blisko progu: ${alert.centerName ?? "cała organizacja"} / ${alert.category}`,
      description: `Plan YTD ${zl(alert.plannedYtdMinor)}, wykonanie ${zl(alert.actualYtdMinor)}${alert.usedPercent === null ? "" : ` (${alert.usedPercent}% planu)`} w budżecie ${controlling.budgetName} ${controlling.year}.`,
      evidence: [{ kind: "forecast", id: "controlling", label: `Budżet ${controlling.budgetName} ${controlling.year}` }],
      recommendation: over
        ? "Zatrzymaj dalsze wydatki w tej kategorii albo przygotuj rewizję budżetu z uzasadnieniem; miękka blokada wymaga uzasadnienia ponad plan."
        : "Monitoruj wydatki do końca okresu; przy obecnym tempie kategoria przekroczy plan.",
      dedupeKey: `cfo:budget-${alert.alert}:${controlling.year}:${alert.costCenterId ?? "org"}:${alert.category}`,
    });
  }
  if (controlling.resultVarianceMinor < 0) {
    findings.push({
      agentId: "strategist",
      type: "budget-result-variance",
      severity: "warning",
      title: "Wynik poniżej planu budżetu",
      description: `Wariancja wyniku YTD ${zl(controlling.resultVarianceMinor)}; prognoza wyniku na koniec roku ${zl(controlling.forecastResultMinor)}${controlling.marginPercent === null ? "" : `, marża ${controlling.marginPercent}%`}${controlling.breakEvenRevenueMinor === null ? "" : `, próg rentowności ${zl(controlling.breakEvenRevenueMinor)} przychodów`}.`,
      evidence: [{ kind: "forecast", id: "controlling", label: `Budżet ${controlling.budgetName} ${controlling.year}` }],
      recommendation: "Przeanalizuj centra z ujemną wariancją i zdecyduj: korekta kosztów, przyspieszenie przychodów albo rewizja budżetu.",
      dedupeKey: `strategist:budget-result:${controlling.year}`,
    });
  }
  return findings;
}

/** CFO/STRATEGIST projects & time findings (budgets, margin, unbilled). */
export function projectsFindings(extras: AgentExtras): FindingDraft[] {
  const projects = extras.projects;
  if (!projects) return [];
  const findings: FindingDraft[] = [];
  for (const alert of projects.alerts) {
    const over = alert.alert === "over";
    findings.push({
      agentId: "cfo",
      type: over ? "project-budget-overrun" : "project-budget-threshold",
      severity: over ? "critical" : "warning",
      title: over
        ? `Budżet projektu przekroczony: ${alert.projectName}`
        : `Budżet projektu blisko progu: ${alert.projectName}`,
      description: `Zużycie budżetu projektu ${alert.projectName}: czas ${alert.usedMinutesPercent === null ? "bez budżetu godzin" : `${alert.usedMinutesPercent}%`}, koszty ${alert.usedCostPercent === null ? "bez budżetu kosztów" : `${alert.usedCostPercent}%`}.`,
      evidence: [{ kind: "forecast", id: "projects", label: `Projekt ${alert.projectName}` }],
      recommendation: over
        ? "Zatrzymaj dalsze prace ponad budżet albo uzgodnij z klientem aneks/zwiększenie budżetu przed kontynuacją."
        : "Monitoruj tempo zużycia budżetu; przy obecnym tempie projekt przekroczy plan przed końcem.",
      dedupeKey: `cfo:project-budget-${alert.alert}:${alert.projectId}`,
    });
  }
  for (const item of projects.unbilled) {
    findings.push({
      agentId: "cfo",
      type: "project-unbilled-time",
      severity: "warning",
      title: `Niezafakturowany czas projektu: ${item.projectName}`,
      description: `Zatwierdzony czas fakturowalny projektu ${item.projectName} o wartości ${zl(item.unbilledMinor)} czeka na fakturę.`,
      evidence: [{ kind: "forecast", id: "projects", label: `Projekt ${item.projectName}` }],
      recommendation: "Wystaw fakturę za zatwierdzony czas albo świadomie przenieś rozliczenie na kolejny okres.",
      dedupeKey: `cfo:project-unbilled:${item.projectId}`,
    });
  }
  for (const item of projects.negativeMargin) {
    findings.push({
      agentId: "strategist",
      type: "project-negative-margin",
      severity: "warning",
      title: `Ujemna marża projektu: ${item.projectName}`,
      description: `Marża projektu ${item.projectName} wynosi ${zl(item.marginMinor)}${item.marginPercent === null ? "" : ` (${item.marginPercent}% przychodu)`} przy dotychczasowym przychodzie i kosztach czasu oraz bezpośrednich.`,
      evidence: [{ kind: "forecast", id: "projects", label: `Projekt ${item.projectName}` }],
      recommendation: "Przeanalizuj stawki i zakres projektu: renegocjacja stawki, ograniczenie czasu niefakturowalnego albo korekta zakresu.",
      dedupeKey: `strategist:project-margin:${item.projectId}`,
    });
  }
  for (const task of projects.overdueTasks) {
    findings.push({
      agentId: "strategist",
      type: "project-task-overdue",
      severity: "warning",
      title: `Zadanie po terminie: ${task.title}`,
      description: `Zadanie „${task.title}” w projekcie ${task.projectName} miało termin ${task.dueDate} i nadal nie jest ukończone.`,
      evidence: [{ kind: "forecast", id: "projects", label: `Projekt ${task.projectName}` }],
      recommendation: "Ukończ zadanie albo przesuń termin i zaktualizuj kamienie milowe projektu.",
      dedupeKey: `strategist:project-task-overdue:${task.projectName}:${task.title}:${task.dueDate}`,
    });
  }
  return findings;
}

/** LEGAL/GOVERNMENT governance findings (COMPANY/FOUNDATION deadlines). */
export function governanceFindings(extras: AgentExtras): FindingDraft[] {
  const governance = extras.governance;
  if (!governance) return [];
  const findings: FindingDraft[] = [];
  for (const obligation of governance.overdue) {
    findings.push({
      agentId: "government",
      type: "governance-obligation-overdue",
      severity: "critical",
      title: `Obowiązek governance po terminie: ${obligation.title}`,
      description: `Termin ${obligation.dueDate} (${obligation.deadlineKind}) minął ${-obligation.daysLeft} dni temu. Podstawa: ${obligation.legalBasis ?? "brak w rejestrze"}.`,
      evidence: [{ kind: "legal-obligation", id: obligation.id, label: obligation.title }],
      recommendation: "Wykonaj obowiązek ręcznie przez oficjalny kanał (KRS/CRBR/minister/NIW) i oznacz go w governance z dowodem złożenia.",
      dedupeKey: `government:governance-overdue:${obligation.id}`,
    });
  }
  for (const obligation of governance.upcoming) {
    findings.push({
      agentId: "government",
      type: "governance-obligation-upcoming",
      severity: "warning",
      title: `Zbliża się termin governance: ${obligation.title}`,
      description: `Termin ${obligation.dueDate} (${obligation.deadlineKind}) za ${obligation.daysLeft} dni. Podstawa: ${obligation.legalBasis ?? "brak w rejestrze"}.`,
      evidence: [{ kind: "legal-obligation", id: obligation.id, label: obligation.title }],
      recommendation: "Przygotuj dokumenty i zaplanuj złożenie przed terminem; SALDO nie składa wniosków do rejestrów samodzielnie.",
      dedupeKey: `government:governance-upcoming:${obligation.id}:${obligation.dueDate}`,
    });
  }
  for (const alert of governance.termAlerts) {
    findings.push({
      agentId: "legal",
      type: alert.kind === "expired" ? "governance-term-expired" : "governance-term-expiring",
      severity: alert.kind === "expired" ? "critical" : "warning",
      title: alert.kind === "expired"
        ? `Kadencja wygasła: ${alert.personName}`
        : `Kadencja kończy się wkrótce: ${alert.personName}`,
      description: alert.detailPl,
      evidence: [{ kind: "legal-obligation", id: alert.memberId, label: alert.personName }],
      recommendation: "Zweryfikuj mandat i reprezentację; powołaj organ uchwałą i zgłoś zmianę do KRS, jeśli wymaga wpisu.",
      dedupeKey: `legal:governance-term:${alert.memberId}:${alert.termEnd}`,
    });
  }
  for (const volunteer of governance.volunteersNeedingWritten) {
    findings.push({
      agentId: "legal",
      type: "governance-volunteer-written-agreement",
      severity: "warning",
      title: `Wolontariat bez porozumienia pisemnego: ${volunteer.fullName}`,
      description: `Świadczenia od ${volunteer.startDate} trwają ponad 30 dni bez odnotowanego porozumienia pisemnego (art. 44 ust. 4 ustawy o działalności pożytku publicznego i o wolontariacie).`,
      evidence: [{ kind: "legal-obligation", id: volunteer.id, label: volunteer.fullName }],
      recommendation: "Zawrzyj porozumienie pisemne określające zakres, sposób i czas świadczeń oraz warunki rozwiązania.",
      dedupeKey: `legal:governance-volunteer:${volunteer.id}`,
    });
  }
  return findings;
}

/** SALDO FUTURE: forecast liquidity risk and overdue receivables. */
export function futureFindings(
  twin: DigitalTwin,
  forecast: CashflowForecast,
): FindingDraft[] {
  const findings: FindingDraft[] = [];
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  const pessimistic = forecast.scenarios.find(
    (s) => s.assumptions.id === "pessimistic",
  );

  if (forecast.startingKnown && base?.firstNegativeDate) {
    findings.push({
      agentId: "future",
      type: "liquidity-risk",
      severity: "critical",
      title: "Prognoza: saldo spadnie poniżej zera",
      description: `W scenariuszu bazowym saldo po raz pierwszy spada poniżej zera ${base.firstNegativeDate} (minimum ${zl(base.minBalanceMinor)} dnia ${base.minBalanceDate}). Założenia: ${base.assumptions.description}`,
      evidence: [{ kind: "forecast", id: "base", label: "Scenariusz bazowy 90 dni" }],
      recommendation: forecast.liquidityGap
        ? forecast.liquidityGap.preventiveActions.join(" ")
        : "Przyspiesz wpływy (przypomnienia, krótsze terminy), przesuń wydatki lub przygotuj finansowanie pomostowe przed tą datą.",
      dedupeKey: "future:liquidity-risk:base",
    });
  } else if (forecast.startingKnown && pessimistic?.firstNegativeDate) {
    findings.push({
      agentId: "future",
      type: "liquidity-risk-pessimistic",
      severity: "warning",
      title: "Prognoza: ryzyko płynności w scenariuszu pesymistycznym",
      description: `Przy opóźnieniu wpływów o 14 dni saldo spada poniżej zera ${pessimistic.firstNegativeDate} (minimum ${zl(pessimistic.minBalanceMinor)}). Scenariusz bazowy pozostaje dodatni.`,
      evidence: [
        { kind: "forecast", id: "pessimistic", label: "Scenariusz pesymistyczny" },
      ],
      recommendation: "Monitoruj terminowość największych należności w najbliższych tygodniach.",
      dedupeKey: "future:liquidity-risk:pessimistic",
    });
  }

  if (twin.receivables.overdueMinor > 0) {
    const worst = twin.receivables.items[0];
    findings.push({
      agentId: "future",
      type: "overdue-receivables",
      severity: worst && worst.daysOverdue > 30 ? "critical" : "warning",
      title: "Przeterminowane należności",
      description: `${twin.receivables.overdueCount} faktur na ${zl(twin.receivables.overdueMinor)} jest po terminie płatności${worst ? `; najstarsza ${worst.number} (${worst.buyerName}) ${worst.daysOverdue} dni po terminie` : ""}.`,
      evidence: twin.receivables.items
        .filter((i) => i.daysOverdue > 0)
        .slice(0, 10)
        .map((i) => ({
          kind: "invoice" as const,
          id: i.invoiceId,
          label: `${i.number}: ${zl(i.openMinor)}, ${i.daysOverdue} dni po terminie`,
        })),
      recommendation: "Wyślij przypomnienia o płatności, zaczynając od najstarszej faktury.",
      dedupeKey: "future:overdue-receivables",
    });
  }

  return findings;
}

/** SALDO GUARDIAN: unmatched money, problematic invoices, stale integrations. */
export function guardianFindings(
  twin: DigitalTwin,
  extras: AgentExtras,
): FindingDraft[] {
  const findings: FindingDraft[] = [];
  const UNMATCHED_THRESHOLD_MINOR = 1000_00;

  const unmatched = extras.transactions.filter(
    (tx) =>
      tx.matchStatus === "unmatched" &&
      Math.abs(tx.amountMinor) >= UNMATCHED_THRESHOLD_MINOR &&
      diffDays(tx.bookingDate, twin.asOf) <= 90,
  );
  if (unmatched.length > 0) {
    findings.push({
      agentId: "guardian",
      type: "unmatched-transactions",
      severity: "warning",
      title: "Duże transakcje bez dopasowania",
      description: `${unmatched.length} transakcji o wartości co najmniej ${zl(UNMATCHED_THRESHOLD_MINOR)} z ostatnich 90 dni nie ma dopasowania do faktury ani dokumentu.`,
      evidence: unmatched.slice(0, 10).map((tx) => ({
        kind: "transaction" as const,
        id: tx.id,
        label: `${tx.bookingDate}: ${zl(tx.amountMinor)} ${tx.counterpartyName ?? ""}`.trim(),
      })),
      recommendation:
        "Przejrzyj propozycje dopasowań w bankowości lub dołącz brakujące dokumenty.",
      dedupeKey: "guardian:unmatched-transactions",
    });
  }

  for (const invoice of extras.problematicInvoices) {
    findings.push({
      agentId: "guardian",
      type: "invoice-problem",
      severity: invoice.status === "needs_reconciliation" ? "critical" : "warning",
      title:
        invoice.status === "needs_reconciliation"
          ? "Faktura wymaga uzgodnienia z KSeF"
          : "Faktura odrzucona przez KSeF",
      description: `Faktura ${invoice.number} ma status ${invoice.status}. ${
        invoice.status === "needs_reconciliation"
          ? "Wynik wysyłki był niejednoznaczny — odśwież status zamiast wysyłać ponownie."
          : "Popraw dane i wystaw nową fakturę."
      }`,
      evidence: [{ kind: "invoice", id: invoice.id, label: invoice.number }],
      recommendation:
        invoice.status === "needs_reconciliation"
          ? "Użyj odświeżenia statusu na ekranie faktur."
          : "Sprawdź powód odrzucenia i wystaw korektę/nowa fakturę.",
      dedupeKey: `guardian:invoice-problem:${invoice.id}`,
    });
  }

  const guardCorrections = extras.accounting?.corrections ?? [];
  const riskyCorrections = guardCorrections.filter((c) =>
    c.kind === "sales-unsettled" || c.kind === "purchase-unlinked");
  if (riskyCorrections.length > 0) {
    findings.push({
      agentId: "guardian",
      type: "corrections-risk",
      severity: "warning",
      title: "Korekty z ryzykiem rozliczenia VAT",
      description: `${riskyCorrections.length} korekt wymaga uwagi GUARDIAN: ${riskyCorrections.map((c) => `${c.label} (${c.detail})`).join(", ")}. Przedwczesne ujęcie obniżenia VAT albo korekta bez oryginału grozi błędną deklaracją.`,
      evidence: riskyCorrections.slice(0, 10).map((c) => ({
        kind: "invoice" as const,
        id: c.id,
        label: c.label,
      })),
      recommendation:
        "Nie ujmuj tych korekt w VAT do czasu potwierdzenia odbioru / powiązania z fakturą pierwotną.",
      dedupeKey: "guardian:corrections-risk",
    });
  }

  if (extras.pendingDocumentsOld.length > 0) {
    findings.push({
      agentId: "guardian",
      type: "documents-pending-old",
      severity: "info",
      title: "Dokumenty oczekujące ponad 7 dni",
      description: `${extras.pendingDocumentsOld.length} dokumentów przyjętych ponad tydzień temu nadal oczekuje na przetworzenie.`,
      evidence: extras.pendingDocumentsOld.slice(0, 10).map((d) => ({
        kind: "document" as const,
        id: d.id,
        label: `Przyjęty ${d.receivedAt.slice(0, 10)}`,
      })),
      recommendation: "Przejrzyj dokumenty i uzupełnij ich klasyfikację.",
      dedupeKey: "guardian:documents-pending-old",
    });
  }

  if (extras.rejectedDocuments.length > 0) {
    findings.push({
      agentId: "guardian",
      type: "documents-rejected",
      severity: "warning",
      title: "Dokumenty odrzucone w pipeline",
      description: `${extras.rejectedDocuments.length} dokumentów ma status odrzucony i wymaga wyjaśnienia.`,
      evidence: extras.rejectedDocuments.slice(0, 10).map((d) => ({
        kind: "document" as const,
        id: d.id,
        label: "Dokument odrzucony",
      })),
      recommendation: "Sprawdź powody odrzucenia i wgraj poprawne wersje dokumentów.",
      dedupeKey: "guardian:documents-rejected",
    });
  }

  const staleDays = (iso: string | null): number | null =>
    iso === null ? null : diffDays(iso.slice(0, 10), twin.asOf);

  if (!twin.integrations.ksefConnected) {
    findings.push({
      agentId: "guardian",
      type: "ksef-not-connected",
      severity: "info",
      title: "KSeF niepołączony",
      description:
        "Organizacja nie ma aktywnego połączenia KSeF — faktury zakupowe nie są pobierane automatycznie, a wysyłka sprzedażowych jest niedostępna.",
      evidence: [{ kind: "integration", id: "ksef", label: "KSeF" }],
      recommendation: "Podłącz token KSeF na ekranie integracji.",
      dedupeKey: "guardian:ksef-not-connected",
    });
  } else {
    const age = staleDays(twin.integrations.ksefLastSyncAt);
    if (age === null || age > 7) {
      findings.push({
        agentId: "guardian",
        type: "ksef-sync-stale",
        severity: "warning",
        title: "Brak świeżej synchronizacji KSeF",
        description:
          age === null
            ? "Połączenie KSeF istnieje, ale nigdy nie wykonano synchronizacji faktur zakupowych."
            : `Ostatnia synchronizacja KSeF ${age} dni temu.`,
        evidence: [{ kind: "integration", id: "ksef", label: "KSeF" }],
        recommendation: "Uruchom synchronizację faktur zakupowych.",
        dedupeKey: "guardian:ksef-sync-stale",
      });
    }
  }

  if (twin.integrations.bankingActiveConnections === 0) {
    findings.push({
      agentId: "guardian",
      type: "banking-not-connected",
      severity: "info",
      title: "Brak aktywnego połączenia bankowego",
      description:
        "Prognozy i twin opierają się wyłącznie na importowanych wyciągach. Połączenie Open Banking dałoby bieżące salda i transakcje.",
      evidence: [{ kind: "integration", id: "banking", label: "Bankowość" }],
      recommendation: "Połącz bank przez Open Banking albo regularnie importuj wyciągi.",
      dedupeKey: "guardian:banking-not-connected",
    });
  } else {
    const age = staleDays(twin.integrations.bankingLastSyncAt);
    if (age !== null && age > 7) {
      findings.push({
        agentId: "guardian",
        type: "banking-sync-stale",
        severity: "warning",
        title: "Brak świeżej synchronizacji bankowej",
        description: `Ostatnia synchronizacja bankowa ${age} dni temu — salda i prognozy mogą być nieaktualne.`,
        evidence: [{ kind: "integration", id: "banking", label: "Bankowość" }],
        recommendation: "Odśwież połączenie bankowe (zgoda mogła wygasnąć).",
        dedupeKey: "guardian:banking-sync-stale",
      });
    }
  }

  return findings;
}


/**
 * SALDO TAX: deterministic findings over the Tax Engine calendar.
 * Amounts are estimates from versioned rules; the agent never files,
 * pays or decides legal questions — it warns with evidence.
 */
export function taxFindings(
  twin: DigitalTwin,
  extras: AgentExtras,
): FindingDraft[] {
  const findings: FindingDraft[] = [];
  const tax = extras.tax;
  if (!tax) return findings;

  if (!tax.settingsConfigured) {
    findings.push({
      agentId: "tax",
      type: "tax-settings-missing",
      severity: "warning",
      title: "Ustawienia podatkowe niepotwierdzone",
      description:
        "Kalendarz obowiązków i obliczenia Tax Engine używają wartości domyślnych (forma opodatkowania, okres VAT, wariant ZUS). Potwierdź ustawienia, aby terminy i kwoty były wiarygodne.",
      evidence: [],
      recommendation: "Uzupełnij ustawienia na ekranie Podatki.",
      dedupeKey: "tax:settings-missing",
    });
  }

  for (const obligation of tax.obligations) {
    if (obligation.status === "done") continue;
    const days = diffDays(twin.asOf, obligation.dueDate);
    const amount =
      obligation.estimatedAmountMinor !== null
        ? ` Szacowana kwota: ${zl(obligation.estimatedAmountMinor)}${obligation.amountComplete ? "" : " (dane niekompletne)"}.`
        : " Kwota nie jest jeszcze znana.";
    const evidence = [
      {
        kind: "tax-obligation" as const,
        id: obligation.id ?? `${obligation.kind}:${obligation.period}`,
        label: `${obligation.title} — termin ${obligation.dueDate}`,
      },
    ];
    if (days < 0) {
      findings.push({
        agentId: "tax",
        type: "obligation-overdue",
        severity: "critical",
        title: `Przeterminowany obowiązek: ${obligation.title}`,
        description: `Termin ${obligation.dueDate} minął ${-days} dni temu.${amount} Jeśli obowiązek został wykonany poza SALDO, oznacz go jako wykonany.`,
        evidence,
        recommendation:
          "Wykonaj obowiązek niezwłocznie albo oznacz go jako wykonany, jeśli już został zrealizowany.",
        dedupeKey: `tax:overdue:${obligation.kind}:${obligation.period}`,
      });
    } else if (days <= 14) {
      const cashShort =
        obligation.estimatedAmountMinor !== null &&
        twin.cash.totalMinor !== null &&
        twin.cash.totalMinor < obligation.estimatedAmountMinor;
      findings.push({
        agentId: "tax",
        type: "obligation-due-soon",
        severity: cashShort ? "warning" : "info",
        title: `Zbliża się termin: ${obligation.title}`,
        description: `Termin ${obligation.dueDate} (za ${days} dni).${amount}${cashShort ? " Bieżąca gotówka jest niższa od szacowanej kwoty." : ""}`,
        evidence,
        recommendation: cashShort
          ? "Zabezpiecz środki przed terminem — bieżące saldo może nie wystarczyć."
          : "Uwzględnij obowiązek w planie przepływów i przygotuj dane do rozliczenia.",
        dedupeKey: `tax:due-soon:${obligation.kind}:${obligation.period}`,
      });
    }
  }

  const dataWarnings = tax.warnings.filter(
    (w) => !w.startsWith("Ustawienia podatkowe nie zostały potwierdzone"),
  );
  if (dataWarnings.length > 0) {
    findings.push({
      agentId: "tax",
      type: "tax-data-incomplete",
      severity: "warning",
      title: "Braki danych do obliczeń podatkowych",
      description: dataWarnings.slice(0, 3).join(" "),
      evidence: [],
      recommendation:
        "Uzupełnij dokumenty i dane źródłowe, aby obliczenia Tax Engine były kompletne.",
      dedupeKey: "tax:data-incomplete",
    });
  }

  if (tax.jpk) {
    const jpk = tax.jpk;
    const days = diffDays(twin.asOf, jpk.dueDate);
    const filed = jpk.status === "submitted" || jpk.status === "accepted";
    if (jpk.status === "rejected") {
      findings.push({
        agentId: "tax",
        type: "jpk-rejected",
        severity: "critical",
        title: `JPK_V7 za ${jpk.period} odrzucony`,
        description: `Plik JPK_V7 za okres ${jpk.period} ma status odrzucony. Popraw dane i złóż korektę; termin był ${jpk.dueDate}.`,
        evidence: [],
        recommendation: "Otwórz ekran JPK_V7, wygeneruj korektę i złóż ją ponownie poza SALDO.",
        dedupeKey: `tax:jpk-rejected:${jpk.period}`,
      });
    } else if (!filed && days <= 14) {
      findings.push({
        agentId: "tax",
        type: jpk.blockers > 0 ? "jpk-not-ready" : "jpk-ready",
        severity: days < 0 ? "critical" : jpk.blockers > 0 ? "warning" : "info",
        title:
          jpk.blockers > 0
            ? `JPK_V7 za ${jpk.period} niegotowy: ${jpk.blockers} błędów blokujących`
            : `JPK_V7 za ${jpk.period} gotowy do wygenerowania`,
        description: `Termin złożenia JPK_V7 za ${jpk.period}: ${jpk.dueDate} (${days < 0 ? `minął ${-days} dni temu` : `za ${days} dni`}).${jpk.blockers > 0 ? ` Blokady: ${jpk.blockers}, ostrzeżenia: ${jpk.warnings}.` : " Dane kompletne wg walidacji SALDO."}${jpk.payableMinor !== null ? ` Podatek do wpłaty wg deklaracji: ${zl(jpk.payableMinor)}.` : ""} SALDO generuje plik XML; złożenie z podpisem odbywa się poza SALDO, a UPO wgrywasz w ekranie JPK_V7.`,
        evidence: [],
        recommendation:
          jpk.blockers > 0
            ? "Usuń blokady na ekranie JPK_V7 (ustawienia, faktury draft, niepotwierdzone ekstrakcje)."
            : "Wygeneruj plik na ekranie JPK_V7, podpisz i złóż go poza SALDO, potem wgraj UPO.",
        dedupeKey: `tax:jpk:${jpk.period}:${jpk.blockers > 0 ? "blocked" : "ready"}`,
      });
    }
  }

  if (tax.zusPreferenceEndDate) {
    const days = diffDays(twin.asOf, tax.zusPreferenceEndDate);
    if (days >= -31 && days <= 60) {
      findings.push({
        agentId: "tax",
        type: "zus-preference-ending",
        severity: days < 0 ? "warning" : "info",
        title:
          tax.zusVariant === "startup-relief"
            ? "Koniec ulgi na start ZUS"
            : "Koniec składek preferencyjnych ZUS",
        description:
          days < 0
            ? `Preferencja ZUS skończyła się ${tax.zusPreferenceEndDate}. Sprawdź, czy zgłoszenie do ubezpieczeń i wysokość składek są zaktualizowane.`
            : `Preferencja ZUS kończy się ${tax.zusPreferenceEndDate} (za ${days} dni). Po jej końcu składki społeczne wzrosną — uwzględnij to w prognozie.`,
        evidence: [],
        recommendation:
          "Zweryfikuj w ZUS zgłoszenie i termin zmiany kodu tytułu ubezpieczenia.",
        dedupeKey: `tax:zus-preference-end:${tax.zusPreferenceEndDate}`,
      });
    }
  }

  return findings;
}

export function annualTaxFindings(
  twin: DigitalTwin,
  extras: AgentExtras,
): FindingDraft[] {
  const annual = extras.annualTax;
  if (!annual || annual.status === "filed") return [];
  const findings: FindingDraft[] = [];
  const days = diffDays(twin.asOf, annual.deadline);
  if (days <= 90) {
    findings.push({
      agentId: "tax",
      type: "annual-return-readiness",
      severity: days < 0 ? "critical" : days <= 30 ? "warning" : "info",
      title: `Deklaracja roczna ${annual.form.toUpperCase()} za ${annual.year}: ${annual.status}`,
      description: `Termin złożenia: ${annual.deadline}. Status w SALDO: ${annual.status}${annual.payableMinor !== null ? `, dopłata ${zl(annual.payableMinor)}` : ""}. Podpis i wysyłka e-Deklaracji odbywają się poza SALDO.`,
      evidence: [],
      recommendation:
        "Otwórz ekran Deklaracje roczne: uzupełnij korekty NKUP/ulgi i zaliczki, zatwierdź z MFA, wyeksportuj XML i wgraj UPO po złożeniu.",
      dedupeKey: `tax:annual:${annual.form}:${annual.year}:${annual.status}`,
    });
  }
  for (const loss of annual.expiringLosses) {
    findings.push({
      agentId: "tax",
      type: "loss-expiring",
      severity: "warning",
      title: `Strata z ${loss.lossYear} r. wygasa po rozliczeniu za ${annual.year} r.`,
      description: `Pozostała do odliczenia strata: ${zl(loss.remainingMinor)}. Odliczenie jest możliwe w 5 kolejnych latach, co do zasady do 50% straty rocznie albo jednorazowo do 5 mln zł.`,
      evidence: [],
      recommendation:
        "Sprawdź w rejestrze strat, czy tegoroczny dochód pozwala odliczyć stratę przed wygaśnięciem.",
      dedupeKey: `tax:loss-expiring:${loss.lossYear}`,
    });
  }
  return findings;
}

/**
 * SALDO ACCOUNTANT: posting queue hygiene, unposted documents, period
 * closing, overdue settlements and VAT register consistency. The agent
 * proposes and warns — booking still requires human approval.
 */
export function accountantFindings(
  twin: DigitalTwin,
  extras: AgentExtras,
): FindingDraft[] {
  const findings: FindingDraft[] = [];
  const accounting = extras.accounting;
  if (!accounting) return findings;

  const staleProposals = accounting.pendingProposals.filter(
    (proposal) => diffDays(proposal.createdAt.slice(0, 10), twin.asOf) > 7,
  );
  if (staleProposals.length > 0) {
    findings.push({
      agentId: "accountant",
      type: "posting-proposals-stale",
      severity: "warning",
      title: "Propozycje dekretacji oczekują ponad 7 dni",
      description: `${staleProposals.length} propozycji dekretacji czeka na zatwierdzenie dłużej niż tydzień — księgi nie odzwierciedlają bieżących zdarzeń.`,
      evidence: staleProposals.slice(0, 10).map((proposal) => ({
        kind: "posting-proposal" as const,
        id: proposal.id,
        label: proposal.description,
      })),
      recommendation:
        "Przejrzyj kolejkę dekretacji na ekranie Księgowość: zatwierdź poprawne propozycje, odrzuć błędne z powodem.",
      dedupeKey: "accountant:posting-proposals-stale",
    });
  }

  if (accounting.unpostedDocuments.length > 0) {
    findings.push({
      agentId: "accountant",
      type: "documents-without-posting",
      severity: "info",
      title: "Dokumenty bez dekretacji",
      description: `${accounting.unpostedDocuments.length} potwierdzonych dokumentów zakupowych nie ma jeszcze propozycji dekretacji ani wpisu w księgach.`,
      evidence: accounting.unpostedDocuments.slice(0, 10).map((doc) => ({
        kind: "document" as const,
        id: doc.id,
        label: doc.evidenceId,
      })),
      recommendation:
        "Wygeneruj propozycje dekretacji na ekranie Księgowość i zatwierdź je.",
      dedupeKey: "accountant:documents-without-posting",
    });
  }

  for (const period of accounting.periodsToClose) {
    findings.push({
      agentId: "accountant",
      type: "period-ready-to-close",
      severity: period.proposedCount > 0 ? "warning" : "info",
      title: `Okres ${period.period} gotowy do zamknięcia`,
      description:
        period.proposedCount > 0
          ? `Okres ${period.period} jest nadal otwarty i ma ${period.proposedCount} niezatwierdzonych propozycji dekretacji.`
          : `Okres ${period.period} jest nadal otwarty, bez oczekujących propozycji.`,
      evidence: [
        {
          kind: "accounting-period" as const,
          id: period.period,
          label: `Okres ${period.period}`,
        },
      ],
      recommendation:
        period.proposedCount > 0
          ? "Rozstrzygnij propozycje z tego okresu, a potem zamknij okres."
          : "Zamknij okres, aby zabezpieczyć księgi przed wstecznymi zmianami.",
      dedupeKey: `accountant:period-to-close:${period.period}`,
    });
  }

  const corrections = accounting.corrections ?? [];
  const pendingCorrections = corrections.filter((c) =>
    c.kind === "sales-pending" || c.kind === "purchase-pending");
  if (pendingCorrections.length > 0) {
    findings.push({
      agentId: "accountant",
      type: "corrections-pending",
      severity: "warning",
      title: "Korekty oczekujące na rozstrzygnięcie",
      description: `${pendingCorrections.length} faktur korygujących czeka: ${pendingCorrections.map((c) => `${c.label} (${c.detail})`).join(", ")}. Do czasu rozstrzygnięcia nie wchodzą do ewidencji VAT ani dekretacji.`,
      evidence: pendingCorrections.slice(0, 10).map((c) => ({
        kind: "invoice" as const,
        id: c.id,
        label: c.label,
      })),
      recommendation:
        "Wyślij/wystaw korekty sprzedażowe albo potwierdź korekty zakupowe z datą otrzymania na ekranie faktur.",
      dedupeKey: "accountant:corrections-pending",
    });
  }
  const unlinkedCorrections = corrections.filter((c) =>
    c.kind === "purchase-unlinked" || c.detail.includes("niepowiązana"));
  if (unlinkedCorrections.length > 0) {
    findings.push({
      agentId: "accountant",
      type: "corrections-unlinked",
      severity: "warning",
      title: "Korekty zakupowe bez powiązania z oryginałem",
      description: `${unlinkedCorrections.length} korekt zakupowych nie ma w SALDO faktury pierwotnej: ${unlinkedCorrections.map((c) => c.label).join(", ")}. Rozrachunki z dostawcą mogą być zawyżone, a korekta może dotyczyć faktury spoza systemu.`,
      evidence: unlinkedCorrections.slice(0, 10).map((c) => ({
        kind: "document" as const,
        id: c.id,
        label: c.label,
      })),
      recommendation:
        "Zsynchronizuj/wgraj fakturę pierwotną albo zweryfikuj numer i NIP na korekcie przed potwierdzeniem.",
      dedupeKey: "accountant:corrections-unlinked",
    });
  }
  const unsettledCorrections = corrections.filter((c) => c.kind === "sales-unsettled");
  if (unsettledCorrections.length > 0) {
    findings.push({
      agentId: "accountant",
      type: "corrections-unsettled",
      severity: "warning",
      title: "Korekty in minus bez potwierdzenia odbioru",
      description: `${unsettledCorrections.length} korekt wystawionych poza KSeF (${unsettledCorrections.map((c) => c.label).join(", ")}) nie ma potwierdzenia odbioru przez nabywcę — obniżenie VAT nie może jeszcze wejść do ewidencji (art. 29a ust. 13a).`,
      evidence: unsettledCorrections.slice(0, 10).map((c) => ({
        kind: "invoice" as const,
        id: c.id,
        label: c.label,
      })),
      recommendation:
        "Uzyskaj potwierdzenie odbioru od nabywcy i zapisz jego datę na ekranie faktur.",
      dedupeKey: "accountant:corrections-unsettled",
    });
  }

  if (twin.receivables.overdueMinor > 0) {
    findings.push({
      agentId: "accountant",
      type: "settlements-overdue",
      severity: "warning",
      title: "Przeterminowane rozrachunki z odbiorcami",
      description: `Saldo rozrachunków przeterminowanych: ${zl(twin.receivables.overdueMinor)} (${twin.receivables.overdueCount} faktur). Rozrachunki w księgach powinny odzwierciedlać rzeczywiste zaległości.`,
      evidence: twin.receivables.items
        .filter((i) => i.daysOverdue > 0)
        .slice(0, 10)
        .map((i) => ({
          kind: "invoice" as const,
          id: i.invoiceId,
          label: `${i.number}: ${zl(i.openMinor)}`,
        })),
      recommendation:
        "Wyślij przypomnienia i zweryfikuj, czy wpływy zostały dopasowane i zaksięgowane.",
      dedupeKey: "accountant:settlements-overdue",
    });
  }

  if (
    accounting.vatRegisterDifferenceMinor !== null &&
    accounting.vatRegisterDifferenceMinor !== 0
  ) {
    findings.push({
      agentId: "accountant",
      type: "vat-register-mismatch",
      severity: "warning",
      title: "Rejestr VAT niezgodny z obliczeniem Tax Engine",
      description: `Dla okresu ${accounting.vatPeriod} różnica między rejestrem VAT a obliczeniem Tax Engine wynosi ${zl(Math.abs(accounting.vatRegisterDifferenceMinor))}. Przyczyną mogą być dokumenty bez ekstrakcji, faktury robocze albo korekty.`,
      evidence: [],
      recommendation:
        "Porównaj rejestr VAT z obliczeniem na ekranie Podatki i wyjaśnij różnicę przed rozliczeniem.",
      dedupeKey: `accountant:vat-mismatch:${accounting.vatPeriod}`,
    });
  }

  const fixedAssets = accounting.fixedAssets;
  if (fixedAssets && fixedAssets.missingDepreciation.length > 0) {
    findings.push({
      agentId: "accountant",
      type: "depreciation-missing",
      severity: "warning",
      title: "Brak odpisów amortyzacyjnych za zamknięte miesiące",
      description: `${fixedAssets.missingDepreciation.length} środków trwałych nie ma odpisu za okres ${fixedAssets.missingDepreciation[0].period} ani wcześniejsze zamknięte miesiące — koszty podatkowe i bilansowe są zaniżone.`,
      evidence: fixedAssets.missingDepreciation.slice(0, 10).map((a) => ({
        kind: "fixed-asset" as const,
        id: a.id,
        label: a.label,
      })),
      recommendation:
        "Uruchom miesięczne odpisy na ekranie Środki trwałe albo zadanie depreciation-monthly OPERATORA i zatwierdź propozycje dekretacji.",
      dedupeKey: "accountant:depreciation-missing",
    });
  }
  if (fixedAssets && fixedAssets.fullyDepreciatedInUse.length > 0) {
    findings.push({
      agentId: "accountant",
      type: "fully-depreciated-in-use",
      severity: "info",
      title: "Środki w pełni zamortyzowane nadal w użyciu",
      description: `${fixedAssets.fullyDepreciatedInUse.length} środków trwałych ma zerową wartość netto i nadal jest w ewidencji jako aktywne — zweryfikuj okres użyteczności bilansowej i plan wymiany.`,
      evidence: fixedAssets.fullyDepreciatedInUse.slice(0, 10).map((a) => ({
        kind: "fixed-asset" as const,
        id: a.id,
        label: a.label,
      })),
      recommendation:
        "Potwierdź dalsze używanie na inwentaryzacji albo zlikwiduj/sprzedaj środki wycofane z użycia.",
      dedupeKey: "accountant:fully-depreciated-in-use",
    });
  }
  if (
    fixedAssets &&
    fixedAssets.activeCount > 0 &&
    (fixedAssets.lastInventoryDate === null ||
      diffDays(fixedAssets.lastInventoryDate, twin.asOf) > 365)
  ) {
    findings.push({
      agentId: "accountant",
      type: "inventory-due",
      severity: "warning",
      title: "Inwentaryzacja środków trwałych do wykonania",
      description:
        fixedAssets.lastInventoryDate === null
          ? "W SALDO nie ma zakończonej inwentaryzacji środków trwałych — spis z natury jest wymagany co najmniej raz na 4 lata dla środków na terenie strzeżonym i corocznie w pozostałych przypadkach (ustawa o rachunkowości art. 26)."
          : `Ostatnia zakończona inwentaryzacja: ${fixedAssets.lastInventoryDate} — minął ponad rok.`,
      evidence: [],
      recommendation:
        "Rozpocznij inwentaryzację na ekranie Środki trwałe i zamknij ją protokołem różnic.",
      dedupeKey: "accountant:inventory-due",
    });
  }


  const statement = extras.statements;
  if (statement && statement.status !== "filed") {
    const daysToPrepare = diffDays(twin.asOf, statement.prepareDue);
    if (statement.blockers > 0 || daysToPrepare <= 60) {
      findings.push({
        agentId: "accountant",
        type: "financial-statement-readiness",
        severity:
          daysToPrepare < 0 && !statement.status
            ? "critical"
            : statement.blockers > 0
              ? "warning"
              : "info",
        title: `Sprawozdanie finansowe za ${statement.year}: ${statement.status ?? "brak szkicu"}`,
        description: `Termin sporządzenia: ${statement.prepareDue} (art. 52 ustawy o rachunkowości), zatwierdzenia: ${statement.approveDue} (art. 53). Kontrole SALDO: ${statement.blockers} blokujących, ${statement.warnings} ostrzeżeń; bilans ${statement.balanced ? "się równoważy" : "się nie równoważy"}. Podpis i złożenie do KRS odbywają się poza SALDO.`,
        evidence: [
          {
            kind: "financial-statement" as const,
            id: String(statement.year),
            label: `Sprawozdanie ${statement.year}`,
          },
        ],
        recommendation:
          "Otwórz ekran Sprawozdania finansowe: usuń kontrole blokujące, uzupełnij informację dodatkową, zatwierdź z MFA i wgraj potwierdzenie KRS po złożeniu.",
        dedupeKey: `accountant:statement:${statement.year}:${statement.status ?? "none"}:${statement.blockers}`,
      });
    }
  }
  return findings;
}

/**
 * SALDO NGO: grant budget discipline, own-contribution pace, reporting
 * deadlines, ineligible costs and the Grant Firewall. Warns only — the
 * agent never reallocates costs or spends restricted funds.
 */
export function ngoFindings(
  twin: DigitalTwin,
  extras: AgentExtras,
): FindingDraft[] {
  const findings: FindingDraft[] = [];
  const ngo = extras.ngo;
  if (!ngo) return findings;

  for (const project of ngo.projects) {
    if (project.status === "closed") continue;
    for (const line of project.lines) {
      if (line.usagePercent > 90) {
        findings.push({
          agentId: "ngo",
          type: "budget-line-nearly-exhausted",
          severity: line.usagePercent >= 100 ? "critical" : "warning",
          title: `Linia budżetowa prawie wyczerpana: ${line.name}`,
          description: `Projekt „${project.name}”, linia „${line.name}” (${line.category}) wykorzystana w ${line.usagePercent}% (${zl(line.usedMinor)} z ${zl(line.limitMinor)}). Kolejne koszty tej kategorii przekroczą limit i zostaną zablokowane.`,
          evidence: [
            { kind: "grant-project", id: project.id, label: project.name },
          ],
          recommendation:
            "Rozważ aneks budżetowy z grantodawcą albo przesunięcie kosztów między liniami zgodnie z umową.",
          dedupeKey: `ngo:budget-line:${project.id}:${line.name}`,
        });
      }
    }

    const daysToEnd = diffDays(twin.asOf, project.periodEnd);
    const unusedGrant = project.grantAmountMinor - project.grantAllocatedMinor;
    if (
      (project.status === "active" || project.status === "settling") &&
      daysToEnd >= 0 &&
      daysToEnd <= 30 &&
      unusedGrant > 0
    ) {
      findings.push({
        agentId: "ngo",
        type: "project-ending-unused-grant",
        severity: daysToEnd <= 7 ? "critical" : "warning",
        title: `Projekt kończy się za ${daysToEnd} dni z niewykorzystaną dotacją`,
        description: `Projekt „${project.name}” kończy się ${project.periodEnd}; niewykorzystana część dotacji to ${zl(unusedGrant)} z ${zl(project.grantAmountMinor)}. Koszty po okresie realizacji będą niekwalifikowalne.`,
        evidence: [
          { kind: "grant-project", id: project.id, label: project.name },
        ],
        recommendation:
          "Zaplanuj kwalifikowalne wydatki przed końcem okresu albo uzgodnij z grantodawcą zwrot/aneks.",
        dedupeKey: `ngo:project-ending:${project.id}`,
      });
    }

    // Own-contribution pace: compare provided share with elapsed period.
    if (project.requiredOwnMinor > 0 && project.status === "active") {
      const totalDays = Math.max(
        1,
        diffDays(project.periodStart, project.periodEnd),
      );
      const elapsed = Math.min(
        totalDays,
        Math.max(0, diffDays(project.periodStart, twin.asOf)),
      );
      const expectedByNow = Math.floor(
        (project.requiredOwnMinor * elapsed) / totalDays,
      );
      if (project.ownAllocatedMinor < expectedByNow * 0.8) {
        findings.push({
          agentId: "ngo",
          type: "own-contribution-behind",
          severity: "warning",
          title: "Wkład własny poniżej wymaganego tempa",
          description: `Projekt „${project.name}”: wniesiono ${zl(project.ownAllocatedMinor)} z wymaganego wkładu ${zl(project.requiredOwnMinor)}; przy ${Math.round((elapsed / totalDays) * 100)}% okresu realizacji proporcjonalnie oczekiwano ok. ${zl(expectedByNow)}.`,
          evidence: [
            { kind: "grant-project", id: project.id, label: project.name },
          ],
          recommendation:
            "Zwiększ tempo wnoszenia wkładu (środki własne, darowizny celowe, wyceniony wolontariat), aby nie zagrozić rozliczeniu.",
          dedupeKey: `ngo:own-contribution:${project.id}`,
        });
      }
    }

    if (project.projectBalanceMinor < 0) {
      findings.push({
        agentId: "ngo",
        type: "project-prefinancing",
        severity: "warning",
        title: "Projekt prefinansowany ze środków własnych",
        description: `Projekt „${project.name}”: koszty finansowane z dotacji przekraczają otrzymane transze o ${zl(-project.projectBalanceMinor)}. Organizacja finansuje projekt z gotówki swobodnej do czasu kolejnej transzy.`,
        evidence: [
          { kind: "grant-project", id: project.id, label: project.name },
        ],
        recommendation:
          "Sprawdź harmonogram transz i złóż wniosek o płatność, jeśli umowa na to pozwala.",
        dedupeKey: `ngo:prefinancing:${project.id}`,
      });
    }
  }

  for (const deadline of ngo.deadlines) {
    if (deadline.status === "done") continue;
    const days = diffDays(twin.asOf, deadline.dueDate);
    if (days < 0 || days <= 14) {
      findings.push({
        agentId: "ngo",
        type: "grant-report-deadline",
        severity: days < 0 ? "critical" : "warning",
        title:
          days < 0
            ? `Przeterminowane sprawozdanie: ${deadline.title}`
            : `Termin sprawozdania grantowego: ${deadline.title}`,
        description: `Projekt „${deadline.projectName}”: ${deadline.title} — termin ${deadline.dueDate}${days < 0 ? ` minął ${-days} dni temu` : ` za ${days} dni`}. Raport rozliczeniowy wygenerujesz na ekranie SALDO FOUNDATION.`,
        evidence: [
          { kind: "grant-deadline", id: deadline.id, label: deadline.title },
        ],
        recommendation:
          "Przygotuj rozliczenie projektu i oznacz termin jako wykonany po wysłaniu do grantodawcy.",
        dedupeKey: `ngo:deadline:${deadline.id}`,
      });
    }
  }

  for (const rejected of ngo.rejectedAllocations) {
    findings.push({
      agentId: "ngo",
      type: "ineligible-cost",
      severity: "warning",
      title: "Koszt niekwalifikowalny w projekcie grantowym",
      description: `Projekt „${rejected.projectName}”: alokacja „${rejected.description}” została odrzucona. Powody: ${rejected.reasons.join(" ")}`,
      evidence: [
        { kind: "grant-project", id: rejected.id, label: rejected.projectName },
      ],
      recommendation:
        "Popraw źródło/kategorię kosztu albo sfinansuj go poza projektem; nie wymuszaj alokacji niezgodnej z umową.",
      dedupeKey: `ngo:ineligible:${rejected.id}`,
    });
  }

  for (const donation of ngo.unusedRestrictedDonations) {
    if (donation.unusedMinor <= 0) continue;
    const ageDays = diffDays(donation.donationDate, twin.asOf);
    if (ageDays < 30) continue;
    findings.push({
      agentId: "ngo",
      type: "restricted-donation-unused",
      severity: "info",
      title: "Darowizna celowa niewykorzystana",
      description: `Darowizna celowa${donation.purpose ? ` „${donation.purpose}”` : ""} z ${donation.donationDate} ma niewykorzystane ${zl(donation.unusedMinor)}. Środki są zastrzeżone (Grant Firewall) i nie finansują bieżących wydatków.`,
      evidence: [
        { kind: "donation", id: donation.id, label: donation.purpose ?? "Darowizna celowa" },
      ],
      recommendation:
        "Alokuj darowiznę do projektu jako wkład własny albo zaplanuj jej wykorzystanie zgodnie z przeznaczeniem.",
      dedupeKey: `ngo:donation-unused:${donation.id}`,
    });
  }

  return findings;
}

/** SALDO HR/PAYROLL: contract ends, DRA/PIT deadlines, missing data. */
export function payrollFindings(
  twin: DigitalTwin,
  extras: AgentExtras,
): FindingDraft[] {
  const ctx = extras.payroll;
  if (!ctx || ctx.employeeCount === 0) return [];
  const findings: FindingDraft[] = [];
  for (const contract of ctx.contractsEndingSoon) {
    findings.push({
      agentId: "payroll",
      type: "contract-ending",
      severity: "warning",
      title: "Umowa kończy się wkrótce",
      description: `Umowa (${contract.kind}) pracownika ${contract.employeeName} kończy się ${contract.endDate}. Sprawdź przedłużenie, świadectwo pracy i rozliczenie urlopu.`,
      evidence: [{ kind: "payroll", id: contract.employeeName, label: contract.endDate }],
      recommendation: "Zdecyduj o przedłużeniu umowy albo przygotuj zakończenie współpracy i dokumenty.",
      dedupeKey: `payroll:contract-ending:${contract.employeeName}:${contract.endDate}`,
    });
  }
  if (ctx.missingIbanCount > 0) {
    findings.push({
      agentId: "payroll",
      type: "missing-iban",
      severity: "warning",
      title: "Brak rachunku do wypłaty",
      description: `${ctx.missingIbanCount} aktywnych pracowników nie ma numeru rachunku IBAN — wypłata przelewem będzie niemożliwa.`,
      evidence: [{ kind: "payroll", id: "missing-iban", label: String(ctx.missingIbanCount) }],
      recommendation: "Uzupełnij rachunki pracowników w module Kadry i płace (przechowywane szyfrowane, pokazywane w masce).",
      dedupeKey: "payroll:missing-iban",
    });
  }
  for (const run of ctx.unpaidApproved) {
    const overdue = run.paymentDate < twin.asOf;
    findings.push({
      agentId: "payroll",
      type: "payroll-unpaid",
      severity: overdue ? "critical" : "warning",
      title: overdue ? "Wypłata wynagrodzeń po terminie" : "Zatwierdzona lista płac do wypłaty",
      description: `Lista płac ${run.period}: netto ${zl(run.netTotalMinor)}, ZUS ${zl(run.zusTotalMinor)}, zaliczka PIT ${zl(run.pitTotalMinor)}; termin wypłaty ${run.paymentDate}. SALDO nie wykonuje przelewów — wypłać z banku i oznacz listę jako wypłaconą.`,
      evidence: [{ kind: "payroll", id: run.period, label: run.paymentDate }],
      recommendation: "Wykonaj przelewy wynagrodzeń, ZUS i PIT w terminach, potem oznacz listę płac jako wypłaconą.",
      dedupeKey: `payroll:unpaid:${run.period}`,
    });
  }
  for (const deadline of ctx.deadlines) {
    const days = diffDays(twin.asOf, deadline.dueDate);
    if (days < 0 || days > 14) continue;
    findings.push({
      agentId: "payroll",
      type: "payroll-deadline",
      severity: days <= 3 ? "critical" : "warning",
      title: deadline.kind === "zus" ? "Termin ZUS DRA i składek" : "Termin zaliczki PIT płatnika",
      description: `Termin ${deadline.dueDate} (${days} dni)${deadline.amountMinor !== null ? `, kwota ${zl(deadline.amountMinor)}` : ""}. SALDO przygotowuje dane, ale nie wysyła deklaracji do ZUS ani urzędu skarbowego.`,
      evidence: [{ kind: "payroll", id: deadline.kind, label: deadline.dueDate }],
      recommendation: "Złóż deklarację przez PUE ZUS / e-Deklaracje i opłać składki lub zaliczkę w terminie.",
      dedupeKey: `payroll:deadline:${deadline.kind}:${deadline.dueDate}`,
    });
  }
  const previousMonth = (() => {
    const [y, m] = twin.asOf.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 2, 1));
    return d.toISOString().slice(0, 7);
  })();
  if (ctx.activeContracts > 0 && ctx.latestRunPeriod !== null &&
      ctx.latestRunPeriod < previousMonth) {
    findings.push({
      agentId: "payroll",
      type: "payroll-run-missing",
      severity: "warning",
      title: "Brak listy płac za poprzedni miesiąc",
      description: `Ostatnia lista płac to ${ctx.latestRunPeriod}, a aktywnych umów jest ${ctx.activeContracts}. Wygeneruj listę za ${previousMonth}.`,
      evidence: [{ kind: "payroll", id: previousMonth, label: previousMonth }],
      recommendation: "Wygeneruj i zatwierdź listę płac za poprzedni miesiąc w module Kadry i płace.",
      dedupeKey: `payroll:run-missing:${previousMonth}`,
    });
  }
  return findings;
}

/** GUARDIAN/SCOUT: counterparty payment risk from CRM scoring. */
export function crmFindings(extras: AgentExtras): FindingDraft[] {
  const ctx = extras.crm;
  if (!ctx) return [];
  const findings: FindingDraft[] = [];
  for (const c of ctx.risky) {
    if (c.vatStatus === "removed") {
      findings.push({
        agentId: "guardian",
        type: "counterparty-vat-removed",
        severity: "critical",
        title: `Kontrahent wykreślony z rejestru VAT: ${c.name}`,
        description: `Ostatnia weryfikacja na białej liście VAT pokazuje wykreślenie kontrahenta ${c.name}. Otwarte należności: ${zl(c.openMinor)}.`,
        evidence: [{ kind: "counterparty", id: c.id, label: c.name }],
        recommendation:
          "Wstrzymaj sprzedaż z VAT do wyjaśnienia statusu i zweryfikuj kontrahenta ponownie w CRM.",
        dedupeKey: `guardian:crm-vat-removed:${c.id}`,
      });
    }
    if (c.creditExceeded) {
      findings.push({
        agentId: "guardian",
        type: "counterparty-credit-exceeded",
        severity: "warning",
        title: `Limit kredytowy przekroczony: ${c.name}`,
        description: `Otwarte należności ${zl(c.openMinor)} przekraczają limit kredytowy ${zl(c.creditLimitMinor ?? 0)} kontrahenta ${c.name}.`,
        evidence: [{ kind: "counterparty", id: c.id, label: c.name }],
        recommendation:
          "Rozlicz zaległości, zażądaj przedpłaty albo świadomie podnieś limit w CRM.",
        dedupeKey: `guardian:crm-credit:${c.id}`,
      });
    }
    if (c.overdueMinor > 0 && (c.grade === "D" || c.grade === "C")) {
      findings.push({
        agentId: "scout",
        type: "counterparty-payment-risk",
        severity: c.grade === "D" ? "warning" : "info",
        title: `Ryzyko płatnicze kontrahenta: ${c.name}`,
        description: `Scoring płatniczy ${c.score ?? "—"}/100 (ocena ${c.grade}), należności po terminie ${zl(c.overdueMinor)} z otwartych ${zl(c.openMinor)}.`,
        evidence: [{ kind: "counterparty", id: c.id, label: c.name }],
        recommendation:
          "Skróć termin płatności, rozważ zaliczkę ZAL albo limit kredytowy w trybie blokady.",
        dedupeKey: `scout:crm-risk:${c.id}`,
      });
    }
    if ((c.concentrationPct ?? 0) >= 40) {
      findings.push({
        agentId: "scout",
        type: "counterparty-concentration",
        severity: "warning",
        title: `Koncentracja przychodów: ${c.name}`,
        description: `Kontrahent ${c.name} odpowiada za ${c.concentrationPct}% przychodów z ostatnich 365 dni — utrata tego klienta byłaby krytyczna dla płynności.`,
        evidence: [{ kind: "counterparty", id: c.id, label: c.name }],
        recommendation:
          "Dywersyfikuj bazę klientów i zabezpiecz warunki współpracy umową z terminem wypowiedzenia.",
        dedupeKey: `scout:crm-concentration:${c.id}`,
      });
    }
  }
  if (ctx.overdueTasks > 0) {
    findings.push({
      agentId: "scout",
      type: "crm-tasks-overdue",
      severity: "info",
      title: "Zaległe zadania CRM",
      description: `${ctx.overdueTasks} zadań/przypomnień CRM jest po terminie. Ważony pipeline ofert: ${zl(ctx.pipelineWeightedMinor)}.`,
      evidence: [{ kind: "counterparty", id: "crm-tasks", label: "Zadania CRM" }],
      recommendation: "Przejrzyj zadania w CRM i domknij zaległe kontakty z klientami.",
      dedupeKey: "scout:crm-tasks-overdue",
    });
  }
  return findings;
}

/** CFO/GUARDIAN: collections ageing, bad-debt relief, broken promises. */
export function collectionsFindings(extras: AgentExtras): FindingDraft[] {
  const ctx = extras.collections;
  if (!ctx) return [];
  const findings: FindingDraft[] = [];
  if (ctx.over90Minor > 0) {
    findings.push({
      agentId: "guardian",
      type: "collections-over-90",
      severity: "critical",
      title: "Należności ponad 90 dni po terminie",
      description: `${zl(ctx.over90Minor)} należności jest ponad 90 dni po terminie płatności. Najwięksi dłużnicy: ${ctx.topDebtors.map((d) => `${d.name} ${zl(d.totalDueMinor)} (${d.daysOverdue} dni)`).join(", ") || "brak danych"}.`,
      evidence: ctx.topDebtors.map((d) => ({
        kind: "invoice", id: d.number, label: d.name,
      })),
      recommendation:
        "Wyślij ostateczne wezwanie, rozważ plan ratalny albo eskalację do windykacji zewnętrznej w module Windykacja.",
      dedupeKey: "guardian:collections-over-90",
    });
  }
  if (ctx.badDebtEligibleCount > 0) {
    findings.push({
      agentId: "cfo",
      type: "collections-bad-debt-relief",
      severity: "warning",
      title: "Ulga na złe długi VAT do wykorzystania",
      description: `${ctx.badDebtEligibleCount} faktur spełnia warunek 90 dni z art. 89a ustawy o VAT; VAT do korekty ok. ${zl(ctx.badDebtEligibleVatMinor)}. Korekta w JPK_V7 z KorektaPodstawyOpodt=1, bez GTU i bez WEW.`,
      evidence: [{ kind: "invoice", id: "bad-debt", label: String(ctx.badDebtEligibleCount) }],
      recommendation:
        "Oznacz ulgę jako zastosowaną w module Windykacja i ujmij korektę w JPK_V7 za okres uprawdopodobnienia nieściągalności.",
      dedupeKey: "cfo:collections-bad-debt",
    });
  }
  if (ctx.brokenPromises > 0) {
    findings.push({
      agentId: "cfo",
      type: "collections-broken-promises",
      severity: "warning",
      title: "Niedotrzymane obietnice płatności",
      description: `${ctx.brokenPromises} obietnic płatności nie zostało dotrzymanych. Przeterminowane należności: ${zl(ctx.overdueTotalMinor)} (${ctx.overdueCount} faktur)${ctx.dsoDays !== null ? `, DSO ok. ${ctx.dsoDays} dni` : ""}.`,
      evidence: [{ kind: "invoice", id: "promises", label: String(ctx.brokenPromises) }],
      recommendation:
        "Wznów sekwencję przypomnień, zażądaj przedpłaty przy kolejnych zamówieniach albo przekaż sprawę do eskalacji.",
      dedupeKey: "cfo:collections-broken-promises",
    });
  }
  return findings;
}

/** SCOUT: expiring offers and overdue sales-order backlog. */
export function salesFindings(extras: AgentExtras): FindingDraft[] {
  const ctx = extras.sales;
  if (!ctx) return [];
  const findings: FindingDraft[] = [];
  for (const offer of ctx.expiringOffers) {
    findings.push({
      agentId: "scout",
      type: "sales-offer-expiring",
      severity: "warning",
      title: `Oferta wygasa wkrótce: ${offer.number} (${offer.buyerName})`,
      description: `Oferta ${offer.number} dla ${offer.buyerName} na ${zl(offer.grossMinor)} brutto jest ważna do ${offer.validUntil} i nie została jeszcze zaakceptowana (status: ${offer.status}).`,
      evidence: [{ kind: "sales-offer", id: offer.id, label: offer.number }],
      recommendation:
        "Wyślij przypomnienie z modułu Oferty i zamówienia albo zadzwoń do klienta przed wygaśnięciem oferty.",
      dedupeKey: `scout:sales-offer-expiring:${offer.id}:${offer.validUntil}`,
    });
  }
  for (const order of ctx.overdueOrders) {
    findings.push({
      agentId: "scout",
      type: "sales-order-overdue",
      severity: "warning",
      title: `Zamówienie po terminie dostawy: ${order.number} (${order.buyerName})`,
      description: `Zamówienie ${order.number} dla ${order.buyerName} miało planowaną dostawę ${order.expectedDeliveryDate}; backlog netto tego zamówienia to ${zl(order.backlogNetMinor)}, a cały backlog otwartych zamówień ${zl(ctx.backlogNetMinor)} (${ctx.openOrders} zamówień).`,
      evidence: [{ kind: "sales-order", id: order.id, label: order.number }],
      recommendation:
        "Sprawdź rezerwacje i braki magazynowe, zrealizuj częściowe WZ albo uzgodnij nowy termin z klientem.",
      dedupeKey: `scout:sales-order-overdue:${order.id}:${order.expectedDeliveryDate}`,
    });
  }
  return findings;
}

/** BANKING: consent expiry, sync failures, anomalies, fees, inactivity. */
export function bankingFindings(extras: AgentExtras): FindingDraft[] {
  const ctx = extras.banking;
  if (!ctx) return [];
  const findings: FindingDraft[] = [];
  for (const connection of ctx.connections) {
    const label = connection.providerName ?? connection.provider;
    if (connection.status === "expired" || connection.consentLevel === "expired") {
      findings.push({
        agentId: "banking",
        type: "banking-consent-expired",
        severity: "critical",
        title: `Zgoda bankowa wygasła: ${label}`,
        description: `Połączenie z dostawcą ${connection.provider} nie ma ważnej zgody PSD2 — synchronizacja rachunków i transakcji jest zatrzymana. Odnowienie wymaga silnego uwierzytelnienia (SCA) właściciela rachunku w banku; SALDO nie może odnowić zgody samodzielnie.`,
        evidence: [{ kind: "bank-connection", id: connection.id, label }],
        recommendation:
          "Otwórz moduł Bankowość i połącz bank ponownie (zgoda do 180 dni), aby wznowić synchronizację.",
        dedupeKey: `banking:consent-expired:${connection.id}`,
      });
    } else if (
      connection.consentLevel === "critical" ||
      connection.consentLevel === "warning"
    ) {
      findings.push({
        agentId: "banking",
        type: "banking-consent-expiring",
        severity: connection.consentLevel === "critical" ? "critical" : "warning",
        title: `Zgoda bankowa wygasa za ${connection.consentDaysLeft} dni: ${label}`,
        description: `Zgoda PSD2 dla połączenia ${connection.provider} wygasa ${connection.consentExpiresAt?.slice(0, 10)}. Po wygaśnięciu synchronizacja stanie do czasu ponownego SCA w banku.`,
        evidence: [{ kind: "bank-connection", id: connection.id, label }],
        recommendation:
          "Odnow zgodę w module Bankowość przed terminem, aby uniknąć przerwy w danych.",
        dedupeKey: `banking:consent-expiring:${connection.id}:${connection.consentExpiresAt?.slice(0, 10)}`,
      });
    }
    if (connection.syncFailures >= 2 || (connection.status === "error" && connection.lastError)) {
      findings.push({
        agentId: "banking",
        type: "banking-sync-failing",
        severity: "warning",
        title: `Synchronizacja banku nie działa: ${label}`,
        description: `Ostatnie synchronizacje połączenia ${connection.provider} kończą się błędem (${connection.syncFailures} z rzędu). Ostatni błąd: ${connection.lastError ?? "brak szczegółów"}. Ostatnia udana synchronizacja: ${connection.lastSyncAt?.slice(0, 10) ?? "nigdy"}.`,
        evidence: [{ kind: "bank-connection", id: connection.id, label }],
        recommendation:
          "Sprawdź status zgody w module Bankowość; przy wygasłej zgodzie połącz bank ponownie. Import wyciągu MT940/CSV działa niezależnie od dostawcy.",
        dedupeKey: `banking:sync-failing:${connection.id}`,
      });
    }
  }
  for (const anomaly of ctx.anomalies) {
    findings.push({
      agentId: "banking",
      type: `banking-anomaly-${anomaly.kind}`,
      severity: anomaly.severity,
      title:
        anomaly.kind === "duplicate-payment"
          ? `Możliwa podwójna płatność: ${anomaly.counterpartyName ?? "kontrahent"}`
          : anomaly.kind === "new-payee"
            ? `Nowy odbiorca dużej płatności: ${anomaly.counterpartyName ?? "kontrahent"}`
            : `Nietypowa kwota płatności: ${anomaly.counterpartyName ?? "kontrahent"}`,
      description: `${anomaly.detail} Transakcja z ${anomaly.bookingDate}.`,
      evidence: [
        {
          kind: "transaction",
          id: anomaly.transactionId,
          label: anomaly.counterpartyName ?? anomaly.bookingDate,
        },
      ],
      recommendation:
        anomaly.kind === "duplicate-payment"
          ? "Zweryfikuj, czy faktura nie została opłacona dwukrotnie; w razie potrzeby wystąp o zwrot nadpłaty."
          : "Zweryfikuj transakcję w module Bankowość przed kolejną płatnością do tego odbiorcy.",
      dedupeKey: `banking:anomaly:${anomaly.kind}:${anomaly.transactionId}`,
    });
  }
  if (ctx.bankFees.rising) {
    findings.push({
      agentId: "banking",
      type: "banking-fees-rising",
      severity: "warning",
      title: "Opłaty bankowe rosną",
      description: `Opłaty bankowe z ostatnich 30 dni: ${zl(ctx.bankFees.last30Minor)} wobec ${zl(ctx.bankFees.prior30Minor)} w poprzednich 30 dniach (wzrost co najmniej 50%).`,
      evidence: [{ kind: "bank-account", id: "bank-fees", label: "opłaty bankowe" }],
      recommendation:
        "Przejrzyj taryfę opłat i prowizji banku; rozważ negocjację pakietu albo zmianę rachunku firmowego.",
      dedupeKey: "banking:fees-rising",
    });
  }
  for (const account of ctx.inactiveAccounts) {
    findings.push({
      agentId: "banking",
      type: "banking-account-inactive",
      severity: "info",
      title: `Nieaktywny rachunek ${account.ibanMasked ?? ""} (${account.currency})`,
      description: `Na rachunku nie było transakcji od ponad 90 dni${account.lastTransactionAt ? ` (ostatnia: ${account.lastTransactionAt.slice(0, 10)})` : ""}. Saldo: ${account.balanceMinor === null ? "nieznane" : zl(account.balanceMinor)}. Rachunek może generować opłaty za prowadzenie.`,
      evidence: [
        { kind: "bank-account", id: account.id, label: account.ibanMasked ?? account.currency },
      ],
      recommendation:
        "Rozważ zamknięcie rachunku albo potwierdzenie, że jest celowo utrzymywany (np. rachunek walutowy).",
      dedupeKey: `banking:account-inactive:${account.id}`,
    });
  }
  if (ctx.highConfidenceMatches.length > 0) {
    const total = ctx.highConfidenceMatches.reduce(
      (sum, m) => sum + Math.abs(m.amountMinor),
      0,
    );
    findings.push({
      agentId: "banking",
      type: "banking-matches-ready",
      severity: "info",
      title: `Dopasowania o wysokiej pewności czekają: ${ctx.highConfidenceMatches.length}`,
      description: `${ctx.highConfidenceMatches.length} propozycji dopasowania transakcja–faktura ma pewność co najmniej 85/100 (łącznie ${zl(total)}). Mogą zostać potwierdzone automatycznie wyłącznie w ramach mandatu właściciela (akcja confirm-bank-match) albo ręcznie w module Bankowość.`,
      evidence: ctx.highConfidenceMatches.slice(0, 5).map((m) => ({
        kind: "transaction" as const,
        id: m.id,
        label: m.label,
      })),
      recommendation:
        "Potwierdź dopasowania w module Bankowość albo utwórz mandat confirm-bank-match z limitem i minimalną pewnością.",
      dedupeKey: "banking:matches-ready",
    });
  }
  return findings;
}

export function runAgentRules(
  agentId: AgentId,
  twin: DigitalTwin,
  forecast: CashflowForecast,
  extras: AgentExtras,
): FindingDraft[] {
  switch (agentId) {
    case "cfo":
      return [
        ...cfoFindings(twin, extras),
        ...householdFindings(extras).filter((f) => f.agentId === "cfo"),
        ...collectionsFindings(extras).filter((f) => f.agentId === "cfo"),
        ...controllingFindings(extras).filter((f) => f.agentId === "cfo"),
        ...projectsFindings(extras).filter((f) => f.agentId === "cfo"),
      ];
    case "future":
      return [
        ...futureFindings(twin, forecast),
        ...householdFindings(extras).filter((f) => f.agentId === "future"),
      ];
    case "guardian":
      return [...guardianFindings(twin, extras), ...crmFindings(extras).filter((f) => f.agentId === "guardian"), ...collectionsFindings(extras).filter((f) => f.agentId === "guardian")];
    case "tax":
      return [...taxFindings(twin, extras), ...annualTaxFindings(twin, extras)];
    case "accountant":
      return accountantFindings(twin, extras);
    case "ngo":
      return ngoFindings(twin, extras);
    case "scout":
      return [...(extras.scout ? scoutFindings(extras.scout.signals) : []), ...crmFindings(extras).filter((f) => f.agentId === "scout"), ...salesFindings(extras)];
    case "payroll":
      return payrollFindings(twin, extras);
    case "banking":
      return bankingFindings(extras);
    case "government":
      return [
        ...(extras.brain ? brainFindings(agentId, extras.brain) : []),
        ...governanceFindings(extras).filter((f) => f.agentId === "government"),
      ];
    case "memory":
    case "document":
    case "payment":
    case "supplier":
    case "grant":
      return extras.brain ? brainFindings(agentId, extras.brain) : [];
    case "legal":
      return [
        ...governanceFindings(extras).filter((f) => f.agentId === "legal"),
        ...(extras.legal
        ? legalFindings({
            asOf: twin.asOf,
            kind: extras.legal.kind,
            obligations: extras.legal.obligations,
            changes: extras.legal.changes,
            documentFlags: extras.legal.documentFlags,
            acts: extras.legal.acts,
            contracts: extras.legal.contracts,
          })
        : []),
      ];
    case "strategist":
      return [
        ...controllingFindings(extras).filter((f) => f.agentId === "strategist"),
        ...projectsFindings(extras).filter((f) => f.agentId === "strategist"),
      ];
    case "ceo":
    case "red-team":
    case "operator":
    case "learning":
      // Collective roles work in the CEO cycle (src/domain/strategy.ts)
      // and the operator/learning services: STRATEGIST simulates, RED
      // TEAM criticizes, CEO coordinates, OPERATOR runs the safe task
      // queue, LEARNING analyses scorecards. They emit no standalone
      // twin findings; CEO surfaces their state in priorities.
      return [];
  }
}

/**
 * Deduplication of open findings: a draft whose dedupeKey already has an
 * open (or acknowledged) finding is not inserted again. Dismissed findings
 * may reappear on a later run if the condition persists.
 */
export function filterNewFindings<T extends FindingDraft>(
  drafts: readonly T[],
  existingOpenKeys: ReadonlySet<string>,
): T[] {
  const seen = new Set<string>();
  const fresh: T[] = [];
  for (const draft of drafts) {
    if (existingOpenKeys.has(draft.dedupeKey) || seen.has(draft.dedupeKey)) continue;
    seen.add(draft.dedupeKey);
    fresh.push(draft);
  }
  return fresh;
}
