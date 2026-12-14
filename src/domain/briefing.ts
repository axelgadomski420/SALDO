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
import { phraseFor, translatePhrase } from "./phrase.ts";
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
  /** JPK_V7 readiness for the last closed month; null for non-VAT payers. */
  readonly jpk?: {
    readonly period: string;
    readonly dueDate: string;
    readonly status: string | null;
    readonly blockers: number;
  } | null;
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
  readonly statementReadiness?: {
    readonly year: number;
    readonly prepareDue: string;
    readonly status: string | null;
    readonly blockers: number;
  } | null;
  readonly collections?: {
    readonly overdueTotalMinor: number;
    readonly overdueCount: number;
    readonly over90Minor: number;
    readonly badDebtEligibleCount: number;
    readonly badDebtEligibleVatMinor: number;
  } | null;
  readonly sales?: {
    readonly expiringOffers: readonly { number: string; validUntil: string }[];
    readonly overdueOrders: number;
    readonly backlogNetMinor: number;
  } | null;
  readonly annualTaxReadiness?: {
    readonly form: string;
    readonly year: number;
    readonly deadline: string;
    readonly status: string;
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

export function formatDateFor(language: "pl" | "en", date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat(language === "en" ? "en-GB" : "pl-PL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

export function formatDatePl(date: string): string {
  return formatDateFor("pl", date);
}

function headline(input: BriefingInput): string {
  const { twin, forecast } = input;
  const en = input.language === "en";
  if (!twin.hasData) {
    return en
      ? "No company data yet — connect KSeF, your bank or upload documents and SALDO will start daily monitoring."
      : phraseFor(input.language ?? "pl", "Brak danych o firmie — podłącz KSeF, bank albo wgraj dokumenty, a SALDO zacznie codzienny monitoring.");
  }
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  const critical = input.findings.filter(
    (f) => f.severity === "critical" && f.status === "open",
  ).length;
  if (base?.firstNegativeDate) {
    return en
      ? `Liquidity risk: in the base scenario the balance falls below zero on ${base.firstNegativeDate} (minimum ${zl(base.minBalanceMinor)}).`
      : phraseFor(input.language ?? "pl", "Ryzyko płynności: w scenariuszu bazowym saldo spada poniżej zera {0} (minimum {1}).", formatDateFor(input.language ?? "pl", base.firstNegativeDate), zl(base.minBalanceMinor));
  }
  if (critical > 0) {
    return en
      ? `The company is operating, but ${critical} critical finding${critical === 1 ? "" : "s"} need attention.`
      : phraseFor(input.language ?? "pl", "Firma działa, ale {0} {1} uwagi.", critical, critical === 1 ? phraseFor(input.language ?? "pl", "ustalenie krytyczne wymaga") : phraseFor(input.language ?? "pl", "ustaleń krytycznych wymaga"));
  }
  if (twin.receivables.overdueMinor > 0) {
    return en
      ? `Stable, but ${zl(twin.receivables.overdueMinor)} of receivables is overdue.`
      : phraseFor(input.language ?? "pl", "Stabilnie, lecz {0} należności jest po terminie płatności.", zl(twin.receivables.overdueMinor));
  }
  const health =
    twin.health.score !== null
      ? en
        ? ` Company health: ${twin.health.score}/100.`
        : ` ${phraseFor(input.language ?? "pl", "Kondycja firmy: {0}/100.", twin.health.score)}`
      : "";
  return en
    ? `The company is stable — no critical risks in the 90-day forecast.${health}`
    : phraseFor(input.language ?? "pl", "Firma jest stabilna — brak krytycznych ryzyk w prognozie 90 dni.{0}", health);
}

function changesSection(input: BriefingInput): BriefingItem[] {
  const { twin, previous, activity } = input;
  const items: BriefingItem[] = [];
  if (!twin.hasData) {
    return [{ text: phraseFor(input.language ?? "pl", "Brak danych: organizacja nie ma jeszcze rachunków, transakcji, faktur ani dokumentów.") }];
  }
  if (previous === null) {
    items.push({
      text: phraseFor(input.language ?? "pl", "To pierwszy briefing tej organizacji — od jutra sekcja pokaże zmiany względem poprzedniego dnia."),
    });
  } else {
    if (twin.cash.totalMinor !== null && previous.cashMinor !== null) {
      const delta = twin.cash.totalMinor - previous.cashMinor;
      items.push({
        text:
          delta === 0
            ? phraseFor(input.language ?? "pl", "Saldo gotówki bez zmian: {0}.", zl(twin.cash.totalMinor))
            : phraseFor(input.language ?? "pl", "Saldo gotówki {0} względem poprzedniego briefingu (obecnie {1}).", signedZl(delta), zl(twin.cash.totalMinor)),
      });
    } else {
      items.push({ text: phraseFor(input.language ?? "pl", "Brak danych o saldzie gotówki do porównania dzień do dnia.") });
    }
    const receivablesDelta =
      twin.receivables.openMinor - previous.openReceivablesMinor;
    if (receivablesDelta !== 0) {
      items.push({
        text: phraseFor(input.language ?? "pl", "Otwarte należności {0} (obecnie {1}, w tym przeterminowane {2}).", signedZl(receivablesDelta), zl(twin.receivables.openMinor), zl(twin.receivables.overdueMinor)),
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
  if (activity.newDocuments > 0) fresh.push(phraseFor(input.language ?? "pl", "{0} nowych dokumentów", activity.newDocuments));
  if (activity.newInvoices > 0) fresh.push(phraseFor(input.language ?? "pl", "{0} nowych faktur sprzedażowych", activity.newInvoices));
  if (activity.newTransactions > 0) fresh.push(phraseFor(input.language ?? "pl", "{0} nowych transakcji", activity.newTransactions));
  items.push({
    text:
      fresh.length > 0
        ? phraseFor(input.language ?? "pl", "W ostatnich 24 h przybyło: {0}.", fresh.join(", "))
        : phraseFor(input.language ?? "pl", "W ostatnich 24 h nie przybyło nowych dokumentów, faktur ani transakcji."),
  });
  return items;
}

function futureSection(input: BriefingInput): BriefingItem[] {
  const { twin, forecast, date } = input;
  if (!twin.hasData) {
    return [{ text: phraseFor(input.language ?? "pl", "Brak danych do prognozy — SALDO nie zgaduje przyszłości bez historii firmy.") }];
  }
  const items: BriefingItem[] = [];
  const base = forecast.scenarios.find((s) => s.assumptions.id === "base");
  const crisis = forecast.scenarios.find((s) => s.assumptions.id === "crisis");
  if (base) {
    items.push({
      text: forecast.startingKnown
        ? phraseFor(input.language ?? "pl", "Prognoza płynności (scenariusz bazowy, założenia jawne w SALDO FUTURE): najniższe saldo {0} dnia {1}, na koniec 90 dni {2}.", zl(base.minBalanceMinor), formatDateFor(input.language ?? "pl", base.minBalanceDate), zl(base.endingMinor))
        : phraseFor(input.language ?? "pl", "Prognoza przepływów bez salda startowego (brak danych z banku): minimum przepływów {0} dnia {1}.", zl(base.minBalanceMinor), formatDateFor(input.language ?? "pl", base.minBalanceDate)),
      severity: base.firstNegativeDate ? "critical" : undefined,
    });
    if (base.firstNegativeDate) {
      items.push({
        text: phraseFor(input.language ?? "pl", "W scenariuszu bazowym saldo spada poniżej zera {0} — przygotuj działania zapobiegawcze (przypomnienia, przesunięcie płatności).", formatDateFor(input.language ?? "pl", base.firstNegativeDate)),
        severity: "critical",
      });
      if (forecast.liquidityGap) {
        items.push({
          text: phraseFor(input.language ?? "pl", "Luka płynności w prognozie: {0} od {1}, działania zapobiegawcze w SALDO FUTURE.", zl(forecast.liquidityGap.gapMinor), formatDateFor(input.language ?? "pl", forecast.liquidityGap.firstNegativeDate)),
          severity: "critical",
        });
      }
    } else if (crisis?.firstNegativeDate) {
      items.push({
        text: phraseFor(input.language ?? "pl", "Scenariusz bazowy jest bezpieczny, ale kryzysowy (wpływy −30%, +30 dni) schodzi poniżej zera {0}.", formatDateFor(input.language ?? "pl", crisis.firstNegativeDate)),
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
      text: phraseFor(input.language ?? "pl", "Termin podatkowy: {0} ({1}) do {2}{3}.", translatePhrase(input.language ?? "pl", obligation.title), obligation.period, formatDateFor(input.language ?? "pl", obligation.dueDate), obligation.estimatedAmountMinor !== null
          ? phraseFor(input.language ?? "pl", ", szacunkowo {0} (szacunek Tax Engine, nie deklaracja)", zl(obligation.estimatedAmountMinor))
          : phraseFor(input.language ?? "pl", ", kwota jeszcze nieoszacowana (brak danych)")),
      severity: diffDays(date, obligation.dueDate) <= 3 ? "warning" : undefined,
    });
  }
  for (const deadline of (input.grantDeadlines ?? [])
    .filter((d) => d.status !== "done")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    const days = diffDays(date, deadline.dueDate);
    if (days < 0) {
      items.push({
        text: phraseFor(input.language ?? "pl", "Przeterminowane sprawozdanie grantowe: {0} (projekt {1}), termin {2}.", translatePhrase(input.language ?? "pl", deadline.title), deadline.projectName, formatDateFor(input.language ?? "pl", deadline.dueDate)),
        severity: "critical",
      });
    } else if (days <= 14) {
      items.push({
        text: phraseFor(input.language ?? "pl", "Termin sprawozdania grantowego: {0} (projekt {1}) do {2}.", translatePhrase(input.language ?? "pl", deadline.title), deadline.projectName, formatDateFor(input.language ?? "pl", deadline.dueDate)),
        severity: days <= 3 ? "warning" : undefined,
      });
    }
  }
  if (input.jpk && input.jpk.status !== "submitted" && input.jpk.status !== "accepted") {
    const days = diffDays(date, input.jpk.dueDate);
    if (days <= 14) {
      items.push({
        text: phraseFor(input.language ?? "pl", "JPK_V7 za {0}: termin {1}{2}. SALDO generuje plik XML na ekranie JPK_V7; złożenie z podpisem odbywa się poza SALDO.", input.jpk.period, formatDateFor(input.language ?? "pl", input.jpk.dueDate), input.jpk.blockers > 0 ? phraseFor(input.language ?? "pl", ", blokady do usunięcia: {0}", input.jpk.blockers) : phraseFor(input.language ?? "pl", ", dane gotowe")),
        severity: days < 0 ? "critical" : input.jpk.blockers > 0 ? "warning" : undefined,
      });
    }
  }
  const overdueObligations = input.obligations.filter(
    (o) => o.status !== "done" && diffDays(date, o.dueDate) < 0,
  );
  for (const obligation of overdueObligations) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Przeterminowany obowiązek: {0} ({1}), termin {2}.", translatePhrase(input.language ?? "pl", obligation.title), obligation.period, formatDateFor(input.language ?? "pl", obligation.dueDate)),
      severity: "critical",
    });
  }
  if (twin.receivables.overdueCount > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Przeterminowane należności: {0} faktur na {1}; najstarsza {2} dni po terminie.", twin.receivables.overdueCount, zl(twin.receivables.overdueMinor), Math.max(...twin.receivables.items.map((i) => i.daysOverdue))),
      severity: "warning",
    });
  }
  if (input.collections && input.collections.badDebtEligibleCount > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Ulga na złe długi VAT (art. 89a): {0} faktur po 90 dniach, VAT do korekty {1} — oznacz w module Windykacja i ujmij w JPK_V7.", input.collections.badDebtEligibleCount, zl(input.collections.badDebtEligibleVatMinor)),
      severity: "warning",
    });
  }
  if (input.collections && input.collections.over90Minor > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Windykacja: {0} należności ponad 90 dni po terminie — rozważ ostateczne wezwanie albo eskalację.", zl(input.collections.over90Minor)),
      severity: "critical",
    });
  }
  if (input.sales && input.sales.expiringOffers.length > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Oferty wygasające wkrótce: {0} ({1}) — wyślij przypomnienie z modułu Oferty i zamówienia.", input.sales.expiringOffers.length, input.sales.expiringOffers.map((o) => `${o.number} do ${o.validUntil}`).join(", ")),
      severity: "warning",
    });
  }
  if (input.sales && input.sales.overdueOrders > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Zamówienia po terminie dostawy: {0}; backlog netto otwartych zamówień {1}.", input.sales.overdueOrders, zl(input.sales.backlogNetMinor)),
      severity: "warning",
    });
  }
  if (items.length === 0) {
    items.push({ text: phraseFor(input.language ?? "pl", "Brak wykrytych ryzyk w horyzoncie 90 dni na podstawie dostępnych danych.") });
  }
  return items;
}

