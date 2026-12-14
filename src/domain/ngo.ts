/**
 * SALDO FOUNDATION — grant projects, budget lines, cost allocations,
 * donations and the GRANT FIREWALL.
 *
 * Restricted grant money is never treated as general cash: the firewall
 * separates free cash from project-restricted cash (tranches received
 * minus grant-funded eligible costs, floored per project) and unused
 * restricted donations. All eligibility rules are deterministic and every
 * rejection carries explicit Polish reasons — SALDO never guesses whether
 * a cost is eligible.
 *
 * Money is integer grosze; dates are YYYY-MM-DD.
 */
import { diffDays } from "./twin.ts";

export type GrantProjectStatus = "draft" | "active" | "settling" | "closed";
export type FundingSource = "grant" | "own" | "donation" | "volunteer";
export type AllocationSourceType =
  | "document"
  | "journal-entry"
  | "bank-transaction"
  | "manual";

export interface GrantProjectInput {
  readonly name: string;
  readonly grantor: string;
  readonly contractNumber: string | null;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly grantAmountMinor: number;
  readonly ownContributionRequiredMinor: number;
  /** Required own contribution as basis points of total project value. */
  readonly ownContributionRequiredBps: number | null;
  /** Indirect-cost cap as basis points of direct eligible costs. */
  readonly indirectCostLimitBps: number | null;
  readonly status: GrantProjectStatus;
}

export interface GrantProject extends GrantProjectInput {
  readonly id: string;
  readonly organizationId: string;
}

export interface BudgetLineInput {
  readonly category: string;
  readonly name: string;
  readonly limitMinor: number;
  readonly isIndirect: boolean;
}

export interface BudgetLine extends BudgetLineInput {
  readonly id: string;
  readonly projectId: string;
}

export interface TrancheInput {
  readonly label: string;
  readonly plannedDate: string;
  readonly plannedAmountMinor: number;
  readonly receivedDate: string | null;
  readonly receivedAmountMinor: number | null;
}

export interface DonationInput {
  readonly donorName: string | null;
  readonly anonymous: boolean;
  readonly amountMinor: number;
  readonly donationDate: string;
  readonly purpose: string | null;
  readonly restricted: boolean;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DATE_RE.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  );
}

function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function nonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function bpsOrNull(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 10000
  ) {
    return value;
  }
  return undefined;
}

export type Validation<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

const PROJECT_STATUSES: readonly string[] = [
  "draft",
  "active",
  "settling",
  "closed",
];

export function validateProjectInput(
  input: Record<string, unknown>,
): Validation<GrantProjectInput> {
  const errors: Record<string, string> = {};
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 2) errors.name = "Podaj nazwę projektu.";
  if (name.length > 200) errors.name = "Nazwa może mieć najwyżej 200 znaków.";
  const grantor = typeof input.grantor === "string" ? input.grantor.trim() : "";
  if (grantor.length < 2) errors.grantor = "Podaj grantodawcę.";
  const contractNumber =
    typeof input.contractNumber === "string" && input.contractNumber.trim()
      ? input.contractNumber.trim()
      : null;
  if (!isDate(input.periodStart)) errors.periodStart = "Podaj datę rozpoczęcia (RRRR-MM-DD).";
  if (!isDate(input.periodEnd)) errors.periodEnd = "Podaj datę zakończenia (RRRR-MM-DD).";
  if (
    isDate(input.periodStart) &&
    isDate(input.periodEnd) &&
    input.periodEnd < input.periodStart
  ) {
    errors.periodEnd = "Data zakończenia nie może być wcześniejsza niż rozpoczęcia.";
  }
  if (!positiveInt(input.grantAmountMinor)) {
    errors.grantAmountMinor = "Wartość dotacji musi być dodatnią kwotą w groszach.";
  }
  const ownMinor = input.ownContributionRequiredMinor ?? 0;
  if (!nonNegativeInt(ownMinor)) {
    errors.ownContributionRequiredMinor =
      "Wymagany wkład własny musi być nieujemną kwotą w groszach.";
  }
  const ownBps = bpsOrNull(input.ownContributionRequiredBps);
  if (ownBps === undefined) {
    errors.ownContributionRequiredBps =
      "Wymagany wkład własny w punktach bazowych: 0–10000 (10000 = 100%).";
  }
  const indirectBps = bpsOrNull(input.indirectCostLimitBps);
  if (indirectBps === undefined) {
    errors.indirectCostLimitBps =
      "Limit kosztów pośrednich w punktach bazowych: 0–10000.";
  }
  const status =
    typeof input.status === "string" && PROJECT_STATUSES.includes(input.status)
      ? (input.status as GrantProjectStatus)
      : input.status === undefined
        ? "draft"
        : null;
  if (!status) errors.status = "Status projektu: draft, active, settling albo closed.";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      grantor,
      contractNumber,
      periodStart: input.periodStart as string,
      periodEnd: input.periodEnd as string,
      grantAmountMinor: input.grantAmountMinor as number,
      ownContributionRequiredMinor: ownMinor as number,
      ownContributionRequiredBps: ownBps ?? null,
      indirectCostLimitBps: indirectBps ?? null,
      status: status as GrantProjectStatus,
    },
  };
}

