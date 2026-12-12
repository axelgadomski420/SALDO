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
import { diffDays, type DigitalTwin, type TwinTransactionInput } from "./twin.ts";

export type AgentId = "cfo" | "future" | "guardian";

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
    responsibility: "Płynność, rosnące koszty i koncentracja kontrahentów",
    tools: ["digital-twin", "bank-transactions", "receivables"],
  },
  {
    id: "future",
    name: "SALDO FUTURE",
    responsibility: "Ryzyko płynności z prognozy, przeterminowane należności, terminy podatkowe",
    tools: ["digital-twin", "cashflow-forecast"],
  },
  {
    id: "guardian",
    name: "SALDO GUARDIAN",
    responsibility: "Niezależna kontrola: niedopasowane transakcje, problematyczne faktury, świeżość integracji",
    tools: ["digital-twin", "documents", "integrations"],
  },
];

export type FindingSeverity = "info" | "warning" | "critical";

export interface FindingEvidence {
  readonly kind: "invoice" | "transaction" | "document" | "integration" | "forecast";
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

  return findings;
}

/** SALDO FUTURE: forecast liquidity risk, overdue receivables, VAT date. */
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
      recommendation:
        "Przyspiesz wpływy (przypomnienia, krótsze terminy), przesuń wydatki lub przygotuj finansowanie pomostowe przed tą datą.",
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

  const vat = twin.tax.vatOutputCurrentPeriodMinor;
  const daysToVat = diffDays(twin.asOf, twin.tax.vatDueDate);
  if (vat > 0 && daysToVat >= 0 && daysToVat <= 14) {
    const cashShort =
      twin.cash.totalMinor !== null && twin.cash.totalMinor < vat;
    findings.push({
      agentId: "future",
      type: "vat-due-soon",
      severity: cashShort ? "critical" : "info",
      title: "Zbliża się termin VAT",
      description: `Szacowany VAT należny za ${twin.tax.period} to ${zl(vat)} (bez VAT naliczonego z zakupów — szacunek, nie deklaracja). Termin płatności: ${twin.tax.vatDueDate} (za ${daysToVat} dni)${cashShort ? "; bieżąca gotówka jest niższa od szacunku" : ""}.`,
      evidence: [],
      recommendation: cashShort
        ? "Zabezpiecz środki na VAT przed terminem — bieżące saldo może nie wystarczyć."
        : "Uwzględnij płatność VAT w planie przepływów.",
      dedupeKey: `future:vat-due:${twin.tax.period}`,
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

export function runAgentRules(
  agentId: AgentId,
  twin: DigitalTwin,
  forecast: CashflowForecast,
  extras: AgentExtras,
): FindingDraft[] {
  switch (agentId) {
    case "cfo":
      return cfoFindings(twin, extras);
    case "future":
      return futureFindings(twin, forecast);
    case "guardian":
      return guardianFindings(twin, extras);
  }
}

/**
 * Deduplication of open findings: a draft whose dedupeKey already has an
 * open (or acknowledged) finding is not inserted again. Dismissed findings
 * may reappear on a later run if the condition persists.
 */
export function filterNewFindings(
  drafts: readonly FindingDraft[],
  existingOpenKeys: ReadonlySet<string>,
): FindingDraft[] {
  const seen = new Set<string>();
  const fresh: FindingDraft[] = [];
  for (const draft of drafts) {
    if (existingOpenKeys.has(draft.dedupeKey) || seen.has(draft.dedupeKey)) continue;
    seen.add(draft.dedupeKey);
    fresh.push(draft);
  }
  return fresh;
}