function actionsSection(input: BriefingInput): BriefingItem[] {
  const language = input.language ?? "pl";
  const learningItems: BriefingItem[] = (input.learningWeekly ?? []).map(
    (line) => ({ text: `[LEARNING] ${translatePhrase(language, line)}` }),
  );
  const items: BriefingItem[] = [
    ...learningItems,
    ...(input.autonomy?.executedLines ?? []).map((text) => ({
      text: translatePhrase(language, text),
    })),
    ...(input.autonomy?.usageLines ?? []).map((text) => ({
      text: `[${phraseFor(language, "AUTONOMIA")}] ${translatePhrase(language, text)}`,
    })),
    ...(input.monthlyReports ?? []).map((report) => ({
      text: phraseFor(input.language ?? "pl", "Wygenerowano miesięczny raport finansowy za {0} — rachunek wyników, bilans uproszczony, przepływy i struktura kosztów czekają w zakładce Raporty.", report.periodLabel),
    })),
  ];
  if (input.activity.lines.length === 0 && items.length === 0) {
    return [
      {
        text: phraseFor(input.language ?? "pl", "W ostatnich 24 h SALDO nie wykonało zarejestrowanych działań (synchronizacje, ekstrakcje, przebiegi agentów)."),
      },
    ];
  }
  return [...items, ...input.activity.lines.map((text) => ({ text: translatePhrase(language, text) }))];
}

