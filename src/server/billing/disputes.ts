import type { Pool, PoolClient } from "pg";

import {
  DISPUTE_DEADLINE_KIND,
  DISPUTE_STEP_TEMPLATES,
  disputeEvidenceDue,
  disputeOutcome,
  isDisputeClosedByStripe,
} from "@/domain/billingDisputes";

/**
 * Rejestr sporów płatniczych Stripe (PROGRAM PRODUKCYJNY, migracja
 * 0059). Zdarzenia charge.dispute.* z webhooka trafiają tu wewnątrz
 * tej samej transakcji, która rozlicza zdarzenie rozliczeniowe —
 * rejestr jest więc zawsze spójny z billing_events i idempotentny
 * (upsert po stripe_dispute_id; duplikat dostawy niczego nie zmienia
 * poza statusem Stripe).
 *
 * organization_id wypełniamy wyłącznie, gdy da się je ustalić z
 * danych zdarzenia (metadata albo mapowanie klienta Stripe) —
 * zgadywanie właściciela sporu jest zabronione.
 */

interface StripeLikeObject {
  [key: string]: unknown;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export interface DisputeUpsertResult {
  readonly disputeId: string;
  readonly created: boolean;
}

/**
 * Zapis/aktualizacja sporu ze zweryfikowanego zdarzenia Stripe.
 * Wywoływane z applyStripeWebhookEvent dla typów charge.dispute.*.
 * Zwraca null, gdy ładunek nie niesie identyfikatora sporu.
 */
export async function recordStripeDispute(
  client: PoolClient,
  input: {
    eventType: string;
    eventCreated: Date;
    object: StripeLikeObject;
    organizationId: string | null;
  },
): Promise<DisputeUpsertResult | null> {
  const object = input.object;
  const disputeId = str(object.id);
  if (!disputeId) return null;
  const stripeStatus = str(object.status) ?? "needs_response";
  const evidenceDetails = (object.evidence_details ?? {}) as StripeLikeObject;
  const due = disputeEvidenceDue(evidenceDetails.due_by);
  const amount =
    typeof object.amount === "number" && Number.isFinite(object.amount)
      ? object.amount
      : null;
  const outcome = disputeOutcome(stripeStatus);
  const closedByStripe = isDisputeClosedByStripe(stripeStatus);

  const { rows } = await client.query(
    `insert into billing_disputes
       (stripe_dispute_id, stripe_charge_id, stripe_payment_intent_id,
        organization_id, amount_minor, currency, reason, stripe_status,
        evidence_due_by, evidence_due_date, deadline_kind,
        internal_status, outcome, last_event_type, last_event_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
             $12, $13, $14, $15)
     on conflict (stripe_dispute_id) do update
       set stripe_status = excluded.stripe_status,
           evidence_due_by = coalesce(excluded.evidence_due_by,
                                      billing_disputes.evidence_due_by),
           evidence_due_date = coalesce(excluded.evidence_due_date,
                                        billing_disputes.evidence_due_date),
           organization_id = coalesce(billing_disputes.organization_id,
                                      excluded.organization_id),
           outcome = coalesce(excluded.outcome, billing_disputes.outcome),
           internal_status = case
             when excluded.internal_status = 'closed'
               then 'closed'
             else billing_disputes.internal_status
           end,
           last_event_type = excluded.last_event_type,
           last_event_at = excluded.last_event_at,
           updated_at = now()
     returning id, (xmax = 0) as created`,
    [
      disputeId,
      str(object.charge),
      str(object.payment_intent),
      input.organizationId,
      amount,
      str(object.currency) ?? "pln",
      str(object.reason),
      stripeStatus,
      due?.dueByIso ?? null,
      due?.dueDate ?? null,
      DISPUTE_DEADLINE_KIND,
      closedByStripe ? "closed" : "new",
      outcome,
      input.eventType,
      input.eventCreated.toISOString(),
    ],
  );
  const row = rows[0] as { id: string; created: boolean };
  if (row.created) {
    for (const step of DISPUTE_STEP_TEMPLATES) {
      await client.query(
        `insert into billing_dispute_steps
           (dispute_id, step_key, title, sort_order)
         values ($1, $2, $3, $4)
         on conflict (dispute_id, step_key) do nothing`,
        [row.id, step.key, step.titlePl, step.sortOrder],
      );
    }
  }
  return { disputeId: row.id, created: row.created };
}

/** Lista sporów dla panelu admina wraz z krokami procedury. */
export async function listBillingDisputes(pool: Pool, limit = 50) {
  const { rows } = await pool.query(
    `select d.id, d.stripe_dispute_id, d.stripe_charge_id,
            d.organization_id, d.amount_minor, d.currency, d.reason,
            d.stripe_status, d.evidence_due_by, d.evidence_due_date,
            d.deadline_kind, d.internal_status, d.outcome, d.note,
            d.last_event_type, d.last_event_at, d.created_at, d.updated_at,
            o.legal_name as organization_name
       from billing_disputes d
       left join organizations o on o.id = d.organization_id
      order by d.created_at desc
      limit $1`,
    [limit],
  );
  const disputes = rows as Record<string, unknown>[];
  if (disputes.length === 0) return [];
  const { rows: stepRows } = await pool.query(
    `select dispute_id, step_key, title, sort_order, done, done_at
       from billing_dispute_steps
      where dispute_id = any($1::uuid[])
      order by sort_order asc`,
    [disputes.map((d) => d.id)],
  );
  const stepsByDispute = new Map<string, Record<string, unknown>[]>();
  for (const step of stepRows as Record<string, unknown>[]) {
    const key = step.dispute_id as string;
    const list = stepsByDispute.get(key) ?? [];
    list.push({
      key: step.step_key,
      title: step.title,
      sortOrder: step.sort_order,
      done: step.done,
      doneAt: step.done_at,
    });
    stepsByDispute.set(key, list);
  }
  return disputes.map((d) => ({
    id: d.id,
    stripeDisputeId: d.stripe_dispute_id,
    stripeChargeId: d.stripe_charge_id,
    organizationId: d.organization_id,
    organizationName: d.organization_name,
    amountMinor: d.amount_minor === null ? null : Number(d.amount_minor),
    currency: d.currency,
    reason: d.reason,
    stripeStatus: d.stripe_status,
    evidenceDueBy: d.evidence_due_by,
    evidenceDueDate: d.evidence_due_date,
    deadlineKind: d.deadline_kind,
    internalStatus: d.internal_status,
    outcome: d.outcome,
    note: d.note,
    lastEventType: d.last_event_type,
    lastEventAt: d.last_event_at,
    createdAt: d.created_at,
    steps: stepsByDispute.get(d.id as string) ?? [],
  }));
}
