/**
 * Autonomous Daily Briefing — deterministic composition of what changed,
 * what may happen, what SALDO did, what needs attention and where the
 * opportunities are. Every number comes from the Digital Twin, the
 * cash-flow forecast, Tax Engine obligations, agent findings or the audit
 * trail; forecasts/estimates are labelled as such and missing data is an
 * explicit "brak danych" section, never invented content.
 *
 * The headline is rule-generated (not an LLM). An optional AI summary is
 * attached by the server through the AI Router on aggregates only and is
 * always marked verified:false.
 *
 * Money is integer grosze; dates are YYYY-MM-DD.
 */
import { timingSafeEqual } from "node:crypto";
import type { CashflowForecast } from "./forecast.ts";
import { formatMoney } from "./money.ts";
import { diffDays, type DigitalTwin } from "./twin.ts";

export interface BriefingFindingInput {
  readonly agentId: string;
  readonly severity: "info" | "warning" | "critical";
  readonly title: string;
  readonly recommendation: string;
  readonly status: string;
}

export interface BriefingObligationInput {
  readonly title: string;
  readonly period: string;
  readonly dueDate: string;
  readonly status: string;
  readonly estimatedAmountMinor: number | null;
}

export interface BriefingActivityInput {
  /** Human-readable, already-aggregated activity lines for the last 24h. */
  readonly lines: readonly string[];
  readonly newDocuments: number;
  readonly newInvoices: number;
  readonly newTransactions: number;
}

export interface TwinSummary {
  readonly cashMinor: number | null;
  readonly openReceivablesMinor: number;
  readonly overdueReceivablesMinor: number;
  readonly healthScore: number | null;
}

export interface BriefingInput {
  readonly organizationName: string;
  readonly language?: "pl" | "en";
  /** Local briefing date, YYYY-MM-DD. */
  readonly date: string;
  readonly timezone: string;
  readonly twin: DigitalTwin;
  readonly forecast: CashflowForecast;
  /** Previous briefing/snapshot summary for the diff; null on first run. */
  readonly previous: TwinSummary | null;
  readonly activity: BriefingActivityInput;
  readonly findings: readonly BriefingFindingInput[];
  readonly obligations: readonly BriefingObligationInput[];
  /** Grant reporting deadlines (NGO) — contractual, shown beside tax terms. */
  readonly grantDeadlines?: readonly {
    readonly projectName: string;
    readonly title: string;
    readonly dueDate: string;
    readonly status: string;
  }[];
  /** Monthly autonomous reports generated in the last day (notification). */
  readonly monthlyReports?: readonly { readonly periodLabel: string }[];
  /** CEO collective Top 3 priorities from the latest decision package. */
  readonly ceoPriorities?: readonly {
    readonly rank: number;
    readonly title: string;
    readonly justification: string;
  }[];
  /** Top SCOUT opportunity signals (internal data + cached NBP rates). */
  readonly scoutSignals?: readonly {
    readonly title: string;
    readonly estimatedValueMinor: number | null;
  }[];
  /** LEGAL compliance deadlines due within 30 days or overdue. */
  readonly legalDeadlines?: readonly {
    readonly title: string;
    readonly dueDate: string;
    readonly status: string;
  }[];
  /** Failed/blocked OPERATOR tasks from the last day (internal queue). */
  readonly operatorAlerts?: readonly {
    readonly kind: string;
    readonly status: string;
    readonly error: string | null;
  }[];
  /** Weekly LEARNING report lines (Mondays); empty otherwise. */
  readonly learningWeekly?: readonly string[];
  /** Database backup freshness alert (P0-3); null when backup is fresh. */
  /** Billing dunning/read-only alert (P0-8); null when subscription fine. */
  readonly billingAlert?: {
    readonly severity: "warning" | "critical";
    readonly text: string;
  } | null;
  readonly backupAlert?: {
    readonly severity: "warning" | "critical";
    readonly text: string;
  } | null;
  /** Etap IV autonomy: executed PCAFE operations, mandate usage, alerts. */
  readonly autonomy?: {
    readonly executedLines: readonly string[];
    readonly usageLines: readonly string[];
    readonly alerts: readonly {
      readonly text: string;
      readonly severity: "warning" | "critical";
    }[];
  } | null;
  readonly reviewQueueCount: number;
  readonly needsReconciliationCount: number;
  /** Categories whose last-30d outflow grew vs the previous 30d. */
  readonly risingCosts: readonly {
    readonly category: string;
    readonly currentMinor: number;
    readonly previousMinor: number;
  }[];
}

