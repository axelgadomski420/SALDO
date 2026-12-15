/**
 * „Dzień w SALDO” — the deterministic day brief for the Command Center
 * (Premium Masterpiece increment, 2026-12-15).
 *
 * The brief is assembled ONLY from data the organization already has,
 * by fixed priority rules written here in code — no randomness, no
 * LLM, no scoring model. Every item carries its number, its source and
 * a link, so the user can verify it in one click. Rule order:
 *
 *   1. statutory-deadline — the nearest open STATUTORY deadline
 *      (kind = 'statutory' only; a predicted/AI deadline is never
 *      presented here, exactly as the deadline-typing rule requires),
 *   2. approval — the most important pending approval: PCAFE first
 *      (it gates execution), then the oldest waiting item,
 *   3. liquidity-risk — only when the Digital Twin base scenario
 *      actually turns negative (first negative date or a negative
 *      minimum balance); a healthy forecast produces NO item,
 *   4. overdue-receivables — only when at least one receivable is
 *      genuinely open past its due date (open principal, grosze).
 *
 * Pure function: the server feeds it rows, tests pin the rules.
 */

export type DayBriefItemKind =
  | "statutory-deadline"
  | "approval"
  | "liquidity-risk"
  | "overdue-receivables";

/** Rule rank — lower comes first; the order is a product decision. */
export const DAY_BRIEF_RULE_ORDER: readonly DayBriefItemKind[] = [
  "statutory-deadline",
  "approval",
  "liquidity-risk",
  "overdue-receivables",
];

export interface DayBriefDeadline {
  id: string;
  title: string;
  dueDate: string; // YYYY-MM-DD
  caseNumber: string;
}

export interface DayBriefApproval {
  id: string;
  source: string;
  title: string;
  state: string;
  href: string;
  createdAt: string; // ISO timestamp
}

export interface DayBriefForecast {
  startingKnown: boolean;
  firstNegativeDate: string | null;
  baseMinMinor: number | null;
  freeCashMinor: number | null;
}

export interface DayBriefInput {
  today: string; // YYYY-MM-DD
  statutoryDeadlines: readonly DayBriefDeadline[];
  approvals: readonly DayBriefApproval[];
  forecast: DayBriefForecast | null;
  overdue: { count: number; totalOpenMinor: number };
}

export interface DayBriefItem {
  kind: DayBriefItemKind;
  /** 1-based rule rank from DAY_BRIEF_RULE_ORDER. */
  ruleRank: number;
  titlePl: string;
  detailPl: string;
  /** The number behind the item, in grosze, when it is money. */
  amountMinor: number | null;
  /** YYYY-MM-DD the item is about, when it has one. */
  date: string | null;
  href: string;
  /** Where the number comes from — shown to the user verbatim. */
  sourcePl: string;
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function zl(minor: number): string {
  return new Intl.NumberFormat("pl-PL", {
    style: "currency",
    currency: "PLN",
  }).format(minor / 100);
}

/**
 * Pick the approval the day brief leads with: PCAFE operations gate
 * execution, so they outrank every other queue; within a source the
 * oldest waiting item wins (it has waited the longest).
 */
export function pickLeadApproval(
  approvals: readonly DayBriefApproval[],
): DayBriefApproval | null {
  if (approvals.length === 0) return null;
  const sorted = [...approvals].sort((a, b) => {
    const aPcafe = a.source === "pcafe" ? 0 : 1;
    const bPcafe = b.source === "pcafe" ? 0 : 1;
    if (aPcafe !== bPcafe) return aPcafe - bPcafe;
    return a.createdAt.localeCompare(b.createdAt);
  });
  return sorted[0];
}

export function buildDayBrief(input: DayBriefInput): DayBriefItem[] {
  const items: DayBriefItem[] = [];
  const rank = (kind: DayBriefItemKind) =>
    DAY_BRIEF_RULE_ORDER.indexOf(kind) + 1;

  // Rule 1 — nearest open statutory deadline.
  const deadlines = [...input.statutoryDeadlines].sort((a, b) =>
    a.dueDate.localeCompare(b.dueDate),
  );
  const nearest = deadlines[0];
  if (nearest) {
    const delta = daysBetween(input.today, nearest.dueDate);
    const when =
      delta < 0
        ? `po terminie o ${-delta} ${delta === -1 ? "dzień" : "dni"}`
        : delta === 0
          ? "dzisiaj"
          : delta === 1
            ? "jutro"
            : `za ${delta} dni`;
    items.push({
      kind: "statutory-deadline",
      ruleRank: rank("statutory-deadline"),
      titlePl: `Termin ustawowy: ${nearest.title}`,
      detailPl: `${nearest.caseNumber} · ${nearest.dueDate} (${when})`,
      amountMinor: null,
      date: nearest.dueDate,
      href: "/cases",
      sourcePl: "Terminy spraw · rodzaj: ustawowy",
    });
  }

  // Rule 2 — the lead pending approval.
  const lead = pickLeadApproval(input.approvals);
  if (lead) {
    items.push({
      kind: "approval",
      ruleRank: rank("approval"),
      titlePl:
        lead.source === "pcafe"
          ? `Akceptacja PCAFE: ${lead.title}`
          : `Oczekująca akceptacja: ${lead.title}`,
      detailPl: `Źródło kolejki: ${lead.source} · stan: ${lead.state} · oczekuje od ${lead.createdAt.slice(0, 10)}`,
      amountMinor: null,
      date: lead.createdAt.slice(0, 10),
      href: lead.href,
      sourcePl: "Kolejka zatwierdzeń Centrum dowodzenia",
    });
  }

  // Rule 3 — liquidity risk, only on a genuinely negative base scenario.
  const forecast = input.forecast;
  if (
    forecast &&
    forecast.startingKnown &&
    (forecast.firstNegativeDate !== null ||
      (forecast.baseMinMinor !== null && forecast.baseMinMinor < 0))
  ) {
    items.push({
      kind: "liquidity-risk",
      ruleRank: rank("liquidity-risk"),
      titlePl: "Ryzyko płynności w prognozie bazowej",
      detailPl:
        forecast.firstNegativeDate !== null
          ? `Pierwsze ujemne saldo: ${forecast.firstNegativeDate}${forecast.baseMinMinor !== null ? ` · najniższe saldo ${zl(forecast.baseMinMinor)}` : ""}`
          : `Najniższe saldo w horyzoncie: ${zl(forecast.baseMinMinor ?? 0)}`,
      amountMinor: forecast.baseMinMinor,
      date: forecast.firstNegativeDate,
      href: "/future",
      sourcePl: "Digital Twin · scenariusz bazowy prognozy",
    });
  }

  // Rule 4 — overdue receivables with a real open balance.
  if (input.overdue.count > 0 && input.overdue.totalOpenMinor > 0) {
    items.push({
      kind: "overdue-receivables",
      ruleRank: rank("overdue-receivables"),
      titlePl: `Przeterminowane należności: ${input.overdue.count}`,
      detailPl: `Otwarte saldo po terminie: ${zl(input.overdue.totalOpenMinor)}`,
      amountMinor: input.overdue.totalOpenMinor,
      date: null,
      href: "/collections",
      sourcePl: "Faktury sprzedaży · otwarte saldo jak w windykacji",
    });
  }

  return items.sort((a, b) => a.ruleRank - b.ruleRank);
}
