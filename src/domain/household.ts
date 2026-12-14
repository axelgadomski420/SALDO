/**
 * SALDO HOUSEHOLD — budżet domowy profilu PRIVATE.
 *
 * Deterministic, grosz-exact (integer minor units). Data comes only
 * from the user's real sources: manual entries (optionally with a
 * document as evidence) and bank transactions imported through the
 * existing banking pipeline (AIS / MT940 / CSV). Nothing is invented:
 * a category without data reports zero actuals and the analysis says
 * so; the emergency fund reports months only when average monthly
 * expenses are known from real entries.
 */

export const HOUSEHOLD_CATEGORIES = [
  "income",
  "housing",
  "utilities",
  "food",
  "transport",
  "health",
  "children",
  "entertainment",
  "subscriptions",
  "installments",
  "savings",
  "other",
] as const;
export type HouseholdCategory = (typeof HOUSEHOLD_CATEGORIES)[number];

export const HOUSEHOLD_CATEGORY_LABELS_PL: Record<HouseholdCategory, string> = {
  income: "Dochody",
  housing: "Mieszkanie",
  utilities: "Media",
  food: "Żywność",
  transport: "Transport",
  health: "Zdrowie",
  children: "Dzieci",
  entertainment: "Rozrywka",
  subscriptions: "Subskrypcje",
  installments: "Raty",
  savings: "Oszczędności",
  other: "Inne",
};

/** Categories treated as fixed (recurring, hard to cut within a month). */
export const FIXED_CATEGORIES: ReadonlySet<HouseholdCategory> = new Set([
  "housing",
  "utilities",
  "subscriptions",
  "installments",
]);

export type HouseholdEntryKind = "income" | "expense";
export type HouseholdRecurrence = "monthly" | "quarterly" | "yearly";

export interface HouseholdPlanLine {
  readonly category: HouseholdCategory;
  readonly plannedMinor: number;
}

export interface HouseholdEntryInput {
  readonly kind: HouseholdEntryKind;
  readonly category: HouseholdCategory;
  readonly amountMinor: number; // always positive
  readonly entryDate: string; // YYYY-MM-DD
  readonly title: string;
}

export interface CategoryBudget {
  readonly category: HouseholdCategory;
  readonly labelPl: string;
  readonly plannedMinor: number;
  readonly actualMinor: number;
  /** actual - planned; positive means over plan for expenses. */
  readonly varianceMinor: number;
  /** actual/planned in percent, null when no plan. */
  readonly usedPercent: number | null;
  readonly fixed: boolean;
}

export interface HouseholdBudgetSummary {
  readonly month: string; // YYYY-MM
  readonly incomePlannedMinor: number;
  readonly incomeActualMinor: number;
  readonly expensePlannedMinor: number;
  readonly expenseActualMinor: number;
  readonly balanceActualMinor: number;
  readonly categories: readonly CategoryBudget[];
  /** (income - expenses) / income in percent; null without income. */
  readonly savingsRatePercent: number | null;
  readonly fixedExpenseMinor: number;
  readonly variableExpenseMinor: number;
  readonly fixedSharePercent: number | null;
}