function attentionSection(input: BriefingInput): BriefingItem[] {
  const items: BriefingItem[] = [];
  const open = input.findings.filter((f) => f.status === "open");
  for (const finding of open.filter((f) => f.severity === "critical")) {
    items.push({
      text: `[${finding.agentId.toUpperCase()}] ${translatePhrase(input.language ?? "pl", finding.title)} — ${translatePhrase(input.language ?? "pl", finding.recommendation)}`,
      severity: "critical",
    });
  }
  for (const finding of open.filter((f) => f.severity === "warning").slice(0, 5)) {
    items.push({
      text: `[${finding.agentId.toUpperCase()}] ${translatePhrase(input.language ?? "pl", finding.title)} — ${translatePhrase(input.language ?? "pl", finding.recommendation)}`,
      severity: "warning",
    });
  }
  if (input.reviewQueueCount > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Kolejka weryfikacji dokumentów: {0} ekstrakcji czeka na potwierdzenie człowieka.", input.reviewQueueCount),
      severity: "warning",
    });
  }
  if (input.needsReconciliationCount > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "{0} faktur w stanie „do uzgodnienia” po niejednoznacznej wysyłce do KSeF — sprawdź status, nie wysyłaj ponownie w ciemno.", input.needsReconciliationCount),
      severity: "critical",
    });
  }
  const firewall = input.twin.grantFirewall;
  if (firewall && firewall.restrictedMinor > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Grant Firewall: {0} gotówki jest zastrzeżone na projekty grantowe i darowizny celowe; gotówka swobodna to {1}. Środki projektowe nie finansują bieżących wydatków organizacji.", zl(firewall.restrictedMinor), firewall.freeMinor !== null ? zl(firewall.freeMinor) : phraseFor(input.language ?? "pl", "nieznana (brak salda)")),
      severity:
        firewall.freeMinor !== null && firewall.freeMinor < 0
          ? "critical"
          : undefined,
    });
  }
  for (const project of firewall?.projects ?? []) {
    if (project.preFinancingMinor > 0) {
      items.push({
        text: phraseFor(input.language ?? "pl", "Projekt „{0}” jest prefinansowany ze środków własnych: koszty finansowane z dotacji przekraczają otrzymane transze o {1}.", project.name, zl(project.preFinancingMinor)),
        severity: "warning",
      });
    }
  }
  for (const alert of (input.operatorAlerts ?? []).slice(0, 3)) {
    items.push({
      text: phraseFor(input.language ?? "pl", "[OPERATOR] Zadanie wewnętrzne „{0}” {1}{2} Sprawdź kolejkę na ekranie OPERATOR.", alert.kind, alert.status === "failed" ? phraseFor(input.language ?? "pl", "nie powiodło się po wszystkich próbach (dead-letter)") : phraseFor(input.language ?? "pl", "jest zablokowane"), alert.error ? `: ${alert.error}` : ""),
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
      text: translatePhrase(input.language ?? "pl", input.backupAlert.text),
      severity: input.backupAlert.severity,
    });
  }
  for (const deadline of (input.legalDeadlines ?? []).slice(0, 3)) {
    items.push({
      text: phraseFor(input.language ?? "pl", "[LEGAL] {0} — termin {1}{2}. Informacja compliance, nie porada prawna; szczegóły na ekranie SCOUT i LEGAL.", translatePhrase(input.language ?? "pl", deadline.title), formatDateFor(input.language ?? "pl", deadline.dueDate), deadline.status === "overdue" ? phraseFor(input.language ?? "pl", "(przeterminowany)") : ""),
      severity: deadline.status === "overdue" ? "critical" : "warning",
    });
  }
  if (input.annualTaxReadiness && input.annualTaxReadiness.status !== "filed") {
    const at = input.annualTaxReadiness;
    items.push({
      text:
        input.language === "en"
          ? `[TAX] Annual return ${at.form.toUpperCase()} for ${at.year}: ${at.status}, filing deadline ${at.deadline}. Signing and e-Deklaracje filing happen outside SALDO.`
          : `[TAX] Deklaracja roczna ${at.form.toUpperCase()} za ${at.year}: ${at.status}, termin złożenia ${at.deadline}. Podpis i wysyłka e-Deklaracji odbywają się poza SALDO.`,
      severity: at.status === "missing" ? "warning" : "info",
    });
  }
  if (input.statementReadiness && input.statementReadiness.status !== "filed") {
    const st = input.statementReadiness;
    items.push({
      text:
        input.language === "en"
          ? `[ACCOUNTANT] Financial statement for ${st.year}: ${st.status ?? "no draft"}, preparation deadline ${st.prepareDue}, ${st.blockers} blocking control(s). Signing and KRS filing happen outside SALDO.`
          : `[ACCOUNTANT] Sprawozdanie finansowe za ${st.year}: ${st.status ?? "brak szkicu"}, termin sporządzenia ${st.prepareDue}, kontroli blokujących: ${st.blockers}. Podpis i złożenie do KRS odbywają się poza SALDO.`,
      severity: st.blockers > 0 ? "warning" : "info",
    });
  }
  const { integrations } = input.twin;
  if (!integrations.ksefConnected) {
    items.push({ text: phraseFor(input.language ?? "pl", "KSeF nie jest połączony — faktury zakupowe nie pobierają się automatycznie.") });
  } else if (
    integrations.ksefLastSyncAt &&
    diffDays(integrations.ksefLastSyncAt.slice(0, 10), input.date) > 7
  ) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Ostatnia synchronizacja KSeF: {0} (ponad 7 dni temu).", formatDateFor(input.language ?? "pl", integrations.ksefLastSyncAt.slice(0, 10))),
      severity: "warning",
    });
  }
  if (integrations.bankingActiveConnections === 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Brak aktywnego połączenia bankowego — salda i transakcje pochodzą wyłącznie z importów wyciągów."),
    });
  } else if (
    integrations.bankingLastSyncAt &&
    diffDays(integrations.bankingLastSyncAt.slice(0, 10), input.date) > 7
  ) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Ostatnia synchronizacja banku: {0} (ponad 7 dni temu).", formatDateFor(input.language ?? "pl", integrations.bankingLastSyncAt.slice(0, 10))),
      severity: "warning",
    });
  }
  if (items.length === 0) {
    items.push({ text: phraseFor(input.language ?? "pl", "Nic nie wymaga uwagi na podstawie dostępnych danych.") });
  }
  return items;
}

