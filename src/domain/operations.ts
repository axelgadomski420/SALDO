/**
 * Operational modules closing the code-side recommendations of the
 * production gaps audit (docs/PRODUCTION_GAPS_AUDIT.md):
 *  - retention cleanup plan (categories, periods, legal-hold rule),
 *  - GDPR breach register math (72 h deadline, overdue flag),
 *  - one-click month-close checklist (derived from real counts),
 *  - weekly SALDO value report (derived from real counts),
 *  - per-profile activation checklist (derived from org state).
 * All functions are pure: services feed them real rows, they never
 * invent data — an unknown input yields an explicit "unknown" item.
 */

/* ----------------------------- retention ----------------------------- */

export interface RetentionCategory {
  readonly id: string;
  readonly labelPl: string;
  /** SQL table the cleanup deletes from. */
  readonly table: string;
  /** Rows older than this many days (by `column`) are eligible. */
  readonly column: string;
  readonly days: number;
  /**
   * Legal-hold category in legal_holds that protects this data. When
   * an active hold exists for the organization the category is
   * skipped entirely — a hold always wins over the schedule.
   */
  readonly holdCategory: string | null;
  /** Platform-wide tables have no organization column. */
  readonly platformWide?: boolean;
  /** Extra SQL predicate (static, from this registry only). */
  readonly extraWhere?: string;
}

export const RETENTION_CLEANUP_CATEGORIES: readonly RetentionCategory[] = [
  {
    id: "sessions-expired",
    labelPl: "Sesje wygasłe",
    table: "sessions",
    column: "expires_at",
    days: 0,
    holdCategory: null,
    platformWide: true,
  },
  {
    id: "auth-tokens-expired",
    labelPl: "Tokeny logowania/resetu po wygaśnięciu",
    table: "auth_tokens",
    column: "expires_at",
    days: 7,
    holdCategory: null,
    platformWide: true,
  },
  {
    id: "ai-response-cache",
    labelPl: "Cache odpowiedzi AI po wygaśnięciu",
    table: "ai_response_cache",
    column: "expires_at",
    days: 0,
    holdCategory: null,
  },
  {
    id: "job-runs",
    labelPl: "Historia przebiegów schedulera > 90 dni",
    table: "job_runs",
    column: "created_at",
    days: 90,
    holdCategory: null,
    platformWide: true,
  },
  {
    id: "notifications-read",
    labelPl: "Przeczytane powiadomienia > 180 dni",
    table: "notifications",
    column: "created_at",
    days: 180,
    holdCategory: null,
    extraWhere: "status = 'read'",
  },
  {
    id: "operator-tasks-finished",
    labelPl: "Zakończone zadania operatora > 365 dni",
    table: "operator_tasks",
    column: "finished_at",
    days: 365,
    holdCategory: "audit",
  },
];

export interface RetentionCategoryResult {
  readonly categoryId: string;
  readonly eligible: number;
  readonly deleted: number;
  readonly skippedLegalHold: boolean;
}

/* --------------------------- breach register --------------------------- */

export const BREACH_DEADLINE_MS = 72 * 60 * 60 * 1000;

export function breachDeadline(detectedAt: Date): Date {
  return new Date(detectedAt.getTime() + BREACH_DEADLINE_MS);
}

export function breachState(input: {
  status: string;
  deadlineAt: Date;
  now: Date;
}): { overdue: boolean; hoursLeft: number } {
  const closed = ["notified", "no_notification_needed", "closed"].includes(
    input.status,
  );
  const msLeft = input.deadlineAt.getTime() - input.now.getTime();
  return {
    overdue: !closed && msLeft < 0,
    hoursLeft: Math.floor(msLeft / 3_600_000),
  };
}

/* ---------------------------- month close ---------------------------- */

export interface MonthCloseInput {
  readonly periodLabel: string;
  readonly unpostedProposals: number | null;
  readonly unconfirmedExtractions: number | null;
  readonly unmatchedBankTransactions: number | null;
  readonly overdueObligations: number | null;
  readonly openCases: number | null;
  readonly periodClosed: boolean | null;
}

export interface ChecklistItem {
  readonly id: string;
  readonly labelPl: string;
  readonly done: boolean | null; // null = unknown, never presented as done
  readonly detailPl: string;
}

function countItem(
  id: string,
  labelPl: string,
  value: number | null,
  nounPl: string,
): ChecklistItem {
  if (value === null) {
    return { id, labelPl, done: null, detailPl: "Brak danych — zweryfikuj ręcznie." };
  }
  return {
    id,
    labelPl,
    done: value === 0,
    detailPl: value === 0 ? "Brak zaległości." : `${value} ${nounPl} do obsługi.`,
  };
}