export function validateBudgetLineInput(
  input: Record<string, unknown>,
): Validation<BudgetLineInput> {
  const errors: Record<string, string> = {};
  const category = typeof input.category === "string" ? input.category.trim() : "";
  if (!category) errors.category = "Podaj kategorię budżetową.";
  if (category.length > 80) errors.category = "Kategoria może mieć najwyżej 80 znaków.";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 2) errors.name = "Podaj nazwę linii budżetowej.";
  if (!positiveInt(input.limitMinor)) {
    errors.limitMinor = "Limit linii musi być dodatnią kwotą w groszach.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      category,
      name,
      limitMinor: input.limitMinor as number,
      isIndirect: input.isIndirect === true,
    },
  };
}

export function validateTrancheInput(
  input: Record<string, unknown>,
): Validation<TrancheInput> {
  const errors: Record<string, string> = {};
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label) errors.label = "Podaj nazwę transzy.";
  if (!isDate(input.plannedDate)) errors.plannedDate = "Podaj planowaną datę transzy.";
  if (!positiveInt(input.plannedAmountMinor)) {
    errors.plannedAmountMinor = "Planowana kwota transzy musi być dodatnia (grosze).";
  }
  const receivedDate = input.receivedDate ?? null;
  if (receivedDate !== null && !isDate(receivedDate)) {
    errors.receivedDate = "Data otrzymania transzy musi być datą RRRR-MM-DD.";
  }
  const receivedAmount = input.receivedAmountMinor ?? null;
  if (receivedAmount !== null && !positiveInt(receivedAmount)) {
    errors.receivedAmountMinor = "Otrzymana kwota transzy musi być dodatnia (grosze).";
  }
  if ((receivedDate === null) !== (receivedAmount === null)) {
    errors.receivedDate =
      "Otrzymana transza wymaga jednocześnie daty i kwoty otrzymania.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      label,
      plannedDate: input.plannedDate as string,
      plannedAmountMinor: input.plannedAmountMinor as number,
      receivedDate: receivedDate as string | null,
      receivedAmountMinor: receivedAmount as number | null,
    },
  };
}