export type BriefingSectionId =
  | "changes"
  | "future"
  | "ceo-priorities"
  | "actions"
  | "attention"
  | "opportunities";

export interface BriefingItem {
  readonly text: string;
  readonly severity?: "info" | "warning" | "critical";
}

export interface BriefingSection {
  readonly id: BriefingSectionId;
  readonly title: string;
  readonly items: readonly BriefingItem[];
}

export interface Briefing {
  readonly organizationName: string;
  readonly language?: "pl" | "en";
  readonly date: string;
  readonly timezone: string;
  readonly headline: string;
  readonly sections: readonly BriefingSection[];
  readonly summary: TwinSummary;
  /** Optional AI summary attached by the server; never part of the rules. */
  readonly aiSummary?: { readonly text: string; readonly verified: false };
}

export function zl(minor: number): string {
  return formatMoney({ minor, currency: "PLN" });
}

export function signedZl(minor: number): string {
  return minor > 0 ? `+${zl(minor)}` : zl(minor);
}

export function formatDatePl(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat("pl-PL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function headline(input: BriefingInput): string {
  const { twin, forecast } = input;
  const en = input.language === "en";
  if (!twin.hasData) {
    return en
      ? "No company data yet — connect KSeF, your bank or upload documents and SALDO will start daily monitoring."
      : "Brak danych o firmie — podłącz KSeF, bank albo wgraj dokumenty, a SALDO zacznie codzienny monitoring.";
  }
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  const critical = input.findings.filter(
    (f) => f.severity === "critical" && f.status === "open",
  ).length;
  if (base?.firstNegativeDate) {
    return en
      ? `Liquidity risk: in the base scenario the balance falls below zero on ${base.firstNegativeDate} (minimum ${zl(base.minBalanceMinor)}).`
      : `Ryzyko płynności: w scenariuszu bazowym saldo spada poniżej zera ${formatDatePl(base.firstNegativeDate)} (minimum ${zl(base.minBalanceMinor)}).`;
  }
  if (critical > 0) {
    return en
      ? `The company is operating, but ${critical} critical finding${critical === 1 ? "" : "s"} need attention.`
      : `Firma działa, ale ${critical} ${critical === 1 ? "ustalenie krytyczne wymaga" : "ustaleń krytycznych wymaga"} uwagi.`;
  }
  if (twin.receivables.overdueMinor > 0) {
    return en
      ? `Stable, but ${zl(twin.receivables.overdueMinor)} of receivables is overdue.`
      : `Stabilnie, lecz ${zl(twin.receivables.overdueMinor)} należności jest po terminie płatności.`;
  }
  const health =
    twin.health.score !== null
      ? en
        ? ` Company health: ${twin.health.score}/100.`
        : ` Kondycja firmy: ${twin.health.score}/100.`
      : "";
  return en
    ? `The company is stable — no critical risks in the 90-day forecast.${health}`
    : `Firma jest stabilna — brak krytycznych ryzyk w prognozie 90 dni.${health}`;
}

function changesSection(input: BriefingInput): BriefingItem[] {
  const { twin, previous, activity } = input;
  const items: BriefingItem[] = [];
  if (!twin.hasData) {
    return [{ text: "Brak danych: organizacja nie ma jeszcze rachunków, transakcji, faktur ani dokumentów." }];
  }
  if (previous === null) {
    items.push({
      text: "To pierwszy briefing tej organizacji — od jutra sekcja pokaże zmiany względem poprzedniego dnia.",
    });
  } else {
    if (twin.cash.totalMinor !== null && previous.cashMinor !== null) {
      const delta = twin.cash.totalMinor - previous.cashMinor;
      items.push({
        text:
          delta === 0
            ? `Saldo gotówki bez zmian: ${zl(twin.cash.totalMinor)}.`
            : `Saldo gotówki ${signedZl(delta)} względem poprzedniego briefingu (obecnie ${zl(twin.cash.totalMinor)}).`,
      });
    } else {
      items.push({ text: "Brak danych o saldzie gotówki do porównania dzień do dnia." });
    }
    const receivablesDelta =
      twin.receivables.openMinor - previous.openReceivablesMinor;
    if (receivablesDelta !== 0) {
      items.push({
        text: `Otwarte należności ${signedZl(receivablesDelta)} (obecnie ${zl(twin.receivables.openMinor)}, w tym przeterminowane ${zl(twin.receivables.overdueMinor)}).`,
      });
    }
    if (twin.health.score !== null && previous.healthScore !== null) {
      const delta = twin.health.score - previous.healthScore;
      if (delta !== 0) {
        items.push({
          text: `Company Health Score ${delta > 0 ? "+" : ""}${delta} pkt (obecnie ${twin.health.score}/100).`,
        });
      }
    }
  }
  const fresh: string[] = [];
  if (activity.newDocuments > 0) fresh.push(`${activity.newDocuments} nowych dokumentów`);
  if (activity.newInvoices > 0) fresh.push(`${activity.newInvoices} nowych faktur sprzedażowych`);
  if (activity.newTransactions > 0) fresh.push(`${activity.newTransactions} nowych transakcji`);
  items.push({
    text:
      fresh.length > 0
        ? `W ostatnich 24 h przybyło: ${fresh.join(", ")}.`
        : "W ostatnich 24 h nie przybyło nowych dokumentów, faktur ani transakcji.",
  });
  return items;
}

function futureSection(input: BriefingInput): BriefingItem[] {
  const { twin, forecast, date } = input;
  if (!twin.hasData) {
    return [{ text: "Brak danych do prognozy — SALDO nie zgaduje przyszłości bez historii firmy." }];
  }
  const items: BriefingItem[] = [];
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  const crisis = forecast.scenarios.find((s) => s.assumptions.id === "crisis");
  if (base) {
    items.push({
      text: forecast.startingKnown
        ? `Prognoza płynności (scenariusz bazowy, założenia jawne w SALDO FUTURE): najniższe saldo ${zl(base.minBalanceMinor)} dnia ${formatDatePl(base.minBalanceDate)}, na koniec 90 dni ${zl(base.endingMinor)}.`
        : `Prognoza przepływów bez salda startowego (brak danych z banku): minimum przepływów ${zl(base.minBalanceMinor)} dnia ${formatDatePl(base.minBalanceDate)}.`,
      severity: base.firstNegativeDate ? "critical" : undefined,
    });
    if (base.firstNegativeDate) {
      items.push({
        text: `W scenariuszu bazowym saldo spada poniżej zera ${formatDatePl(base.firstNegativeDate)} — przygotuj działania zapobiegawcze (przypomnienia, przesunięcie płatności).`,
        severity: "critical",
      });
    } else if (crisis?.firstNegativeDate) {
      items.push({
        text: `Scenariusz bazowy jest bezpieczny, ale kryzysowy (wpływy −30%, +30 dni) schodzi poniżej zera ${formatDatePl(crisis.firstNegativeDate)}.`,
        severity: "warning",
      });
    }
  }
  const upcoming = input.obligations
    .filter(
      (o) =>
        o.status !== "done" &&
        diffDays(date, o.dueDate) >= 0 &&
        diffDays(date, o.dueDate) <= 14,
    )
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  for (const obligation of upcoming) {
    items.push({
      text: `Termin podatkowy: ${obligation.title} (${obligation.period}) do ${formatDatePl(obligation.dueDate)}${
        obligation.estimatedAmountMinor !== null
          ? `, szacunkowo ${zl(obligation.estimatedAmountMinor)} (szacunek Tax Engine, nie deklaracja)`
          : ", kwota jeszcze nieoszacowana (brak danych)"
      }.`,
      severity: diffDays(date, obligation.dueDate) <= 3 ? "warning" : undefined,
    });
  }
  for (const deadline of (input.grantDeadlines ?? [])
    .filter((d) => d.status !== "done")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    const days = diffDays(date, deadline.dueDate);
    if (days < 0) {
      items.push({
        text: `Przeterminowane sprawozdanie grantowe: ${deadline.title} (projekt ${deadline.projectName}), termin ${formatDatePl(deadline.dueDate)}.`,
        severity: "critical",
      });
    } else if (days <= 14) {
      items.push({
        text: `Termin sprawozdania grantowego: ${deadline.title} (projekt ${deadline.projectName}) do ${formatDatePl(deadline.dueDate)}.`,
        severity: days <= 3 ? "warning" : undefined,
      });
    }
  }
  const overdueObligations = input.obligations.filter(
    (o) => o.status !== "done" && diffDays(date, o.dueDate) < 0,
  );
  for (const obligation of overdueObligations) {
    items.push({
      text: `Przeterminowany obowiązek: ${obligation.title} (${obligation.period}), termin ${formatDatePl(obligation.dueDate)}.`,
      severity: "critical",
    });
  }
  if (twin.receivables.overdueCount > 0) {
    items.push({
      text: `Przeterminowane należności: ${twin.receivables.overdueCount} faktur na ${zl(twin.receivables.overdueMinor)}; najstarsza ${Math.max(...twin.receivables.items.map((i) => i.daysOverdue))} dni po terminie.`,
      severity: "warning",
    });
  }
  if (items.length === 0) {
    items.push({ text: "Brak wykrytych ryzyk w horyzoncie 90 dni na podstawie dostępnych danych." });
  }
  return items;
}

function actionsSection(input: BriefingInput): BriefingItem[] {
  const learningItems: BriefingItem[] = (input.learningWeekly ?? []).map(
    (line) => ({ text: `[LEARNING] ${line}` }),
  );
  const items: BriefingItem[] = [
    ...learningItems,
    ...(input.autonomy?.executedLines ?? []).map((text) => ({ text })),
    ...(input.autonomy?.usageLines ?? []).map((text) => ({
      text: `[AUTONOMIA] ${text}`,
    })),
    ...(input.monthlyReports ?? []).map((report) => ({
      text: `Wygenerowano miesięczny raport finansowy za ${report.periodLabel} — rachunek wyników, bilans uproszczony, przepływy i struktura kosztów czekają w zakładce Raporty.`,
    })),
  ];
  if (input.activity.lines.length === 0 && items.length === 0) {
    return [
      {
        text: "W ostatnich 24 h SALDO nie wykonało zarejestrowanych działań (synchronizacje, ekstrakcje, przebiegi agentów).",
      },
    ];
  }
  return [...items, ...input.activity.lines.map((text) => ({ text }))];
}

function attentionSection(input: BriefingInput): BriefingItem[] {
  const items: BriefingItem[] = [];
  const open = input.findings.filter((f) => f.status === "open");
  for (const finding of open.filter((f) => f.severity === "critical")) {
    items.push({
      text: `[${finding.agentId.toUpperCase()}] ${finding.title} — ${finding.recommendation}`,
      severity: "critical",
    });
  }
  for (const finding of open.filter((f) => f.severity === "warning").slice(0, 5)) {
    items.push({
      text: `[${finding.agentId.toUpperCase()}] ${finding.title} — ${finding.recommendation}`,
      severity: "warning",
    });
  }
  if (input.reviewQueueCount > 0) {
    items.push({
      text: `Kolejka weryfikacji dokumentów: ${input.reviewQueueCount} ekstrakcji czeka na potwierdzenie człowieka.`,
      severity: "warning",
    });
  }
  if (input.needsReconciliationCount > 0) {
    items.push({
      text: `${input.needsReconciliationCount} faktur w stanie „do uzgodnienia” po niejednoznacznej wysyłce do KSeF — sprawdź status, nie wysyłaj ponownie w ciemno.`,
      severity: "critical",
    });
  }
  const firewall = input.twin.grantFirewall;
  if (firewall && firewall.restrictedMinor > 0) {
    items.push({
      text: `Grant Firewall: ${zl(firewall.restrictedMinor)} gotówki jest zastrzeżone na projekty grantowe i darowizny celowe; gotówka swobodna to ${firewall.freeMinor !== null ? zl(firewall.freeMinor) : "nieznana (brak salda)"}. Środki projektowe nie finansują bieżących wydatków organizacji.`,
      severity:
        firewall.freeMinor !== null && firewall.freeMinor < 0
          ? "critical"
          : undefined,
    });
  }
  for (const project of firewall?.projects ?? []) {
    if (project.preFinancingMinor > 0) {
      items.push({
        text: `Projekt „${project.name}” jest prefinansowany ze środków własnych: koszty finansowane z dotacji przekraczają otrzymane transze o ${zl(project.preFinancingMinor)}.`,
        severity: "warning",
      });
    }
  }
  for (const alert of (input.operatorAlerts ?? []).slice(0, 3)) {
    items.push({
      text: `[OPERATOR] Zadanie wewnętrzne „${alert.kind}” ${alert.status === "failed" ? "nie powiodło się po wszystkich próbach (dead-letter)" : "jest zablokowane"}${alert.error ? `: ${alert.error}` : ""} Sprawdź kolejkę na ekranie OPERATOR.`,
      severity: alert.status === "failed" ? "warning" : "info",
    });
  }
  for (const alert of (input.autonomy?.alerts ?? []).slice(0, 4)) {
    items.push({ text: alert.text, severity: alert.severity });
  }
  if (input.billingAlert) {
    items.push({
      text: input.billingAlert.text,
      severity: input.billingAlert.severity,
    });
  }
  if (input.backupAlert) {
    items.push({
      text: input.backupAlert.text,
      severity: input.backupAlert.severity,
    });
  }
  for (const deadline of (input.legalDeadlines ?? []).slice(0, 3)) {
    items.push({
      text: `[LEGAL] ${deadline.title} — termin ${formatDatePl(deadline.dueDate)}${deadline.status === "overdue" ? " (przeterminowany)" : ""}. Informacja compliance, nie porada prawna; szczegóły na ekranie SCOUT i LEGAL.`,
      severity: deadline.status === "overdue" ? "critical" : "warning",
    });
  }
  const { integrations } = input.twin;
  if (!integrations.ksefConnected) {
    items.push({ text: "KSeF nie jest połączony — faktury zakupowe nie pobierają się automatycznie." });
  } else if (
    integrations.ksefLastSyncAt &&
    diffDays(integrations.ksefLastSyncAt.slice(0, 10), input.date) > 7
  ) {
    items.push({
      text: `Ostatnia synchronizacja KSeF: ${formatDatePl(integrations.ksefLastSyncAt.slice(0, 10))} (ponad 7 dni temu).`,
      severity: "warning",
    });
  }
  if (integrations.bankingActiveConnections === 0) {
    items.push({
      text: "Brak aktywnego połączenia bankowego — salda i transakcje pochodzą wyłącznie z importów wyciągów.",
    });
  } else if (
    integrations.bankingLastSyncAt &&
    diffDays(integrations.bankingLastSyncAt.slice(0, 10), input.date) > 7
  ) {
    items.push({
      text: `Ostatnia synchronizacja banku: ${formatDatePl(integrations.bankingLastSyncAt.slice(0, 10))} (ponad 7 dni temu).`,
      severity: "warning",
    });
  }
  if (items.length === 0) {
    items.push({ text: "Nic nie wymaga uwagi na podstawie dostępnych danych." });
  }
  return items;
}

function opportunitiesSection(input: BriefingInput): BriefingItem[] {
  const { twin } = input;
  const items: BriefingItem[] = [];
  if (twin.receivables.overdueMinor > 0) {
    items.push({
      text: `Przypomnienia o płatności mogą uwolnić ${zl(twin.receivables.overdueMinor)} przeterminowanych należności (${twin.receivables.overdueCount} faktur).`,
    });
  }
  for (const cost of input.risingCosts.slice(0, 3)) {
    const growth =
      cost.previousMinor > 0
        ? Math.round(((cost.currentMinor - cost.previousMinor) / cost.previousMinor) * 100)
        : null;
    items.push({
      text: `Koszty kategorii „${cost.category}” wzrosły w ostatnich 30 dniach do ${zl(cost.currentMinor)}${growth !== null ? ` (+${growth}% względem poprzednich 30 dni)` : ""} — sprawdź umowy i alternatywnych dostawców.`,
    });
  }
  if (twin.tax.vatExcessMinor > 0) {
    items.push({
      text: `Nadwyżka VAT naliczonego ${zl(twin.tax.vatExcessMinor)} (szacunek Tax Engine) — do zwrotu albo przeniesienia na następny okres, decyzja po weryfikacji księgowej.`,
    });
  }
  if (twin.cash.freeMinor !== null && twin.flows.outflow90Minor > 0) {
    const targetBuffer = Math.round((twin.flows.outflow90Minor / 3) * 3);
    // GRANT FIREWALL: surplus is judged on free cash only.
    const surplus = twin.cash.freeMinor - targetBuffer;
    if (surplus > 0) {
      items.push({
        text: `Gotówka przekracza bufor 3 miesięcy obciążeń o ${zl(surplus)} — rozważ lokatę, wcześniejszą spłatę zobowiązań albo inwestycję; SALDO nie dysponuje środkami samodzielnie.`,
      });
    }
  }
  for (const signal of (input.scoutSignals ?? []).slice(0, 3)) {
    items.push({
      text: `[SCOUT] ${signal.title}${signal.estimatedValueMinor !== null ? ` — szacunkowa wartość okazji ${zl(signal.estimatedValueMinor)}` : ""}. Szczegóły i dowody na ekranie SCOUT i LEGAL.`,
    });
  }
  if (items.length === 0) {
    items.push({
      text: twin.hasData
        ? "Brak wykrytych możliwości na podstawie dostępnych danych."
        : "Brak danych do wykrywania możliwości.",
    });
  }
  return items;
}

function ceoPrioritiesSection(input: BriefingInput): BriefingItem[] {
  const priorities = input.ceoPriorities ?? [];
  if (priorities.length === 0) return [];
  return [
    ...priorities.map((priority) => ({
      text: `${priority.rank}. ${priority.title} — ${priority.justification}`,
    })),
    {
      text: "Pakiety decyzyjne kolektywu (opcje STRATEGIST, krytyka RED TEAM, weryfikacja GUARDIAN) czekają na decyzję człowieka na ekranie Strategia.",
    },
  ];
}

export function buildBriefing(input: BriefingInput): Briefing {
  const ceoItems = ceoPrioritiesSection(input);
  const en = input.language === "en";
  return {
    organizationName: input.organizationName,
    language: input.language ?? "pl",
    date: input.date,
    timezone: input.timezone,
    headline: headline(input),
    sections: [
      { id: "changes", title: en ? "What changed" : "Co się zmieniło", items: changesSection(input) },
      { id: "future", title: en ? "What may happen" : "Co może się wydarzyć", items: futureSection(input) },
      ...(ceoItems.length > 0
        ? [
            {
              id: "ceo-priorities" as const,
              title: en ? "CEO priorities (agent collective)" : "Priorytety CEO (kolektyw agentów)",
              items: ceoItems,
            },
          ]
        : []),
      { id: "actions", title: en ? "Actions taken by SALDO" : "Działania wykonane przez SALDO", items: actionsSection(input) },
      { id: "attention", title: en ? "Needs attention" : "Wymaga uwagi", items: attentionSection(input) },
      { id: "opportunities", title: en ? "Opportunities" : "Możliwości", items: opportunitiesSection(input) },
    ],
    summary: {
      cashMinor: input.twin.cash.totalMinor,
      openReceivablesMinor: input.twin.receivables.openMinor,
      overdueReceivablesMinor: input.twin.receivables.overdueMinor,
      healthScore: input.twin.health.score,
    },
  };
}

export function renderBriefingMarkdown(briefing: Briefing): string {
  const lines: string[] = [
    `# SALDO Daily Briefing — ${briefing.organizationName}`,
    "",
    `${formatDatePl(briefing.date)} (${briefing.timezone})`,
    "",
    `**${briefing.headline}**`,
    "",
  ];
  if (briefing.aiSummary) {
    lines.push(
      "## Podsumowanie AI (niezweryfikowane)",
      "",
      briefing.aiSummary.text,
      "",
      "_Wygenerowane przez model AI na agregatach; liczby źródłowe są w sekcjach poniżej._",
      "",
    );
  }
  for (const section of briefing.sections) {
    lines.push(`## ${section.title}`, "");
    for (const item of section.items) {
      const mark =
        item.severity === "critical" ? "🔴 " : item.severity === "warning" ? "🟠 " : "";
      lines.push(`- ${mark}${item.text}`);
    }
    lines.push("");
  }
  lines.push(
    "_Briefing wygenerowany deterministycznie z danych organizacji. Prognozy i kwoty podatkowe są szacunkami z jawnymi założeniami, nie deklaracjami._",
  );
  return lines.join("\n");
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderBriefingHtml(briefing: Briefing): string {
  const sections = briefing.sections
    .map((section) => {
      const items = section.items
        .map((item) => {
          const color =
            item.severity === "critical"
              ? "#b91c1c"
              : item.severity === "warning"
                ? "#b45309"
                : "#111827";
          return `<li style="margin:4px 0;color:${color}">${escapeHtml(item.text)}</li>`;
        })
        .join("");
      return `<h2 style="font-size:16px;margin:24px 0 8px">${escapeHtml(section.title)}</h2><ul style="margin:0;padding-left:20px">${items}</ul>`;
    })
    .join("");
  const ai = briefing.aiSummary
    ? `<h2 style="font-size:16px;margin:24px 0 8px">Podsumowanie AI (niezweryfikowane)</h2><p>${escapeHtml(briefing.aiSummary.text)}</p>`
    : "";
  return `<!doctype html>
<html lang="pl"><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111827;max-width:640px;margin:0 auto;padding:24px">
<p style="letter-spacing:.3em;font-weight:700;margin:0">SALDO</p>
<h1 style="font-size:22px;margin:8px 0 4px">Daily Briefing — ${escapeHtml(briefing.organizationName)}</h1>
<p style="color:#6b7280;margin:0 0 16px">${escapeHtml(formatDatePl(briefing.date))} (${escapeHtml(briefing.timezone)})</p>
<p style="font-size:17px;line-height:1.5"><strong>${escapeHtml(briefing.headline)}</strong></p>
${ai}
${sections}
<p style="color:#6b7280;font-size:12px;margin-top:32px">Briefing wygenerowany deterministycznie z danych organizacji. Prognozy i kwoty podatkowe są szacunkami z jawnymi założeniami, nie deklaracjami.</p>
</body></html>`;
}

/* ------------------------------------------------------------------ */
/* Schedule helpers                                                    */
/* ------------------------------------------------------------------ */

export interface BriefingSettings {
  readonly enabled: boolean;
  /** HH:MM local time. */
  readonly localTime: string;
  readonly timezone: string;
  readonly channels: readonly ("in_app" | "email")[];
}

export const DEFAULT_BRIEFING_SETTINGS: BriefingSettings = {
  enabled: true,
  localTime: "07:00",
  timezone: "Europe/Warsaw",
  channels: ["in_app"],
};

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("pl-PL", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function validateBriefingSettings(input: {
  enabled?: unknown;
  localTime?: unknown;
  timezone?: unknown;
  channels?: unknown;
}): { ok: true; value: BriefingSettings } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const enabled = input.enabled === undefined ? true : input.enabled === true;
  const localTime = typeof input.localTime === "string" ? input.localTime : "07:00";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime)) {
    errors.localTime = "Godzina musi mieć format HH:MM (00:00–23:59).";
  }
  const timezone =
    typeof input.timezone === "string" && input.timezone
      ? input.timezone
      : "Europe/Warsaw";
  if (!isValidTimezone(timezone)) {
    errors.timezone = "Nieznana strefa czasowa (użyj nazwy IANA, np. Europe/Warsaw).";
  }
  let channels: ("in_app" | "email")[] = ["in_app"];
  if (input.channels !== undefined) {
    if (
      Array.isArray(input.channels) &&
      input.channels.every((c) => c === "in_app" || c === "email")
    ) {
      channels = [...new Set(input.channels)] as ("in_app" | "email")[];
      if (!channels.includes("in_app")) channels.unshift("in_app");
    } else {
      errors.channels = "Kanały dostawy: in_app i/lub email.";
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { enabled, localTime, timezone, channels } };
}

/** Local calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localDateInTimezone(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Local wall-clock time (HH:MM) of an instant in a timezone. */
export function localTimeInTimezone(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

/**
 * Cron selection rule: an organization is due when briefings are enabled,
 * its local time has reached the configured hour, and no briefing exists
 * yet for its local date. Idempotency is enforced again by the unique
 * (organization_id, briefing_date) constraint.
 */
export function isBriefingDue(
  settings: BriefingSettings,
  now: Date,
  existingBriefingDates: ReadonlySet<string>,
): boolean {
  if (!settings.enabled) return false;
  const localDate = localDateInTimezone(now, settings.timezone);
  if (existingBriefingDates.has(localDate)) return false;
  return localTimeInTimezone(now, settings.timezone) >= settings.localTime;
}

export type CronAuthResult = "ok" | "not-configured" | "mismatch";

/** Timing-safe comparison of the cron bearer secret. */
export function verifyCronSecret(
  provided: string | null,
  configured: string | undefined,
): CronAuthResult {
  if (!configured) return "not-configured";
  if (!provided) return "mismatch";
  const a = Buffer.from(provided);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return "mismatch";
  return timingSafeEqual(a, b) ? "ok" : "mismatch";
}