export function monthCloseChecklist(input: MonthCloseInput): {
  periodLabel: string;
  items: readonly ChecklistItem[];
  readyToClose: boolean;
} {
  const items: ChecklistItem[] = [
    countItem("postings", "Dekretacje zatwierdzone", input.unpostedProposals, "propozycji dekretacji"),
    countItem("extractions", "Ekstrakcje dokumentów potwierdzone", input.unconfirmedExtractions, "ekstrakcji do potwierdzenia"),
    countItem("bank", "Transakcje bankowe dopasowane", input.unmatchedBankTransactions, "transakcji bez dopasowania"),
    countItem("obligations", "Zobowiązania podatkowe bez zaległości", input.overdueObligations, "zaległych zobowiązań"),
    countItem("cases", "Sprawy urzędowe przejrzane", input.openCases, "otwartych spraw"),
    {
      id: "period",
      labelPl: "Okres księgowy zamknięty",
      done: input.periodClosed,
      detailPl:
        input.periodClosed === null
          ? "Brak danych — zweryfikuj ręcznie."
          : input.periodClosed
            ? "Okres zamknięty."
            : "Zamknij okres po pozytywnej weryfikacji powyższych punktów.",
    },
  ];
  return {
    periodLabel: input.periodLabel,
    items,
    readyToClose: items.every((item) => item.done === true),
  };
}

/* ------------------------- weekly value report ------------------------- */

export interface WeeklyValueInput {
  readonly weekStart: string;
  readonly tasksCompleted: number;
  readonly findingsNew: number;
  readonly findingsResolved: number;
  readonly documentsProcessed: number;
  /** Null when the organization has no stored deadline outcomes for the week — the headline then omits deadlines instead of inventing 0/0. */
  readonly deadlinesMet: number | null;
  readonly deadlinesMissed: number | null;
  readonly aiCalls: number;
  readonly aiCostMicroUsd: number;
}

export interface WeeklyValueReport extends WeeklyValueInput {
  readonly headlinePl: string;
}

export function weeklyValueReport(input: WeeklyValueInput): WeeklyValueReport {
  const deadlinesPart =
    input.deadlinesMet !== null && input.deadlinesMissed !== null
      ? `, terminy: ${input.deadlinesMet} dotrzymanych / ${input.deadlinesMissed} przekroczonych`
      : "";
  const headlinePl =
    `W tygodniu od ${input.weekStart}: ${input.tasksCompleted} zadań operatora zakończonych, ` +
    `${input.documentsProcessed} dokumentów przetworzonych, ` +
    `${input.findingsResolved} ustaleń agentów rozwiązanych${deadlinesPart}.`;
  return { ...input, headlinePl };
}

/** Monday (ISO week start) of the week containing `date`, in UTC. */
export function isoWeekStart(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - (dow - 1));
  return d.toISOString().slice(0, 10);
}

/* ------------------------- activation checklist ------------------------- */

export type ProfileKind = "PRIVATE" | "JDG" | "COMPANY" | "FOUNDATION";

export interface ActivationState {
  readonly hasCounterparty: boolean;
  readonly hasDocument: boolean;
  readonly hasBankConnection: boolean;
  readonly billingActive: boolean;
  readonly hasTeamMember: boolean;
  readonly hasContract: boolean;
  readonly hasGrantProject: boolean;
}

export function activationChecklist(
  profile: ProfileKind,
  state: ActivationState,
): { profile: ProfileKind; items: readonly ChecklistItem[]; percent: number } {
  const item = (
    id: string,
    labelPl: string,
    done: boolean,
  ): ChecklistItem => ({
    id,
    labelPl,
    done,
    detailPl: done ? "Wykonane." : "Do wykonania.",
  });
  const common: ChecklistItem[] = [
    item("billing", "Aktywna subskrypcja PRO", state.billingActive),
    item("document", "Pierwszy dokument wgrany", state.hasDocument),
    item("bank", "Połączenie bankowe lub import wyciągu", state.hasBankConnection),
  ];
  const specific: Record<ProfileKind, ChecklistItem[]> = {
    PRIVATE: [
      item("counterparty", "Pierwszy kontrahent lub pracodawca (PIT-11)", state.hasCounterparty),
      item("household", "Budżet domowy: pierwsza kategoria wydatków", state.hasDocument),
    ],
    JDG: [
      item("counterparty", "Pierwszy kontrahent z weryfikacją NIP", state.hasCounterparty),
      item("contract", "Pierwsza umowa lub oferta", state.hasContract),
    ],
    COMPANY: [
      item("team", "Zaproszony co najmniej jeden członek zespołu", state.hasTeamMember),
      item("contract", "Pierwsza umowa w rejestrze", state.hasContract),
      item("counterparty", "Pierwszy kontrahent z weryfikacją NIP", state.hasCounterparty),
    ],
    FOUNDATION: [
      item("grant", "Pierwszy projekt grantowy za Grant Firewall", state.hasGrantProject),
      item("team", "Zaproszony co najmniej jeden członek zespołu", state.hasTeamMember),
      item("counterparty", "Pierwszy kontrahent lub darczyńca", state.hasCounterparty),
    ],
  };
  const items = [...common, ...specific[profile]];
  const doneCount = items.filter((i) => i.done).length;
  return {
    profile,
    items,
    percent: Math.round((doneCount / items.length) * 100),
  };
}
