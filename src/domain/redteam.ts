/**
 * SALDO RED TEAM in production (audit F-04): independent recalculation
 * of critical results by a second path — BigInt arithmetic, components
 * summed in reverse order, daily balances rebuilt from raw events.
 * A discrepancy never silently passes: it blocks approval where the
 * caller gates on it, or marks the result for explanation with the
 * evidence of both paths. RED TEAM verifies arithmetic and internal
 * consistency; it does not invent rules and never changes a result.
 */
import { redTeamVerifyCalculation } from "./brain.ts";
import type { CashflowForecast } from "./forecast.ts";
import { addDays } from "./twin.ts";

export type RedTeamSubjectKind =
  | "forecast" | "tax" | "payroll" | "payment-package" | "statement"
  | "annual-return";

export interface RedTeamVerification {
  readonly subjectKind: RedTeamSubjectKind;
  readonly label: string;
  readonly status: "verified" | "discrepancy";
  readonly claimedMinor: number | null;
  readonly recalculatedMinor: number | null;
  readonly differenceMinor: number | null;
  readonly issues: readonly string[];
  readonly evidence: readonly string[];
}

function result(
  subjectKind: RedTeamSubjectKind,
  label: string,
  claimedMinor: number | null,
  recalculatedMinor: number | null,
  issues: string[],
  evidence: string[],
): RedTeamVerification {
  return {
    subjectKind,
    label,
    status: issues.length === 0 ? "verified" : "discrepancy",
    claimedMinor,
    recalculatedMinor,
    differenceMinor:
      claimedMinor !== null && recalculatedMinor !== null
        ? claimedMinor - recalculatedMinor
        : null,
    issues,
    evidence,
  };
}

/** Independent BigInt sum, reverse order — not the producer's path. */
export function independentSumMinor(components: readonly number[]): number {
  let total = 0n;
  for (let i = components.length - 1; i >= 0; i -= 1) {
    total += BigInt(Math.trunc(components[i]));
  }
  return Number(total);
}

/**
 * Forecast: rebuild every scenario's daily balance from its raw events
 * and compare ending, minimum and first negative date with the
 * producer's numbers, grosz for grosz.
 */
export function verifyForecast(
  forecast: CashflowForecast,
): RedTeamVerification {
  const issues: string[] = [];
  const evidence: string[] = [];
  let claimedBase: number | null = null;
  let recalculatedBase: number | null = null;
  for (const scenario of forecast.scenarios) {
    const byDate = new Map<string, bigint>();
    for (let i = scenario.events.length - 1; i >= 0; i -= 1) {
      const event = scenario.events[i];
      byDate.set(
        event.date,
        (byDate.get(event.date) ?? 0n) + BigInt(Math.trunc(event.amountMinor)),
      );
    }
    let balance = BigInt(Math.trunc(forecast.startingMinor));
    let min = balance;
    let minDate = forecast.asOf;
    let firstNegative: string | null = balance < 0n ? forecast.asOf : null;
    for (let i = 0; i <= forecast.days; i += 1) {
      const date = addDays(forecast.asOf, i);
      balance += byDate.get(date) ?? 0n;
      if (balance < min) {
        min = balance;
        minDate = date;
      }
      if (firstNegative === null && balance < 0n) firstNegative = date;
      const claimedDaily = scenario.dailyBalanceMinor[i];
      if (claimedDaily !== undefined && BigInt(Math.trunc(claimedDaily)) !== balance) {
        issues.push(
          `Scenariusz ${scenario.assumptions.id}: saldo dnia ${date} deklarowane ${claimedDaily} gr, przeliczone ${balance.toString()} gr.`);
        break;
      }
    }
    if (Number(balance) !== scenario.endingMinor) {
      issues.push(
        `Scenariusz ${scenario.assumptions.id}: saldo końcowe deklarowane ${scenario.endingMinor} gr, przeliczone ${Number(balance)} gr.`);
    }
    if (Number(min) !== scenario.minBalanceMinor || minDate !== scenario.minBalanceDate) {
      issues.push(
        `Scenariusz ${scenario.assumptions.id}: minimum deklarowane ${scenario.minBalanceMinor} gr (${scenario.minBalanceDate}), przeliczone ${Number(min)} gr (${minDate}).`);
    }
    if (firstNegative !== scenario.firstNegativeDate) {
      issues.push(
        `Scenariusz ${scenario.assumptions.id}: pierwsza data poniżej zera deklarowana ${scenario.firstNegativeDate ?? "brak"}, przeliczona ${firstNegative ?? "brak"}.`);
    }
    evidence.push(
      `${scenario.assumptions.id}: ${scenario.events.length} zdarzeń, koniec ${Number(balance)} gr`);
    if (scenario.assumptions.id === "base") {
      claimedBase = scenario.endingMinor;
      recalculatedBase = Number(balance);
    }
  }
  return result(
    "forecast",
    `Prognoza płynności ${forecast.days} dni od ${forecast.asOf}`,
    claimedBase,
    recalculatedBase,
    issues,
    evidence,
  );
}