export function validateDonationInput(
  input: Record<string, unknown>,
): Validation<DonationInput> {
  const errors: Record<string, string> = {};
  const anonymous = input.anonymous === true;
  const donorName =
    typeof input.donorName === "string" && input.donorName.trim()
      ? input.donorName.trim()
      : null;
  if (!anonymous && !donorName) {
    errors.donorName = "Podaj darczyńcę albo oznacz darowiznę jako anonimową.";
  }
  if (!positiveInt(input.amountMinor)) {
    errors.amountMinor = "Kwota darowizny musi być dodatnia (grosze).";
  }
  if (!isDate(input.donationDate)) errors.donationDate = "Podaj datę darowizny.";
  const purpose =
    typeof input.purpose === "string" && input.purpose.trim()
      ? input.purpose.trim()
      : null;
  const restricted = input.restricted === true;
  if (restricted && !purpose) {
    errors.purpose = "Darowizna celowa wymaga opisu przeznaczenia.";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      donorName: anonymous ? null : donorName,
      anonymous,
      amountMinor: input.amountMinor as number,
      donationDate: input.donationDate as string,
      purpose,
      restricted,
    },
  };
}

/**
 * Required own contribution in grosze. An explicit amount and a percent
 * of total project value may both be set; the higher requirement wins.
 * Percent p of total (grant + own) means own = grant * p / (1 - p).
 */
export function requiredOwnContributionMinor(project: {
  grantAmountMinor: number;
  ownContributionRequiredMinor: number;
  ownContributionRequiredBps: number | null;
}): number {
  let required = project.ownContributionRequiredMinor;
  const bps = project.ownContributionRequiredBps;
  if (bps !== null && bps > 0 && bps < 10000) {
    const fromPercent = Math.ceil(
      (project.grantAmountMinor * bps) / (10000 - bps),
    );
    required = Math.max(required, fromPercent);
  }
  return required;
}

export interface AllocationCheckInput {
  readonly project: Pick<
    GrantProjectInput,
    "periodStart" | "periodEnd" | "status" | "indirectCostLimitBps"
  >;
  readonly budgetLine: Pick<BudgetLineInput, "category" | "limitMinor" | "isIndirect">;
  /** Already eligible-allocated to this budget line, grosze. */
  readonly lineUsedMinor: number;
  /** Eligible direct costs allocated to the project so far, grosze. */
  readonly directAllocatedMinor: number;
  /** Eligible indirect costs allocated so far, grosze. */
  readonly indirectAllocatedMinor: number;
  readonly allocatedMinor: number;
  /** Full amount of the source document/entry/transaction, grosze. */
  readonly sourceAmountMinor: number;
  /** Already eligible-allocated from this source (all projects), grosze. */
  readonly sourceAlreadyAllocatedMinor: number;
  readonly costDate: string;
  /** Source confirmed: extracted purchase data, posted entry, bank tx. */
  readonly sourceConfirmed: boolean;
  /** Category declared by the user for this cost, if any. */
  readonly declaredCategory: string | null;
  readonly fundingSource: FundingSource;
  readonly sourceType: AllocationSourceType;
}

export interface AllocationCheck {
  readonly eligible: boolean;
  /** Blocking reasons (Polish). Empty when eligible. */
  readonly reasons: readonly string[];
  /** Non-blocking warnings (Polish). */
  readonly warnings: readonly string[];
}

/**
 * Deterministic eligibility rules. A cost is eligible only when it falls
 * inside the project period, the source is confirmed, the allocated part
 * fits both the source amount and the budget line limit, and the declared
 * category matches the budget line. Exceeding a budget line blocks the
 * allocation — grant budgets are hard limits, not suggestions.
 */