/** Plan vs actual per category, grosz-exact. Income is its own line. */
export function summarizeBudget(
  month: string,
  plan: readonly HouseholdPlanLine[],
  entries: readonly HouseholdEntryInput[],
): HouseholdBudgetSummary {
  const planned = new Map<HouseholdCategory, number>();
  for (const line of plan) {
    planned.set(line.category, (planned.get(line.category) ?? 0) + line.plannedMinor);
  }
  const actual = new Map<HouseholdCategory, number>();
  for (const entry of entries) {
    if (!entry.entryDate.startsWith(month)) continue;
    const category = entry.kind === "income" ? "income" : entry.category;
    actual.set(category, (actual.get(category) ?? 0) + entry.amountMinor);
  }
  const categories: CategoryBudget[] = HOUSEHOLD_CATEGORIES.map((category) => {
    const plannedMinor = planned.get(category) ?? 0;
    const actualMinor = actual.get(category) ?? 0;
    return {
      category,
      labelPl: HOUSEHOLD_CATEGORY_LABELS_PL[category],
      plannedMinor,
      actualMinor,
      varianceMinor: actualMinor - plannedMinor,
      usedPercent:
        plannedMinor > 0 ? Math.round((actualMinor / plannedMinor) * 1000) / 10 : null,
      fixed: FIXED_CATEGORIES.has(category),
    };
  });
  const incomePlannedMinor = planned.get("income") ?? 0;
  const incomeActualMinor = actual.get("income") ?? 0;
  let expensePlannedMinor = 0;
  let expenseActualMinor = 0;
  let fixedExpenseMinor = 0;
  for (const line of categories) {
    if (line.category === "income") continue;
    expensePlannedMinor += line.plannedMinor;
    expenseActualMinor += line.actualMinor;
    if (line.fixed) fixedExpenseMinor += line.actualMinor;
  }
  const variableExpenseMinor = expenseActualMinor - fixedExpenseMinor;
  return {
    month,
    incomePlannedMinor,
    incomeActualMinor,
    expensePlannedMinor,
    expenseActualMinor,
    balanceActualMinor: incomeActualMinor - expenseActualMinor,
    categories,
    savingsRatePercent:
      incomeActualMinor > 0
        ? Math.round(
            ((incomeActualMinor - expenseActualMinor) / incomeActualMinor) * 1000,
          ) / 10
        : null,
    fixedExpenseMinor,
    variableExpenseMinor,
    fixedSharePercent:
      expenseActualMinor > 0
        ? Math.round((fixedExpenseMinor / expenseActualMinor) * 1000) / 10
        : null,
  };
}

export interface HouseholdBillInput {
  readonly id: string;
  readonly title: string;
  readonly payee: string | null;
  readonly category: HouseholdCategory;
  readonly amountMinor: number;
  readonly nextDueDate: string;
  readonly recurrence: HouseholdRecurrence;
  readonly active: boolean;
}

