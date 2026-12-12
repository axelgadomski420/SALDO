import { money, type Currency, type Money } from "./money.ts";

/**
 * Deterministic double-entry core. An entry may be posted only when debits
 * equal credits, every line is positive, and the period is open. Corrections
 * are explicit reversing entries — closed periods are never silently edited.
 */
export interface JournalLine {
  readonly accountCode: string;
  readonly debitMinor: number;
  readonly creditMinor: number;
}

export interface JournalEntryDraft {
  readonly organizationId: string;
  readonly period: string; // YYYY-MM
  readonly description: string;
  readonly currency: Currency;
  readonly lines: readonly JournalLine[];
  readonly evidenceIds: readonly string[];
}

export type LedgerValidation =
  | { readonly ok: true; readonly total: Money }
  | { readonly ok: false; readonly errors: readonly string[] };

export function validateJournalEntry(
  draft: JournalEntryDraft,
  openPeriods: ReadonlySet<string>,
): LedgerValidation {
  const errors: string[] = [];

  if (!/^\d{4}-\d{2}$/.test(draft.period)) {
    errors.push(`Period must be YYYY-MM, got "${draft.period}"`);
  } else if (!openPeriods.has(draft.period)) {
    errors.push(`Period ${draft.period} is not open`);
  }
  if (draft.lines.length < 2) {
    errors.push("A journal entry needs at least two lines");
  }
  if (draft.evidenceIds.length === 0) {
    errors.push("A journal entry needs at least one evidence document");
  }

  let debit = 0;
  let credit = 0;
  for (const [index, line] of draft.lines.entries()) {
    const label = `Line ${index + 1} (${line.accountCode || "no account"})`;
    if (!line.accountCode.trim()) errors.push(`${label}: missing account code`);
    for (const [side, value] of [
      ["debit", line.debitMinor],
      ["credit", line.creditMinor],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 0) {
        errors.push(`${label}: ${side} must be a non-negative integer of minor units`);
      }
    }
    if (line.debitMinor > 0 && line.creditMinor > 0) {
      errors.push(`${label}: a line is either debit or credit, not both`);
    }
    if (line.debitMinor === 0 && line.creditMinor === 0) {
      errors.push(`${label}: a line must carry an amount`);
    }
    debit += line.debitMinor;
    credit += line.creditMinor;
  }

  if (debit !== credit) {
    errors.push(`Entry is unbalanced: debit ${debit} != credit ${credit} (minor units)`);
  }
  if (debit === 0) errors.push("Entry total must be positive");

  return errors.length === 0
    ? { ok: true, total: money(debit, draft.currency) }
    : { ok: false, errors };
}