export function checkAllocation(input: AllocationCheckInput): AllocationCheck {
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (input.project.status === "closed") {
    reasons.push("Projekt jest zamknięty — alokacja kosztów jest zablokowana.");
  }
  if (input.costDate < input.project.periodStart) {
    reasons.push(
      `Data kosztu ${input.costDate} jest przed okresem realizacji projektu (${input.project.periodStart} – ${input.project.periodEnd}).`,
    );
  }
  if (input.costDate > input.project.periodEnd) {
    reasons.push(
      `Data kosztu ${input.costDate} jest po okresie realizacji projektu (${input.project.periodStart} – ${input.project.periodEnd}) — koszt niekwalifikowalny.`,
    );
  }
  if (!input.sourceConfirmed) {
    reasons.push(
      "Źródło kosztu nie jest potwierdzone (brak potwierdzonej ekstrakcji dokumentu albo wpis nie jest zaksięgowany).",
    );
  }
  if (!positiveInt(input.allocatedMinor)) {
    reasons.push("Kwota alokacji musi być dodatnią kwotą w groszach.");
  }
  if (input.allocatedMinor > input.sourceAmountMinor) {
    reasons.push("Kwota alokacji przekracza kwotę dokumentu źródłowego.");
  }
  if (
    input.sourceAlreadyAllocatedMinor + input.allocatedMinor >
    input.sourceAmountMinor
  ) {
    reasons.push(
      "Suma alokacji tego dokumentu przekroczyłaby 100% jego kwoty.",
    );
  }
  if (input.lineUsedMinor + input.allocatedMinor > input.budgetLine.limitMinor) {
    reasons.push(
      "Alokacja przekracza limit linii budżetowej — zwiększ limit aneksem albo wybierz inną linię.",
    );
  }
  if (
    input.declaredCategory !== null &&
    input.declaredCategory.trim().toLowerCase() !==
      input.budgetLine.category.trim().toLowerCase()
  ) {
    reasons.push(
      `Kategoria kosztu „${input.declaredCategory}” nie odpowiada kategorii linii budżetowej „${input.budgetLine.category}”.`,
    );
  }
  if (input.fundingSource === "volunteer" && input.sourceType !== "manual") {
    reasons.push(
      "Wkład wolontariatu jest niepieniężny i wymaga ręcznej wyceny (źródło manual), nie dokumentu kosztowego.",
    );
  }
  if (input.sourceType === "manual" && input.fundingSource !== "volunteer") {
    reasons.push(
      "Ręczne źródło kosztu jest zarezerwowane dla wyceny wolontariatu; koszty pieniężne wymagają dokumentu, wpisu albo transakcji.",
    );
  }

  const indirectLimitBps = input.project.indirectCostLimitBps;
  if (input.budgetLine.isIndirect && indirectLimitBps !== null) {
    const projectedIndirect =
      input.indirectAllocatedMinor + input.allocatedMinor;
    const cap = Math.floor(
      (input.directAllocatedMinor * indirectLimitBps) / 10000,
    );
    if (projectedIndirect > cap) {
      warnings.push(
        `Koszty pośrednie po tej alokacji (${projectedIndirect} gr) przekraczają limit ${indirectLimitBps / 100}% kosztów bezpośrednich (${cap} gr) — nadwyżka może zostać uznana za niekwalifikowalną.`,
      );
    }
  }
  const lineUsageAfter =
    input.budgetLine.limitMinor > 0
      ? (input.lineUsedMinor + input.allocatedMinor) /
        input.budgetLine.limitMinor
      : 0;
  if (lineUsageAfter > 0.9 && lineUsageAfter <= 1) {
    warnings.push(
      `Linia budżetowa będzie wykorzystana w ${Math.round(lineUsageAfter * 100)}%.`,
    );
  }

  return { eligible: reasons.length === 0, reasons, warnings };
}

export interface ProjectAllocationSummaryInput {
  readonly budgetLineId: string;
  readonly allocatedMinor: number;
  readonly fundingSource: FundingSource;
  readonly eligible: boolean;
}

export interface ProjectSummary {
  readonly budgetTotalMinor: number;
  readonly allocatedMinor: number;
  readonly grantAllocatedMinor: number;
  readonly ownAllocatedMinor: number;
  readonly ownBySource: Readonly<Record<FundingSource, number>>;
  readonly requiredOwnMinor: number;
  /** Own contribution still missing versus the requirement, grosze. */
  readonly ownMissingMinor: number;
  readonly tranchesPlannedMinor: number;
  readonly tranchesReceivedMinor: number;
  /**
   * Project cash balance: tranches received minus grant-funded eligible
   * costs. Negative means the organization pre-finances the project.
   */
  readonly projectBalanceMinor: number;
  /** Restricted cash held for this project (balance floored at zero). */
  readonly restrictedCashMinor: number;
  readonly lines: readonly {
    readonly budgetLineId: string;
    readonly category: string;
    readonly name: string;
    readonly isIndirect: boolean;
    readonly limitMinor: number;
    readonly usedMinor: number;
    readonly remainingMinor: number;
    readonly usagePercent: number;
  }[];
}