export function normalizeHouseholdKey(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Duplicate bill detection: same normalized title/payee, same amount
 * and same due date (or same due day within the recurrence) among
 * active bills. Returns the conflicting bill id or null.
 */
export function findDuplicateBill(
  candidate: {
    title: string;
    payee: string | null;
    amountMinor: number;
    nextDueDate: string;
    recurrence: HouseholdRecurrence;
  },
  existing: readonly HouseholdBillInput[],
): string | null {
  const titleKey = normalizeHouseholdKey(candidate.title);
  const payeeKey = candidate.payee ? normalizeHouseholdKey(candidate.payee) : "";
  for (const bill of existing) {
    if (!bill.active) continue;
    if (bill.amountMinor !== candidate.amountMinor) continue;
    if (bill.recurrence !== candidate.recurrence) continue;
    const sameTitle = normalizeHouseholdKey(bill.title) === titleKey;
    const samePayee =
      payeeKey !== "" &&
      bill.payee !== null &&
      normalizeHouseholdKey(bill.payee) === payeeKey;
    if (!sameTitle && !samePayee) continue;
    if (bill.nextDueDate === candidate.nextDueDate) return bill.id;
    // Same due day-of-month for monthly bills is the same obligation
    // even when the next occurrence was already rolled forward.
    if (
      candidate.recurrence === "monthly" &&
      bill.nextDueDate.slice(8, 10) === candidate.nextDueDate.slice(8, 10)
    ) {
      return bill.id;
    }
  }
  return null;
}

/** Next due date after paying a recurring bill (calendar arithmetic). */
export function rollDueDate(dueDate: string, recurrence: HouseholdRecurrence): string {
  const [year, month, day] = dueDate.split("-").map(Number);
  const addMonths = recurrence === "monthly" ? 1 : recurrence === "quarterly" ? 3 : 12;
  const total = year * 12 + (month - 1) + addMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const nextDay = Math.min(day, lastDay);
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
}

export interface HouseholdSubscriptionInput {
  readonly id: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly period: "monthly" | "yearly";
  readonly previousAmountMinor: number | null;
  readonly nextRenewalDate: string;
  readonly status: "active" | "cancelled";
}

export function subscriptionYearlyCostMinor(
  subscription: Pick<HouseholdSubscriptionInput, "amountMinor" | "period">,
): number {
  return subscription.period === "monthly"
    ? subscription.amountMinor * 12
    : subscription.amountMinor;
}

export interface SubscriptionAlert {
  readonly subscriptionId: string;
  readonly name: string;
  readonly kind: "renewal-soon" | "price-increase";
  readonly detailPl: string;
  readonly yearlyCostMinor: number;
}

function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export function subscriptionAlerts(
  subscriptions: readonly HouseholdSubscriptionInput[],
  asOf: string,
  renewalWindowDays = 14,
): SubscriptionAlert[] {
  const alerts: SubscriptionAlert[] = [];
  for (const sub of subscriptions) {
    if (sub.status !== "active") continue;
    const yearly = subscriptionYearlyCostMinor(sub);
    const days = daysBetween(asOf, sub.nextRenewalDate);
    if (days >= 0 && days <= renewalWindowDays) {
      alerts.push({
        subscriptionId: sub.id,
        name: sub.name,
        kind: "renewal-soon",
        detailPl: `Odnowienie ${sub.nextRenewalDate} (za ${days} dni), koszt roczny ${(yearly / 100).toFixed(2)} zł.`,
        yearlyCostMinor: yearly,
      });
    }
    if (
      sub.previousAmountMinor !== null &&
      sub.amountMinor > sub.previousAmountMinor
    ) {
      const increase = sub.amountMinor - sub.previousAmountMinor;
      alerts.push({
        subscriptionId: sub.id,
        name: sub.name,
        kind: "price-increase",
        detailPl: `Podwyżka z ${(sub.previousAmountMinor / 100).toFixed(2)} zł do ${(sub.amountMinor / 100).toFixed(2)} zł (+${(increase / 100).toFixed(2)} zł), koszt roczny ${(yearly / 100).toFixed(2)} zł.`,
        yearlyCostMinor: yearly,
      });
    }
  }
  return alerts;
}

export interface SubscriptionSaving {
  readonly kind: "duplicate-name" | "duplicate-amount";
  readonly name: string;
  readonly subscriptionIds: readonly string[];
  /** Yearly cost of the redundant copies (all but the first). */
  readonly potentialYearlySavingMinor: number;
  readonly detailPl: string;
}

/**
 * Savings finder (innovation, production-gaps audit 2026-12-14):
 * active subscriptions that look like the same service paid twice —
 * same normalized name, or same amount and period under different
 * names (a classic double charge after a provider rename). SALDO
 * never cancels anything: it reports the redundant yearly cost with
 * evidence and the user decides.
 */
export function subscriptionSavings(
  subscriptions: readonly HouseholdSubscriptionInput[],
): SubscriptionSaving[] {
  const active = subscriptions.filter((sub) => sub.status === "active");
  const savings: SubscriptionSaving[] = [];
  const claimed = new Set<string>();
  const byName = new Map<string, HouseholdSubscriptionInput[]>();
  for (const sub of active) {
    const key = normalizeHouseholdKey(sub.name);
    byName.set(key, [...(byName.get(key) ?? []), sub]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const redundant = group.slice(1);
    const saving = redundant.reduce(
      (sum, sub) => sum + subscriptionYearlyCostMinor(sub),
      0,
    );
    for (const sub of group) claimed.add(sub.id);
    savings.push({
      kind: "duplicate-name",
      name: group[0].name,
      subscriptionIds: group.map((sub) => sub.id),
      potentialYearlySavingMinor: saving,
      detailPl: `Subskrypcja „${group[0].name}” występuje ${group.length} razy wśród aktywnych; nadmiarowe kopie kosztują ${(saving / 100).toFixed(2)} zł rocznie.`,
    });
  }
  const byAmount = new Map<string, HouseholdSubscriptionInput[]>();
  for (const sub of active) {
    if (claimed.has(sub.id)) continue;
    const key = `${sub.amountMinor}:${sub.period}`;
    byAmount.set(key, [...(byAmount.get(key) ?? []), sub]);
  }
  for (const group of byAmount.values()) {
    if (group.length < 2) continue;
    const redundant = group.slice(1);
    const saving = redundant.reduce(
      (sum, sub) => sum + subscriptionYearlyCostMinor(sub),
      0,
    );
    savings.push({
      kind: "duplicate-amount",
      name: group.map((sub) => sub.name).join(" / "),
      subscriptionIds: group.map((sub) => sub.id),
      potentialYearlySavingMinor: saving,
      detailPl: `Subskrypcje ${group.map((sub) => `„${sub.name}”`).join(" i ")} mają tę samą kwotę i okres — możliwa podwójna opłata za tę samą usługę; potencjalna oszczędność ${(saving / 100).toFixed(2)} zł rocznie.`,
    });
  }
  return savings;
}

export interface HouseholdGoalInput {
  readonly id: string;
  readonly name: string;
  readonly kind: "savings" | "emergency";
  readonly targetMinor: number;
  readonly currentMinor: number;
  readonly deadline: string | null;
}

export interface GoalProgress {
  readonly goalId: string;
  readonly name: string;
  readonly kind: "savings" | "emergency";
  readonly targetMinor: number;
  readonly currentMinor: number;
  readonly remainingMinor: number;
  readonly percent: number;
  /** Monthly amount needed to hit the deadline; null without deadline. */
  readonly monthlyNeededMinor: number | null;
}

export function goalProgress(goal: HouseholdGoalInput, asOf: string): GoalProgress {
  const remainingMinor = Math.max(0, goal.targetMinor - goal.currentMinor);
  let monthlyNeededMinor: number | null = null;
  if (goal.deadline && remainingMinor > 0) {
    const days = daysBetween(asOf, goal.deadline);
    const months = Math.max(1, Math.ceil(days / 30));
    monthlyNeededMinor = Math.ceil(remainingMinor / months);
  } else if (remainingMinor === 0) {
    monthlyNeededMinor = 0;
  }
  return {
    goalId: goal.id,
    name: goal.name,
    kind: goal.kind,
    targetMinor: goal.targetMinor,
    currentMinor: goal.currentMinor,
    remainingMinor,
    percent:
      goal.targetMinor > 0
        ? Math.min(100, Math.round((goal.currentMinor / goal.targetMinor) * 1000) / 10)
        : 0,
    monthlyNeededMinor,
  };
}

/**
 * Emergency fund coverage in months of expenses. Average monthly
 * expenses come from real entries of complete months; without them
 * the result is null — SALDO never guesses household spending.
 */
export function emergencyFundMonths(
  fundMinor: number,
  monthlyExpenseTotalsMinor: readonly number[],
): number | null {
  const positive = monthlyExpenseTotalsMinor.filter((value) => value > 0);
  if (positive.length === 0) return null;
  const average = positive.reduce((sum, value) => sum + value, 0) / positive.length;
  if (average <= 0) return null;
  return Math.round((fundMinor / average) * 10) / 10;
}

export interface HouseholdAnomaly {
  readonly category: HouseholdCategory;
  readonly labelPl: string;
  readonly currentMinor: number;
  readonly averageMinor: number;
  readonly detailPl: string;
}

/**
 * Expense anomaly: current month category spending at least 50% and
 * at least 100 zł above the average of previous complete months.
 */
export function expenseAnomalies(
  current: readonly HouseholdEntryInput[],
  previousMonths: readonly (readonly HouseholdEntryInput[])[],
  month: string,
): HouseholdAnomaly[] {
  if (previousMonths.length === 0) return [];
  const anomalies: HouseholdAnomaly[] = [];
  for (const category of HOUSEHOLD_CATEGORIES) {
    if (category === "income") continue;
    const currentMinor = current
      .filter(
        (entry) =>
          entry.kind === "expense" &&
          entry.category === category &&
          entry.entryDate.startsWith(month),
      )
      .reduce((sum, entry) => sum + entry.amountMinor, 0);
    const previousTotals = previousMonths.map((entries) =>
      entries
        .filter((entry) => entry.kind === "expense" && entry.category === category)
        .reduce((sum, entry) => sum + entry.amountMinor, 0),
    );
    const averageMinor = Math.round(
      previousTotals.reduce((sum, value) => sum + value, 0) / previousTotals.length,
    );
    if (averageMinor <= 0) continue;
    if (currentMinor > averageMinor * 1.5 && currentMinor - averageMinor > 100_00) {
      anomalies.push({
        category,
        labelPl: HOUSEHOLD_CATEGORY_LABELS_PL[category],
        currentMinor,
        averageMinor,
        detailPl: `Wydatki ${HOUSEHOLD_CATEGORY_LABELS_PL[category]} ${(currentMinor / 100).toFixed(2)} zł wobec średniej ${(averageMinor / 100).toFixed(2)} zł z poprzednich miesięcy.`,
      });
    }
  }
  return anomalies;
}

export interface HouseholdRecommendation {
  readonly code: string;
  readonly titlePl: string;
  readonly detailPl: string;
  readonly evidencePl: string;
}

/** Deterministic recommendations, each with its numeric evidence. */
export function householdRecommendations(input: {
  summary: HouseholdBudgetSummary;
  alerts: readonly SubscriptionAlert[];
  anomalies: readonly HouseholdAnomaly[];
  emergencyMonths: number | null;
  goals: readonly GoalProgress[];
  subscriptionsYearlyMinor: number;
  subscriptionSavings?: readonly SubscriptionSaving[];
}): HouseholdRecommendation[] {
  const recommendations: HouseholdRecommendation[] = [];
  const { summary } = input;
  if (summary.incomeActualMinor > 0 && summary.balanceActualMinor < 0) {
    recommendations.push({
      code: "negative-balance",
      titlePl: "Wydatki przekraczają dochody w tym miesiącu",
      detailPl: "Ogranicz wydatki zmienne albo przesuń płatności, aby zamknąć miesiąc bez deficytu.",
      evidencePl: `Dochody ${(summary.incomeActualMinor / 100).toFixed(2)} zł, wydatki ${(summary.expenseActualMinor / 100).toFixed(2)} zł, saldo ${(summary.balanceActualMinor / 100).toFixed(2)} zł.`,
    });
  }
  if (
    summary.savingsRatePercent !== null &&
    summary.savingsRatePercent >= 0 &&
    summary.savingsRatePercent < 10 &&
    summary.incomeActualMinor > 0
  ) {
    recommendations.push({
      code: "low-savings-rate",
      titlePl: "Niska stopa oszczędzania",
      detailPl: "Rozważ automatyczny przelew na cel oszczędnościowy zaraz po wpływie dochodu.",
      evidencePl: `Stopa oszczędzania ${summary.savingsRatePercent}% przy dochodach ${(summary.incomeActualMinor / 100).toFixed(2)} zł.`,
    });
  }
  for (const line of summary.categories) {
    if (line.category === "income" || line.plannedMinor <= 0) continue;
    if (line.actualMinor > line.plannedMinor * 1.2 && line.varianceMinor > 50_00) {
      recommendations.push({
        code: `over-plan-${line.category}`,
        titlePl: `Kategoria ${line.labelPl} przekracza plan`,
        detailPl: "Sprawdź największe wydatki kategorii albo skoryguj plan, jeśli wzrost jest trwały.",
        evidencePl: `Plan ${(line.plannedMinor / 100).toFixed(2)} zł, wykonanie ${(line.actualMinor / 100).toFixed(2)} zł (${line.usedPercent}%).`,
      });
    }
  }
  if (input.emergencyMonths !== null && input.emergencyMonths < 3) {
    recommendations.push({
      code: "emergency-fund-low",
      titlePl: "Fundusz awaryjny poniżej 3 miesięcy wydatków",
      detailPl: "Buduj fundusz awaryjny przed dodatkowymi celami; docelowo 3–6 miesięcy wydatków.",
      evidencePl: `Fundusz pokrywa ${input.emergencyMonths} mies. przeciętnych wydatków.`,
    });
  }
  if (input.subscriptionsYearlyMinor > 0 && summary.incomeActualMinor > 0) {
    const share =
      Math.round(
        (input.subscriptionsYearlyMinor / 12 / summary.incomeActualMinor) * 1000,
      ) / 10;
    if (share > 5) {
      recommendations.push({
        code: "subscriptions-share",
        titlePl: "Subskrypcje pochłaniają ponad 5% dochodu",
        detailPl: "Przejrzyj rejestr subskrypcji i anuluj nieużywane przed odnowieniem.",
        evidencePl: `Koszt roczny subskrypcji ${(input.subscriptionsYearlyMinor / 100).toFixed(2)} zł, czyli ok. ${share}% miesięcznego dochodu.`,
      });
    }
  }
  for (const saving of input.subscriptionSavings ?? []) {
    recommendations.push({
      code: `subscription-saving-${saving.kind}-${saving.subscriptionIds[0]}`,
      titlePl:
        saving.kind === "duplicate-name"
          ? `Możliwa zduplikowana subskrypcja: ${saving.name}`
          : "Możliwa podwójna opłata za subskrypcję",
      detailPl: "Sprawdź u dostawcy, czy to naprawdę dwie usługi; SALDO niczego nie anuluje samodzielnie.",
      evidencePl: saving.detailPl,
    });
  }
  for (const alert of input.alerts) {
    if (alert.kind === "price-increase") {
      recommendations.push({
        code: `subscription-increase-${alert.subscriptionId}`,
        titlePl: `Podwyżka subskrypcji: ${alert.name}`,
        detailPl: "Zdecyduj przed odnowieniem, czy wyższa cena jest akceptowalna.",
        evidencePl: alert.detailPl,
      });
    }
  }
  for (const anomaly of input.anomalies) {
    recommendations.push({
      code: `anomaly-${anomaly.category}`,
      titlePl: `Anomalia wydatków: ${anomaly.labelPl}`,
      detailPl: "Sprawdź, czy wzrost jest jednorazowy; jeśli tak, nie zmieniaj planu.",
      evidencePl: anomaly.detailPl,
    });
  }
  return recommendations;
}

/**
 * Keyword categorization for bank transactions of a household.
 * Learned rules (from user corrections) are applied by the service
 * before these built-in keywords.
 */
const CATEGORY_KEYWORDS: readonly (readonly [HouseholdCategory, readonly string[]])[] = [
  ["housing", ["czynsz", "najem", "mieszkani", "wspolnota", "spoldzielnia"]],
  ["utilities", ["prad", "energia", "gaz", "woda", "internet", "telefon", "orange", "play", "plus", "t-mobile", "pge", "tauron", "enea", "innogy", "veolia"]],
  ["food", ["biedronka", "lidl", "zabka", "kaufland", "auchan", "carrefour", "netto", "dino", "spozyw", "piekarnia", "restauracja"]],
  ["transport", ["orlen", "bp ", "shell", "paliwo", "mpk", "ztm", "uber", "bolt", "pkp", "parking"]],
  ["health", ["apteka", "lekarz", "przychodnia", "medicover", "luxmed", "dentysta"]],
  ["children", ["przedszkole", "szkola", "zlobek", "dzieci"]],
  ["entertainment", ["kino", "teatr", "koncert", "steam", "playstation", "xbox"]],
  ["subscriptions", ["netflix", "spotify", "hbo", "disney", "youtube", "apple.com", "google", "amazon prime", "canal"]],
  ["installments", ["rata", "kredyt", "leasing", "pozyczka"]],
  ["savings", ["oszczednosci", "lokata", "ike", "ikze"]],
];

export function categorizeHouseholdTransaction(input: {
  counterpartyName: string | null;
  title: string;
  amountMinor: number;
}): { kind: HouseholdEntryKind; category: HouseholdCategory } {
  if (input.amountMinor > 0) return { kind: "income", category: "income" };
  const haystack = normalizeHouseholdKey(
    `${input.counterpartyName ?? ""} ${input.title}`,
  );
  for (const [category, keywords] of CATEGORY_KEYWORDS) {
    for (const keyword of keywords) {
      if (haystack.includes(normalizeHouseholdKey(keyword))) {
        return { kind: "expense", category };
      }
    }
  }
  return { kind: "expense", category: "other" };
}