function opportunitiesSection(input: BriefingInput): BriefingItem[] {
  const { twin } = input;
  const items: BriefingItem[] = [];
  if (twin.receivables.overdueMinor > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Przypomnienia o płatności mogą uwolnić {0} przeterminowanych należności ({1} faktur).", zl(twin.receivables.overdueMinor), twin.receivables.overdueCount),
    });
  }
  for (const cost of input.risingCosts.slice(0, 3)) {
    const growth =
      cost.previousMinor > 0
        ? Math.round(((cost.currentMinor - cost.previousMinor) / cost.previousMinor) * 100)
        : null;
    items.push({
      text: phraseFor(input.language ?? "pl", "Koszty kategorii „{0}” wzrosły w ostatnich 30 dniach do {1}{2} — sprawdź umowy i alternatywnych dostawców.", cost.category, zl(cost.currentMinor), growth !== null ? phraseFor(input.language ?? "pl", "(+{0}% względem poprzednich 30 dni)", growth) : ""),
    });
  }
  if (twin.tax.vatExcessMinor > 0) {
    items.push({
      text: phraseFor(input.language ?? "pl", "Nadwyżka VAT naliczonego {0} (szacunek Tax Engine) — do zwrotu albo przeniesienia na następny okres, decyzja po weryfikacji księgowej.", zl(twin.tax.vatExcessMinor)),
    });
  }
  if (twin.cash.freeMinor !== null && twin.flows.outflow90Minor > 0) {
    const targetBuffer = Math.round((twin.flows.outflow90Minor / 3) * 3);
    // GRANT FIREWALL: surplus is judged on free cash only.
    const surplus = twin.cash.freeMinor - targetBuffer;
    if (surplus > 0) {
      items.push({
        text: phraseFor(input.language ?? "pl", "Gotówka przekracza bufor 3 miesięcy obciążeń o {0} — rozważ lokatę, wcześniejszą spłatę zobowiązań albo inwestycję; SALDO nie dysponuje środkami samodzielnie.", zl(surplus)),
      });
    }
  }
  for (const signal of (input.scoutSignals ?? []).slice(0, 3)) {
    items.push({
      text: phraseFor(input.language ?? "pl", "[SCOUT] {0}{1}. Szczegóły i dowody na ekranie SCOUT i LEGAL.", translatePhrase(input.language ?? "pl", signal.title), signal.estimatedValueMinor !== null ? phraseFor(input.language ?? "pl", "— szacunkowa wartość okazji {0}", zl(signal.estimatedValueMinor)) : ""),
    });
  }
  if (items.length === 0) {
    items.push({
      text: twin.hasData
        ? phraseFor(input.language ?? "pl", "Brak wykrytych możliwości na podstawie dostępnych danych.")
        : phraseFor(input.language ?? "pl", "Brak danych do wykrywania możliwości."),
    });
  }
  return items;
}