export function summarizeProject(input: {
  project: GrantProjectInput;
  budgetLines: readonly BudgetLine[];
  tranches: readonly TrancheInput[];
  allocations: readonly ProjectAllocationSummaryInput[];
}): ProjectSummary {
  const eligible = input.allocations.filter((a) => a.eligible);
  const ownBySource: Record<FundingSource, number> = {
    grant: 0,
    own: 0,
    donation: 0,
    volunteer: 0,
  };
  for (const allocation of eligible) {
    ownBySource[allocation.fundingSource] += allocation.allocatedMinor;
  }
  const grantAllocatedMinor = ownBySource.grant;
  const ownAllocatedMinor =
    ownBySource.own + ownBySource.donation + ownBySource.volunteer;
  const requiredOwnMinor = requiredOwnContributionMinor(input.project);
  const tranchesReceivedMinor = input.tranches.reduce(
    (sum, t) => sum + (t.receivedAmountMinor ?? 0),
    0,
  );
  const projectBalanceMinor = tranchesReceivedMinor - grantAllocatedMinor;

  return {
    budgetTotalMinor: input.budgetLines.reduce(
      (sum, line) => sum + line.limitMinor,
      0,
    ),
    allocatedMinor: eligible.reduce((sum, a) => sum + a.allocatedMinor, 0),
    grantAllocatedMinor,
    ownAllocatedMinor,
    ownBySource,
    requiredOwnMinor,
    ownMissingMinor: Math.max(0, requiredOwnMinor - ownAllocatedMinor),
    tranchesPlannedMinor: input.tranches.reduce(
      (sum, t) => sum + t.plannedAmountMinor,
      0,
    ),
    tranchesReceivedMinor,
    projectBalanceMinor,
    restrictedCashMinor: Math.max(0, projectBalanceMinor),
    lines: input.budgetLines.map((line) => {
      const usedMinor = eligible
        .filter((a) => a.budgetLineId === line.id)
        .reduce((sum, a) => sum + a.allocatedMinor, 0);
      return {
        budgetLineId: line.id,
        category: line.category,
        name: line.name,
        isIndirect: line.isIndirect,
        limitMinor: line.limitMinor,
        usedMinor,
        remainingMinor: line.limitMinor - usedMinor,
        usagePercent:
          line.limitMinor > 0
            ? Math.round((usedMinor / line.limitMinor) * 1000) / 10
            : 0,
      };
    }),
  };
}

export interface GrantFirewall {
  readonly totalCashMinor: number | null;
  /** Cash earmarked for grant projects and restricted donations. */
  readonly restrictedMinor: number;
  readonly restrictedGrantMinor: number;
  readonly restrictedDonationsMinor: number;
  /** Cash the organization may actually spend freely; null without balance. */
  readonly freeMinor: number | null;
  readonly projects: readonly {
    readonly projectId: string;
    readonly name: string;
    readonly status: GrantProjectStatus;
    readonly projectBalanceMinor: number;
    readonly restrictedCashMinor: number;
    readonly preFinancingMinor: number;
  }[];
}

/**
 * GRANT FIREWALL: grant tranches and restricted donations are not general
 * cash. Restricted cash is what remains of received tranches after
 * grant-funded eligible costs (per project, floored at zero so one
 * pre-financed project cannot mask another project's restricted funds),
 * plus restricted donations not yet allocated to a project.
 */
