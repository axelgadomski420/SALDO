import type { Pool } from "pg";
import {
  isTutorialStepId,
  tutorialProgress,
  type TutorialFacts,
  type TutorialProgress,
  type TutorialStepId,
} from "@/domain/tutorial";

/**
 * UDOSKONALONY SAMOUK (migracja 0061, docs/TUTORIAL.md).
 *
 * Postęp jest WYKRYWANY z prawdziwych danych organizacji — nigdy
 * wpisywany ręcznie i nigdy liczony z fikcji:
 *  - calm-home      → użytkownik należy do organizacji (ekran Spokój
 *                     jest ekranem startowym po zalogowaniu);
 *  - organization   → organizacja ma NIP (dane firmy dodane/pobrane);
 *  - bank           → jest konto bankowe albo transakcja z wyciągu;
 *  - first-invoice  → jest faktura sprzedaży (poza odrzuconymi);
 *  - first-approval → decyzja człowieka w decision_packages (PCAFE);
 *  - deadlines      → istnieją zobowiązania podatkowe albo powiadomienia;
 *  - month-package  → wpis office_package.exported w dzienniku audytu.
 * Zapytanie, które się nie powiedzie, daje fakt `false` tylko dla
 * liczenia kroków „do zrobienia” — UI pokazuje wtedy krok jako
 * niewykonany, a nie zmyśloną liczbę (ta sama zasada co lista
 * aktywacyjna: brak danych ≠ wymyślony postęp).
 *
 * W tabeli tutorial_progress trzymamy wyłącznie pominięcia kroków
 * i odłożenie samouka (dismissed_at) per (organizacja, użytkownik).
 */

export class TutorialError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function countOrZero(pool: Pool, sql: string, organizationId: string): Promise<boolean> {
  const { rows } = await pool.query(sql, [organizationId]);
  return Number((rows[0] as { n: number }).n) > 0;
}

export async function tutorialFacts(
  pool: Pool,
  organizationId: string,
): Promise<TutorialFacts> {
  const [
    organizationHasTaxId,
    hasBankAccount,
    hasBankTransaction,
    hasInvoice,
    hasHumanDecision,
    hasObligations,
    hasAlerts,
    hasMonthPackage,
  ] = await Promise.all([
    countOrZero(
      pool,
      `select count(*)::int as n from organizations
        where id = $1 and nip is not null and btrim(nip) <> ''`,
      organizationId,
    ),
    countOrZero(
      pool,
      `select count(*)::int as n from bank_accounts where organization_id = $1`,
      organizationId,
    ),
    countOrZero(
      pool,
      `select count(*)::int as n from bank_transactions where organization_id = $1`,
      organizationId,
    ),
    countOrZero(
      pool,
      `select count(*)::int as n from sales_invoices
        where organization_id = $1 and status <> 'rejected'`,
      organizationId,
    ),
    countOrZero(
      pool,
      `select count(*)::int as n from decision_packages
        where organization_id = $1
          and status in ('accepted', 'rejected', 'deferred')
          and decided_by is not null`,
      organizationId,
    ),
    countOrZero(
      pool,
      `select count(*)::int as n from tax_obligations where organization_id = $1`,
      organizationId,
    ),
    countOrZero(
      pool,
      `select count(*)::int as n from notifications where organization_id = $1`,
      organizationId,
    ),
    countOrZero(
      pool,
      `select count(*)::int as n from audit_events
        where organization_id = $1 and action = 'office_package.exported'`,
      organizationId,
    ),
  ]);
  return {
    hasOrganization: true,
    organizationHasTaxId,
    hasBankData: hasBankAccount || hasBankTransaction,
    hasInvoice,
    hasHumanDecision,
    hasDeadlines: hasObligations || hasAlerts,
    hasMonthPackage,
  };
}

export interface TutorialState {
  readonly progress: TutorialProgress;
  readonly dismissed: boolean;
}

export async function getTutorialState(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<TutorialState> {
  const [facts, stored] = await Promise.all([
    tutorialFacts(pool, organizationId),
    pool.query(
      `select skipped_steps, dismissed_at from tutorial_progress
        where organization_id = $1 and user_id = $2`,
      [organizationId, userId],
    ),
  ]);
  const row = stored.rows[0] as
    | { skipped_steps: unknown; dismissed_at: string | null }
    | undefined;
  const skipped = Array.isArray(row?.skipped_steps)
    ? (row.skipped_steps as unknown[]).filter(isTutorialStepId)
    : [];
  return {
    progress: tutorialProgress(facts, skipped),
    dismissed: Boolean(row?.dismissed_at),
  };
}

async function upsertSkipped(
  pool: Pool,
  organizationId: string,
  userId: string,
  skipped: readonly TutorialStepId[],
): Promise<void> {
  await pool.query(
    `insert into tutorial_progress (organization_id, user_id, skipped_steps)
     values ($1, $2, $3::jsonb)
     on conflict (organization_id, user_id)
     do update set skipped_steps = excluded.skipped_steps, updated_at = now()`,
    [organizationId, userId, JSON.stringify(skipped)],
  );
}

export async function setTutorialStepSkipped(
  pool: Pool,
  organizationId: string,
  userId: string,
  stepId: unknown,
  skipped: unknown,
): Promise<TutorialState> {
  if (!isTutorialStepId(stepId)) {
    throw new TutorialError(400, "Nieznany krok samouka.");
  }
  if (typeof skipped !== "boolean") {
    throw new TutorialError(400, "skipped musi być wartością logiczną.");
  }
  const state = await getTutorialState(pool, organizationId, userId);
  const current = new Set(
    state.progress.steps
      .filter((s) => s.status === "skipped")
      .map((s) => s.id),
  );
  if (skipped) current.add(stepId);
  else current.delete(stepId);
  await upsertSkipped(pool, organizationId, userId, [...current]);
  return getTutorialState(pool, organizationId, userId);
}

export async function setTutorialDismissed(
  pool: Pool,
  organizationId: string,
  userId: string,
  dismissed: unknown,
): Promise<TutorialState> {
  if (typeof dismissed !== "boolean") {
    throw new TutorialError(400, "dismissed musi być wartością logiczną.");
  }
  await pool.query(
    `insert into tutorial_progress (organization_id, user_id, dismissed_at)
     values ($1, $2, case when $3 then now() else null end)
     on conflict (organization_id, user_id)
     do update set dismissed_at = case when $3 then now() else null end,
                   updated_at = now()`,
    [organizationId, userId, dismissed],
  );
  return getTutorialState(pool, organizationId, userId);
}