function ceoPrioritiesSection(input: BriefingInput): BriefingItem[] {
  const priorities = input.ceoPriorities ?? [];
  if (priorities.length === 0) return [];
  return [
    ...priorities.map((priority) => ({
      text: `${priority.rank}. ${translatePhrase(input.language ?? "pl", priority.title)} — ${translatePhrase(input.language ?? "pl", priority.justification)}`,
    })),
    {
      text: phraseFor(input.language ?? "pl", "Pakiety decyzyjne kolektywu (opcje STRATEGIST, krytyka RED TEAM, weryfikacja GUARDIAN) czekają na decyzję człowieka na ekranie Strategia."),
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
      { id: "changes", title: en ? phraseFor(input.language ?? "pl", "What changed") : phraseFor(input.language ?? "pl", "Co się zmieniło"), items: changesSection(input) },
      { id: "future", title: en ? phraseFor(input.language ?? "pl", "What may happen") : phraseFor(input.language ?? "pl", "Co może się wydarzyć"), items: futureSection(input) },
      ...(ceoItems.length > 0
        ? [
            {
              id: "ceo-priorities" as const,
              title: en ? phraseFor(input.language ?? "pl", "CEO priorities (agent collective)") : phraseFor(input.language ?? "pl", "Priorytety CEO (kolektyw agentów)"),
              items: ceoItems,
            },
          ]
        : []),
      { id: "actions", title: en ? phraseFor(input.language ?? "pl", "Actions taken by SALDO") : phraseFor(input.language ?? "pl", "Działania wykonane przez SALDO"), items: actionsSection(input) },
      { id: "attention", title: en ? phraseFor(input.language ?? "pl", "Needs attention") : phraseFor(input.language ?? "pl", "Wymaga uwagi"), items: attentionSection(input) },
      { id: "opportunities", title: en ? phraseFor(input.language ?? "pl", "Opportunities") : phraseFor(input.language ?? "pl", "Możliwości"), items: opportunitiesSection(input) },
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
    `${formatDateFor(briefing.language ?? "pl", briefing.date)} (${briefing.timezone})`,
    "",
    `**${briefing.headline}**`,
    "",
  ];
  if (briefing.aiSummary) {
    lines.push(
      phraseFor(briefing.language ?? "pl", "## Podsumowanie AI (niezweryfikowane)"),
      "",
      briefing.aiSummary.text,
      "",
      phraseFor(briefing.language ?? "pl", "_Wygenerowane przez model AI na agregatach; liczby źródłowe są w sekcjach poniżej._"),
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
    phraseFor(briefing.language ?? "pl", "_Briefing wygenerowany deterministycznie z danych organizacji. Prognozy i kwoty podatkowe są szacunkami z jawnymi założeniami, nie deklaracjami._"),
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
    ? `<h2 style="font-size:16px;margin:24px 0 8px">${escapeHtml(phraseFor(briefing.language ?? "pl", "Podsumowanie AI (niezweryfikowane)"))}</h2><p>${escapeHtml(briefing.aiSummary.text)}</p>`
    : "";
  return `<!doctype html>
<html lang="${briefing.language ?? "pl"}"><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111827;max-width:640px;margin:0 auto;padding:24px">
<p style="letter-spacing:.3em;font-weight:700;margin:0">SALDO</p>
<h1 style="font-size:22px;margin:8px 0 4px">Daily Briefing — ${escapeHtml(briefing.organizationName)}</h1>
<p style="color:#6b7280;margin:0 0 16px">${escapeHtml(formatDateFor(briefing.language ?? "pl", briefing.date))} (${escapeHtml(briefing.timezone)})</p>
<p style="font-size:17px;line-height:1.5"><strong>${escapeHtml(briefing.headline)}</strong></p>
${ai}
${sections}
<p style="color:#6b7280;font-size:12px;margin-top:32px">${escapeHtml(phraseFor(briefing.language ?? "pl", "Briefing wygenerowany deterministycznie z danych organizacji. Prognozy i kwoty podatkowe są szacunkami z jawnymi założeniami, nie deklaracjami."))}</p>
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