export function grantFirewall(input: {
  totalCashMinor: number | null;
  projects: readonly {
    projectId: string;
    name: string;
    status: GrantProjectStatus;
    summary: ProjectSummary;
  }[];
  unusedRestrictedDonationsMinor: number;
}): GrantFirewall {
  const active = input.projects.filter((p) => p.status !== "closed");
  const restrictedGrantMinor = active.reduce(
    (sum, p) => sum + p.summary.restrictedCashMinor,
    0,
  );
  const restrictedMinor =
    restrictedGrantMinor + Math.max(0, input.unusedRestrictedDonationsMinor);
  return {
    totalCashMinor: input.totalCashMinor,
    restrictedMinor,
    restrictedGrantMinor,
    restrictedDonationsMinor: Math.max(
      0,
      input.unusedRestrictedDonationsMinor,
    ),
    freeMinor:
      input.totalCashMinor === null
        ? null
        : input.totalCashMinor - restrictedMinor,
    projects: active.map((p) => ({
      projectId: p.projectId,
      name: p.name,
      status: p.status,
      projectBalanceMinor: p.summary.projectBalanceMinor,
      restrictedCashMinor: p.summary.restrictedCashMinor,
      preFinancingMinor: Math.max(0, -p.summary.projectBalanceMinor),
    })),
  };
}

export interface GrantReportAllocation {
  readonly costDate: string;
  readonly description: string;
  readonly budgetLineId: string;
  readonly category: string;
  readonly allocatedMinor: number;
  readonly fundingSource: FundingSource;
  readonly evidenceId: string | null;
  readonly eligible: boolean;
}

export interface GrantReport {
  readonly projectName: string;
  readonly grantor: string;
  readonly contractNumber: string | null;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly reportFrom: string;
  readonly reportTo: string;
  readonly grantAmountMinor: number;
  readonly lines: readonly {
    readonly category: string;
    readonly name: string;
    readonly isIndirect: boolean;
    readonly limitMinor: number;
    readonly usedInPeriodMinor: number;
    readonly usedTotalMinor: number;
    readonly remainingMinor: number;
    readonly usagePercent: number;
  }[];
  readonly ownContribution: {
    readonly requiredMinor: number;
    readonly providedMinor: number;
    readonly missingMinor: number;
    readonly bySource: Readonly<Record<FundingSource, number>>;
  };
  readonly tranches: readonly TrancheInput[];
  readonly tranchesReceivedMinor: number;
  readonly projectBalanceMinor: number;
  readonly costs: readonly GrantReportAllocation[];
  readonly totalEligibleMinor: number;
}

export function buildGrantReport(input: {
  project: GrantProjectInput;
  budgetLines: readonly BudgetLine[];
  tranches: readonly TrancheInput[];
  allocations: readonly GrantReportAllocation[];
  reportFrom: string;
  reportTo: string;
}): GrantReport {
  const eligible = input.allocations.filter((a) => a.eligible);
  const inPeriod = eligible.filter(
    (a) => a.costDate >= input.reportFrom && a.costDate <= input.reportTo,
  );
  const summary = summarizeProject({
    project: input.project,
    budgetLines: input.budgetLines,
    tranches: input.tranches,
    allocations: eligible.map((a) => ({
      budgetLineId: a.budgetLineId,
      allocatedMinor: a.allocatedMinor,
      fundingSource: a.fundingSource,
      eligible: true,
    })),
  });
  return {
    projectName: input.project.name,
    grantor: input.project.grantor,
    contractNumber: input.project.contractNumber,
    periodStart: input.project.periodStart,
    periodEnd: input.project.periodEnd,
    reportFrom: input.reportFrom,
    reportTo: input.reportTo,
    grantAmountMinor: input.project.grantAmountMinor,
    lines: summary.lines.map((line) => ({
      category: line.category,
      name: line.name,
      isIndirect: line.isIndirect,
      limitMinor: line.limitMinor,
      usedInPeriodMinor: inPeriod
        .filter((a) => a.budgetLineId === line.budgetLineId)
        .reduce((sum, a) => sum + a.allocatedMinor, 0),
      usedTotalMinor: line.usedMinor,
      remainingMinor: line.remainingMinor,
      usagePercent: line.usagePercent,
    })),
    ownContribution: {
      requiredMinor: summary.requiredOwnMinor,
      providedMinor: summary.ownAllocatedMinor,
      missingMinor: summary.ownMissingMinor,
      bySource: summary.ownBySource,
    },
    tranches: input.tranches,
    tranchesReceivedMinor: summary.tranchesReceivedMinor,
    projectBalanceMinor: summary.projectBalanceMinor,
    costs: [...inPeriod].sort((a, b) => a.costDate.localeCompare(b.costDate)),
    totalEligibleMinor: inPeriod.reduce((sum, a) => sum + a.allocatedMinor, 0),
  };
}