export interface TaxCalculationLike {
  readonly kind: string;
  readonly period: string;
  readonly amountMinor: number | null;
  readonly excessMinor?: number;
  readonly breakdown: readonly { label: string; amountMinor: number | null }[];
  readonly rules: readonly { id?: string; legalBasis?: string; sourceUrl?: string }[];
}

/**
 * Tax: the final breakdown line must equal the declared amount, VAT
 * output minus input must agree in sign with payable/excess, and every
 * rule must carry a legal source. Amount null (honest "cannot
 * determine") is not a discrepancy by itself.
 */
export function verifyTaxCalculation(
  calculation: TaxCalculationLike,
): RedTeamVerification {
  const issues: string[] = [];
  const evidence: string[] = [
    `${calculation.kind} ${calculation.period}: ${calculation.breakdown.length} linii rozbicia, ${calculation.rules.length} reguł`,
  ];
  let recalculated: number | null = null;
  if (calculation.breakdown.length === 0) {
    issues.push("Obliczenie podatkowe bez rozbicia składników.");
  } else {
    const lastLine =
      calculation.breakdown[calculation.breakdown.length - 1].amountMinor;
    // VAT with excess input tax: amount to pay is 0 and the final
    // breakdown line carries the excess, not the payable amount.
    const vatExcess =
      calculation.kind === "vat" && (calculation.excessMinor ?? 0) > 0;
    recalculated = vatExcess ? 0 : lastLine;
    if (lastLine === null && calculation.amountMinor !== null) {
      issues.push("Ostatnia linia rozbicia bez kwoty przy deklarowanej kwocie podatku.");
    }
    const expectedLast = vatExcess
      ? calculation.excessMinor
      : calculation.amountMinor;
    if (expectedLast !== null && expectedLast !== undefined &&
        lastLine !== expectedLast) {
      issues.push(
        `Kwota deklarowana ${expectedLast} gr różni się od ostatniej linii rozbicia ${lastLine} gr.`);
    }
  }
  if (calculation.kind === "vat") {
    const output = calculation.breakdown.find(
      (l) => l.label.startsWith("VAT należny"))?.amountMinor;
    const input = calculation.breakdown.find(
      (l) => l.label.startsWith("VAT naliczony"))?.amountMinor;
    if (output != null && input != null) {
      const difference = output - input;
      evidence.push(`VAT należny ${output} gr, naliczony ${input} gr`);
      if (difference > 0 && (calculation.excessMinor ?? 0) > 0) {
        issues.push("VAT należny przewyższa naliczony, a wykazano nadwyżkę do zwrotu.");
      }
      if (difference < 0 && (calculation.amountMinor ?? 0) > 0) {
        issues.push("VAT naliczony przewyższa należny, a wykazano kwotę do zapłaty.");
      }
    }
  }
  if (calculation.rules.length === 0) {
    issues.push("Obliczenie bez reguły prawnej — reguła bez źródła nie istnieje.");
  }
  for (const rule of calculation.rules) {
    if (!rule.legalBasis || !rule.sourceUrl) {
      issues.push(`Reguła ${rule.id ?? "?"} bez źródła prawnego.`);
    }
  }
  if (calculation.amountMinor !== null && calculation.amountMinor < 0) {
    issues.push("Ujemna kwota podatku do zapłaty.");
  }
  return result(
    "tax",
    `Obliczenie ${calculation.kind} ${calculation.period}`,
    calculation.amountMinor,
    recalculated,
    issues,
    evidence,
  );
}

export interface PayrollTotalsLike {
  readonly grossTotalMinor: number;
  readonly netTotalMinor: number;
  readonly zusTotalMinor: number;
  readonly pitTotalMinor: number;
}

/** Payroll: run totals must equal independent sums over items. */
export function verifyPayrollTotals(
  period: string,
  totals: PayrollTotalsLike,
  items: readonly {
    grossMinor: number; netMinor: number; zusMinor: number; pitMinor: number;
  }[],
): RedTeamVerification {
  const issues: string[] = [];
  const checks: [string, number, number][] = [
    ["brutto", totals.grossTotalMinor, independentSumMinor(items.map((i) => i.grossMinor))],
    ["netto", totals.netTotalMinor, independentSumMinor(items.map((i) => i.netMinor))],
    ["ZUS", totals.zusTotalMinor, independentSumMinor(items.map((i) => i.zusMinor))],
    ["PIT", totals.pitTotalMinor, independentSumMinor(items.map((i) => i.pitMinor))],
  ];
  for (const [label, claimed, recalculated] of checks) {
    if (claimed !== recalculated) {
      issues.push(
        `Lista płac ${period}: suma ${label} deklarowana ${claimed} gr, przeliczona z pozycji ${recalculated} gr.`);
    }
  }
  if (items.length === 0) issues.push(`Lista płac ${period} bez pozycji.`);
  return result(
    "payroll",
    `Lista płac ${period}`,
    totals.netTotalMinor,
    checks[1][2],
    issues,
    [`${items.length} pozycji, brutto ${checks[0][2]} gr, netto ${checks[1][2]} gr`],
  );
}