function csvAmount(minor: number): string {
  return (minor / 100).toFixed(2).replace(".", ",");
}

function csvCell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Semicolon CSV with decimal commas, matching Polish Excel conventions. */
export function renderGrantReportCsv(report: GrantReport): string {
  const lines: string[] = [
    `Rozliczenie projektu;${csvCell(report.projectName)}`,
    `Grantodawca;${csvCell(report.grantor)}`,
    `Numer umowy;${csvCell(report.contractNumber ?? "")}`,
    `Okres realizacji;${report.periodStart};${report.periodEnd}`,
    `Okres rozliczenia;${report.reportFrom};${report.reportTo}`,
    `Wartość dotacji (zł);${csvAmount(report.grantAmountMinor)}`,
    `Transze otrzymane (zł);${csvAmount(report.tranchesReceivedMinor)}`,
    `Saldo projektu (zł);${csvAmount(report.projectBalanceMinor)}`,
    "",
    "Linia budżetowa;Kategoria;Pośrednia;Limit (zł);Wykonanie w okresie (zł);Wykonanie łącznie (zł);Pozostało (zł);Wykorzystanie %",
    ...report.lines.map((line) =>
      [
        csvCell(line.name),
        csvCell(line.category),
        line.isIndirect ? "tak" : "nie",
        csvAmount(line.limitMinor),
        csvAmount(line.usedInPeriodMinor),
        csvAmount(line.usedTotalMinor),
        csvAmount(line.remainingMinor),
        String(line.usagePercent).replace(".", ","),
      ].join(";"),
    ),
    "",
    `Wkład własny wymagany (zł);${csvAmount(report.ownContribution.requiredMinor)}`,
    `Wkład własny wniesiony (zł);${csvAmount(report.ownContribution.providedMinor)}`,
    `Wkład własny brakujący (zł);${csvAmount(report.ownContribution.missingMinor)}`,
    "",
    "Data kosztu;Opis;Kategoria;Źródło finansowania;Kwota (zł);Evidence ID",
    ...report.costs.map((cost) =>
      [
        cost.costDate,
        csvCell(cost.description),
        csvCell(cost.category),
        cost.fundingSource,
        csvAmount(cost.allocatedMinor),
        csvCell(cost.evidenceId ?? ""),
      ].join(";"),
    ),
    `Razem koszty kwalifikowalne w okresie (zł);${csvAmount(report.totalEligibleMinor)}`,
  ];
  return `${lines.join("\n")}\n`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function zlHtml(minor: number): string {
  return `${(minor / 100).toLocaleString("pl-PL", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} zł`;
}

/** Printable standalone HTML settlement report for the grantor. */
export function renderGrantReportHtml(report: GrantReport): string {
  const lineRows = report.lines
    .map(
      (line) =>
        `<tr><td>${escapeHtml(line.name)}</td><td>${escapeHtml(line.category)}</td>` +
        `<td>${line.isIndirect ? "pośrednia" : "bezpośrednia"}</td>` +
        `<td class="n">${zlHtml(line.limitMinor)}</td>` +
        `<td class="n">${zlHtml(line.usedInPeriodMinor)}</td>` +
        `<td class="n">${zlHtml(line.usedTotalMinor)}</td>` +
        `<td class="n">${zlHtml(line.remainingMinor)}</td>` +
        `<td class="n">${line.usagePercent}%</td></tr>`,
    )
    .join("\n");
  const costRows = report.costs
    .map(
      (cost) =>
        `<tr><td>${escapeHtml(cost.costDate)}</td><td>${escapeHtml(cost.description)}</td>` +
        `<td>${escapeHtml(cost.category)}</td><td>${escapeHtml(cost.fundingSource)}</td>` +
        `<td class="n">${zlHtml(cost.allocatedMinor)}</td>` +
        `<td>${escapeHtml(cost.evidenceId ?? "—")}</td></tr>`,
    )
    .join("\n");
  const trancheRows = report.tranches
    .map(
      (tranche) =>
        `<tr><td>${escapeHtml(tranche.label)}</td><td>${escapeHtml(tranche.plannedDate)}</td>` +
        `<td class="n">${zlHtml(tranche.plannedAmountMinor)}</td>` +
        `<td>${escapeHtml(tranche.receivedDate ?? "—")}</td>` +
        `<td class="n">${tranche.receivedAmountMinor === null ? "—" : zlHtml(tranche.receivedAmountMinor)}</td></tr>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8">
<title>Rozliczenie projektu ${escapeHtml(report.projectName)}</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111}table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border:1px solid #ccc;padding:.4rem .6rem;text-align:left}td.n{text-align:right}@media print{body{margin:1rem}}</style>
</head><body>
<h1>Rozliczenie projektu: ${escapeHtml(report.projectName)}</h1>
<p>Grantodawca: ${escapeHtml(report.grantor)}${report.contractNumber ? ` · Umowa: ${escapeHtml(report.contractNumber)}` : ""}<br>
Okres realizacji: ${report.periodStart} – ${report.periodEnd}<br>
Okres rozliczenia: ${report.reportFrom} – ${report.reportTo}<br>
Wartość dotacji: ${zlHtml(report.grantAmountMinor)} · Transze otrzymane: ${zlHtml(report.tranchesReceivedMinor)} · Saldo projektu: ${zlHtml(report.projectBalanceMinor)}</p>
<h2>Budżet i wykonanie</h2>
<table><thead><tr><th>Linia</th><th>Kategoria</th><th>Rodzaj</th><th>Limit</th><th>Okres</th><th>Łącznie</th><th>Pozostało</th><th>%</th></tr></thead>
<tbody>${lineRows}</tbody></table>
<h2>Wkład własny</h2>
<p>Wymagany: ${zlHtml(report.ownContribution.requiredMinor)} · Wniesiony: ${zlHtml(report.ownContribution.providedMinor)} · Brakujący: ${zlHtml(report.ownContribution.missingMinor)}</p>
<h2>Transze</h2>
<table><thead><tr><th>Transza</th><th>Planowana data</th><th>Planowana kwota</th><th>Otrzymana</th><th>Kwota</th></tr></thead>
<tbody>${trancheRows}</tbody></table>
<h2>Koszty kwalifikowalne w okresie</h2>
<table><thead><tr><th>Data</th><th>Opis</th><th>Kategoria</th><th>Źródło</th><th>Kwota</th><th>Evidence ID</th></tr></thead>
<tbody>${costRows}</tbody></table>
<p><strong>Razem: ${zlHtml(report.totalEligibleMinor)}</strong></p>
<p><small>Wygenerowano przez SALDO FOUNDATION z potwierdzonych dokumentów i alokacji. Raport wymaga weryfikacji przed wysłaniem do grantodawcy.</small></p>
</body></html>`;
}

/** Days from asOf until a date (negative when past). */
export function daysUntil(asOf: string, date: string): number {
  return diffDays(asOf, date);
}