/**
 * Payment package: amount must be positive and, when the source
 * obligation amount is known, equal to it. Duplicate detection stays
 * with the PAYMENT agent; RED TEAM checks the arithmetic identity.
 */
export function verifyPaymentPackage(input: {
  readonly recipientName: string;
  readonly amountMinor: number;
  readonly sourceAmountMinor: number | null;
}): RedTeamVerification {
  const issues: string[] = [];
  if (input.amountMinor <= 0) issues.push("Kwota pakietu płatności niedodatnia.");
  if (
    input.sourceAmountMinor !== null &&
    input.sourceAmountMinor !== input.amountMinor
  ) {
    issues.push(
      `Kwota pakietu ${input.amountMinor} gr różni się od zobowiązania źródłowego ${input.sourceAmountMinor} gr.`);
  }
  return result(
    "payment-package",
    `Pakiet płatności: ${input.recipientName}`,
    input.amountMinor,
    input.sourceAmountMinor,
    issues,
    [input.sourceAmountMinor === null
      ? "Brak kwoty źródłowej do porównania"
      : `Zobowiązanie źródłowe ${input.sourceAmountMinor} gr`],
  );
}

/** Statement: assets must equal liabilities, grosz for grosz. */
export function verifyStatementBalance(input: {
  readonly fiscalYear: number;
  readonly totalAssetsMinor: number;
  readonly totalLiabilitiesMinor: number;
}): RedTeamVerification {
  const issues: string[] = [];
  if (input.totalAssetsMinor !== input.totalLiabilitiesMinor) {
    issues.push(
      `Sprawozdanie ${input.fiscalYear}: aktywa ${input.totalAssetsMinor} gr ≠ pasywa ${input.totalLiabilitiesMinor} gr.`);
  }
  return result(
    "statement",
    `Sprawozdanie finansowe ${input.fiscalYear}`,
    input.totalAssetsMinor,
    input.totalLiabilitiesMinor,
    issues,
    [`Aktywa ${input.totalAssetsMinor} gr, pasywa ${input.totalLiabilitiesMinor} gr`],
  );
}

/** Generic component-sum verification (annual returns, packages). */
export function verifyComponentSum(input: {
  readonly subjectKind: RedTeamSubjectKind;
  readonly label: string;
  readonly componentsMinor: readonly number[];
  readonly claimedTotalMinor: number;
  readonly source: string | null;
  readonly asOf: string;
  readonly sourceDate: string | null;
}): RedTeamVerification {
  const check = redTeamVerifyCalculation({
    label: input.label,
    componentsMinor: input.componentsMinor,
    claimedTotalMinor: input.claimedTotalMinor,
    source: input.source,
    asOf: input.asOf,
    sourceDate: input.sourceDate,
  });
  return result(
    input.subjectKind,
    input.label,
    input.claimedTotalMinor,
    check.recalculatedMinor,
    check.issues,
    [`${input.componentsMinor.length} składników, źródło: ${input.source ?? "brak"}`],
  );
}

/** Annual return: payable minus overpayment must equal tax minus advances. */
export function verifyAnnualSummary(input: {
  readonly form: string;
  readonly year: number;
  readonly taxMinor: number;
  readonly advancesPaidMinor: number;
  readonly payableMinor: number;
  readonly overpaymentMinor: number;
}): RedTeamVerification {
  const recalculated = independentSumMinor([
    input.taxMinor, -input.advancesPaidMinor,
  ]);
  const claimed = input.payableMinor - input.overpaymentMinor;
  const issues: string[] = [];
  if (claimed !== recalculated) {
    issues.push(
      `Zeznanie ${input.form} ${input.year}: do zapłaty minus nadpłata ${claimed} gr ≠ podatek minus zaliczki ${recalculated} gr.`);
  }
  if (input.payableMinor > 0 && input.overpaymentMinor > 0) {
    issues.push("Jednocześnie wykazano kwotę do zapłaty i nadpłatę.");
  }
  if (input.taxMinor < 0 || input.advancesPaidMinor < 0) {
    issues.push("Ujemny podatek albo ujemne zaliczki w zeznaniu rocznym.");
  }
  return result(
    "annual-return",
    `Zeznanie roczne ${input.form} ${input.year}`,
    claimed,
    recalculated,
    issues,
    [`Podatek ${input.taxMinor} gr, zaliczki ${input.advancesPaidMinor} gr`],
  );
}
