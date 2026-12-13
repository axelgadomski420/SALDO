import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_REMINDER_STEPS,
  addDays,
  agingBuckets,
  allocatePayment,
  badDebtReliefEligible,
  calculateInterest,
  compensationEur,
  compensationPlnMinor,
  compensationRateMonth,
  diffDays,
  installmentSchedule,
  renderTemplate,
  validateReminderSteps,
  type InterestKind,
  type ReminderStep,
} from "@/domain/collections";
import { formatMoney } from "@/domain/money";
import { appendAudit } from "@/server/audit";
import { sendAuthEmail } from "@/server/auth/email";
import { storeDocumentBytes } from "@/server/documents/ingest";

/**
 * SALDO COLLECTIONS service. Deterministic interest/compensation from
 * seeded official rates (missing rate = explicit error), reminder
 * sequences per organization/counterparty, send log, partial-payment
 * allocation, promises/disputes/installments, escalation evidence
 * packages and VAT bad-debt relief detection.
 *
 * Automatic sending never bypasses Stage IV: runCollections only
 * creates PCAFE send-receivable-reminder operations (mandate or human
 * decision executes). A human may send directly from the UI/API.
 */

export class CollectionsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const zl = (minor: number) => formatMoney({ minor, currency: "PLN" });
const today = () => new Date().toISOString().slice(0, 10);
const dateText = (v: unknown): string | null =>
  v === null || v === undefined ? null : String(v).slice(0, 10);
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export interface CollectionSettings {
  enabled: boolean;
  interestKind: "commercial" | "statutory";
  includeCompensation: boolean;
  allocationOrder: string;
}

export async function getSettings(
  pool: Pool, organizationId: string,
): Promise<CollectionSettings> {
  const { rows } = await pool.query(
    `select * from collection_settings where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return {
      enabled: false, interestKind: "commercial",
      includeCompensation: true,
      allocationOrder: "costs-interest-principal",
    };
  }
  return {
    enabled: row.enabled === true,
    interestKind: row.interest_kind as "commercial" | "statutory",
    includeCompensation: row.include_compensation === true,
    allocationOrder: row.allocation_order as string,
  };
}

export async function updateSettings(
  pool: Pool, organizationId: string, actorUserId: string,
  input: Partial<CollectionSettings>,
): Promise<CollectionSettings> {
  const current = await getSettings(pool, organizationId);
  const next = { ...current, ...input };
  if (!["commercial", "statutory"].includes(next.interestKind)) {
    throw new CollectionsError(400, "Rodzaj odsetek musi być commercial albo statutory.");
  }
  await pool.query(
    `insert into collection_settings
       (organization_id, enabled, interest_kind, include_compensation,
        allocation_order, updated_by, updated_at)
     values ($1,$2,$3,$4,$5,$6,now())
     on conflict (organization_id) do update set
       enabled = excluded.enabled, interest_kind = excluded.interest_kind,
       include_compensation = excluded.include_compensation,
       allocation_order = excluded.allocation_order,
       updated_by = excluded.updated_by, updated_at = now()`,
    [organizationId, next.enabled, next.interestKind,
     next.includeCompensation, next.allocationOrder, actorUserId],
  );
  return next;
}

export interface SequenceView {
  id: string | null;
  counterpartyId: string | null;
  counterpartyName: string | null;
  name: string;
  enabled: boolean;
  steps: ReminderStep[];
  isDefaultTemplate: boolean;
}

export async function listSequences(
  pool: Pool, organizationId: string,
): Promise<SequenceView[]> {
  const { rows } = await pool.query(
    `select s.*, c.name as counterparty_name
       from collection_sequences s
       left join counterparties c on c.id = s.counterparty_id
      where s.organization_id = $1
      order by s.counterparty_id nulls first, c.name`,
    [organizationId],
  );
  const views: SequenceView[] = (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    counterpartyId: (row.counterparty_id as string | null) ?? null,
    counterpartyName: (row.counterparty_name as string | null) ?? null,
    name: row.name as string,
    enabled: row.enabled === true,
    steps: (row.steps as ReminderStep[]) ?? [],
    isDefaultTemplate: false,
  }));
  if (!views.some((v) => v.counterpartyId === null)) {
    views.unshift({
      id: null, counterpartyId: null, counterpartyName: null,
      name: "Sekwencja domyślna SALDO", enabled: true,
      steps: [...DEFAULT_REMINDER_STEPS], isDefaultTemplate: true,
    });
  }
  return views;
}

export async function upsertSequence(
  pool: Pool, organizationId: string, actorUserId: string,
  input: {
    counterpartyId?: string | null; name?: string;
    enabled?: boolean; steps: unknown;
  },
): Promise<SequenceView> {
  const steps = validateReminderSteps(input.steps);
  if (!steps) {
    throw new CollectionsError(
      400,
      "Sekwencja musi mieć 1–12 kroków o unikalnych offsetach -60..365, tonie friendly/firm/final i szablonach PL.",
    );
  }
  const counterpartyId = input.counterpartyId || null;
  if (counterpartyId) {
    const { rows } = await pool.query(
      `select id from counterparties
        where organization_id = $1 and id = $2 and merged_into_id is null`,
      [organizationId, counterpartyId],
    );
    if (!rows[0]) throw new CollectionsError(404, "Nie znaleziono kontrahenta.");
  }
  const name = (input.name ?? "").trim() ||
    (counterpartyId ? "Sekwencja kontrahenta" : "Sekwencja organizacji");
  const enabled = input.enabled !== false;
  const { rows } = await pool.query(
    counterpartyId
      ? `insert into collection_sequences
           (organization_id, counterparty_id, name, enabled, steps, created_by)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (organization_id, counterparty_id)
           where counterparty_id is not null
         do update set name = excluded.name, enabled = excluded.enabled,
           steps = excluded.steps, updated_at = now()
         returning id`
      : `insert into collection_sequences
           (organization_id, counterparty_id, name, enabled, steps, created_by)
         values ($1,null,$3,$4,$5,$6)
         on conflict (organization_id) where counterparty_id is null
         do update set name = excluded.name, enabled = excluded.enabled,
           steps = excluded.steps, updated_at = now()
         returning id`,
    [organizationId, counterpartyId, name, enabled,
     JSON.stringify(steps), actorUserId],
  );
  const all = await listSequences(pool, organizationId);
  return all.find((s) => s.id === (rows[0] as { id: string }).id) as SequenceView;
}

interface ReceivableRow {
  invoiceId: string; number: string; buyerName: string;
  buyerNip: string | null; counterpartyId: string | null;
  counterpartyEmail: string | null; issueDate: string; dueDate: string;
  grossMinor: number; netMinor: number; vatMinor: number;
  bankPaidMinor: number; principalAllocatedMinor: number;
  openPrincipalMinor: number;
  paymentEvents: { date: string; principalMinor: number }[];
  caseId: string | null; caseStatus: string | null;
  pauseReason: string | null; pausedUntil: string | null;
  disputeNote: string | null; publicHealthcare: boolean;
  badDebtStatus: string; badDebtPeriod: string | null;
}

async function loadReceivables(
  pool: Pool, organizationId: string,
): Promise<ReceivableRow[]> {
  const { rows } = await pool.query(
    `select i.id, i.number, i.buyer_name, i.buyer_nip, i.counterparty_id,
            i.issue_date::text as issue_date,
            coalesce(i.payment_due_date, i.issue_date + 14)::text as due_date,
            coalesce(i.base_gross_minor, i.gross_minor)
              + coalesce((select sum(coalesce(c.base_gross_minor, c.gross_minor))
                            from sales_invoices c
                           where c.organization_id = i.organization_id
                             and c.correction_root_invoice_id = i.id
                             and c.status in ('accepted','issued_offline','imported')), 0)
              as gross_minor,
            coalesce(i.base_net_minor, i.net_minor) as net_minor,
            coalesce(i.base_vat_minor, i.vat_minor) as vat_minor,
            coalesce((select sum(t.amount_minor) from transaction_matches m
                        join bank_transactions t on t.id = m.transaction_id
                       where m.sales_invoice_id = i.id
                         and m.status = 'confirmed' and t.amount_minor > 0), 0)
              as bank_paid_minor,
            coalesce((select sum((p.allocation->>'principalMinor')::bigint)
                        from collection_payments p
                       where p.sales_invoice_id = i.id), 0)
              as principal_allocated_minor,
            cp.email as counterparty_email,
            cc.id as case_id, cc.status as case_status,
            cc.pause_reason, cc.paused_until::text as paused_until,
            cc.dispute_note, cc.public_healthcare_debtor,
            cc.bad_debt_relief_status, cc.bad_debt_relief_period
       from sales_invoices i
       left join counterparties cp
         on cp.organization_id = i.organization_id
        and cp.merged_into_id is null
        and (cp.id = i.counterparty_id
             or (i.counterparty_id is null and i.buyer_nip is not null
                 and cp.nip = i.buyer_nip))
       left join collection_cases cc
         on cc.organization_id = i.organization_id
        and cc.sales_invoice_id = i.id
      where i.organization_id = $1
        and i.document_type in ('invoice', 'settlement')
        and i.status in ('sent', 'accepted', 'imported', 'issued_offline')
      order by due_date, i.number`,
    [organizationId],
  );
  const invoiceIds = (rows as Record<string, unknown>[]).map((r) => r.id as string);
  const eventsByInvoice = new Map<string, { date: string; principalMinor: number }[]>();
  if (invoiceIds.length > 0) {
    const bank = await pool.query(
      `select m.sales_invoice_id, t.booking_date::text as paid_on,
              t.amount_minor
         from transaction_matches m
         join bank_transactions t on t.id = m.transaction_id
        where m.organization_id = $1 and m.status = 'confirmed'
          and t.amount_minor > 0 and m.sales_invoice_id = any($2::uuid[])`,
      [organizationId, invoiceIds],
    );
    for (const row of bank.rows as Record<string, unknown>[]) {
      const list = eventsByInvoice.get(row.sales_invoice_id as string) ?? [];
      list.push({
        date: row.paid_on as string,
        principalMinor: Number(row.amount_minor),
      });
      eventsByInvoice.set(row.sales_invoice_id as string, list);
    }
    const manual = await pool.query(
      `select sales_invoice_id, paid_on::text as paid_on, allocation
         from collection_payments
        where organization_id = $1 and sales_invoice_id = any($2::uuid[])`,
      [organizationId, invoiceIds],
    );
    for (const row of manual.rows as Record<string, unknown>[]) {
      const allocation = row.allocation as Record<string, unknown>;
      const principal = Number(allocation.principalMinor ?? 0);
      if (principal <= 0) continue;
      const list = eventsByInvoice.get(row.sales_invoice_id as string) ?? [];
      list.push({ date: row.paid_on as string, principalMinor: principal });
      eventsByInvoice.set(row.sales_invoice_id as string, list);
    }
  }
  return (rows as Record<string, unknown>[]).map((row) => {
    const grossMinor = Number(row.gross_minor);
    const bankPaidMinor = Number(row.bank_paid_minor);
    const principalAllocatedMinor = Number(row.principal_allocated_minor);
    return {
      invoiceId: row.id as string,
      number: row.number as string,
      buyerName: row.buyer_name as string,
      buyerNip: (row.buyer_nip as string | null) ?? null,
      counterpartyId: (row.counterparty_id as string | null) ?? null,
      counterpartyEmail: (row.counterparty_email as string | null) ?? null,
      issueDate: row.issue_date as string,
      dueDate: row.due_date as string,
      grossMinor,
      netMinor: Number(row.net_minor),
      vatMinor: Number(row.vat_minor),
      bankPaidMinor,
      principalAllocatedMinor,
      openPrincipalMinor: Math.max(
        0, grossMinor - bankPaidMinor - principalAllocatedMinor,
      ),
      paymentEvents: (eventsByInvoice.get(row.id as string) ?? [])
        .sort((a, b) => a.date.localeCompare(b.date)),
      caseId: (row.case_id as string | null) ?? null,
      caseStatus: (row.case_status as string | null) ?? null,
      pauseReason: (row.pause_reason as string | null) ?? null,
      pausedUntil: dateText(row.paused_until),
      disputeNote: (row.dispute_note as string | null) ?? null,
      publicHealthcare: row.public_healthcare_debtor === true,
      badDebtStatus: (row.bad_debt_relief_status as string | null) ?? "none",
      badDebtPeriod: (row.bad_debt_relief_period as string | null) ?? null,
    };
  });
}

function interestKindFor(
  settings: CollectionSettings, row: ReceivableRow,
): InterestKind {
  if (settings.interestKind === "statutory" || !row.buyerNip) return "statutory";
  return row.publicHealthcare ? "commercial-healthcare" : "commercial";
}

/** Accrued interest with principal reduced by dated payment events. */
function accruedInterest(
  row: ReceivableRow, asOf: string, kind: InterestKind,
): { ok: true; totalMinor: number; segments: unknown[] } |
   { ok: false; missingFrom: string; missingTo: string } {
  let principal = row.grossMinor;
  let cursorDue = row.dueDate;
  let total = 0;
  const segments: unknown[] = [];
  const events = row.paymentEvents.filter((e) => e.date <= asOf);
  for (const event of events) {
    if (event.date > addDays(cursorDue, 1) && principal > 0) {
      const part = calculateInterest({
        principalMinor: principal, dueDate: cursorDue,
        asOf: addDays(event.date, -1), kind,
      });
      if (!part.ok) return part;
      total += part.totalMinor;
      segments.push(...part.segments);
    }
    principal = Math.max(0, principal - event.principalMinor);
    if (event.date > cursorDue) cursorDue = addDays(event.date, -1);
  }
  if (principal > 0 && asOf > row.dueDate) {
    const part = calculateInterest({
      principalMinor: principal, dueDate: cursorDue, asOf, kind,
    });
    if (!part.ok) return part;
    total += part.totalMinor;
    segments.push(...part.segments);
  }
  return { ok: true, totalMinor: total, segments };
}

async function ensureCase(
  pool: Pool, organizationId: string, row: ReceivableRow,
): Promise<string> {
  if (row.caseId) return row.caseId;
  const { rows } = await pool.query(
    `insert into collection_cases
       (organization_id, sales_invoice_id, counterparty_id)
     values ($1,$2,$3)
     on conflict (organization_id, sales_invoice_id) do update
       set updated_at = now()
     returning id`,
    [organizationId, row.invoiceId, row.counterpartyId],
  );
  return (rows[0] as { id: string }).id;
}

async function findReceivable(
  pool: Pool, organizationId: string, invoiceId: string,
): Promise<ReceivableRow> {
  const all = await loadReceivables(pool, organizationId);
  const row = all.find((r) => r.invoiceId === invoiceId);
  if (!row) {
    throw new CollectionsError(
      404,
      "Nie znaleziono należności (faktura musi być wysłana, przyjęta, zaimportowana albo wystawiona offline).",
    );
  }
  return row;
}

async function chargeSums(
  pool: Pool, organizationId: string, invoiceId: string,
): Promise<{
  openCostsMinor: number; openInterestMinor: number;
  chargedInterestMinor: number; hasCompensation: boolean;
}> {
  const { rows } = await pool.query(
    `select
       coalesce(sum(amount_minor - paid_minor) filter (
         where kind in ('cost','compensation') and status = 'open'), 0)
         as open_costs,
       coalesce(sum(amount_minor - paid_minor) filter (
         where kind = 'interest' and status = 'open'), 0) as open_interest,
       coalesce(sum(amount_minor) filter (
         where kind = 'interest' and status <> 'cancelled'), 0)
         as charged_interest,
       bool_or(kind = 'compensation' and status <> 'cancelled')
         as has_compensation
       from collection_charges
      where organization_id = $1 and sales_invoice_id = $2`,
    [organizationId, invoiceId],
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    openCostsMinor: Number(row.open_costs),
    openInterestMinor: Number(row.open_interest),
    chargedInterestMinor: Number(row.charged_interest),
    hasCompensation: row.has_compensation === true,
  };
}

async function compensationPreview(
  pool: Pool, settings: CollectionSettings, row: ReceivableRow, asOf: string,
): Promise<{
  eur: number; amountMinor: number | null; fxRateDate: string | null;
  fxTableNo: string | null; fxMissing: boolean;
} | null> {
  if (
    !settings.includeCompensation || settings.interestKind !== "commercial" ||
    !row.buyerNip || asOf <= row.dueDate || row.openPrincipalMinor <= 0
  ) return null;
  const eur = compensationEur(row.grossMinor);
  const month = compensationRateMonth(row.dueDate);
  const { rows } = await pool.query(
    `select mid_rate, table_no, effective_date::text as effective_date
       from fx_rates
      where currency_code = 'EUR'
        and to_char(effective_date, 'YYYY-MM') = $1
      order by effective_date desc limit 1`,
    [month],
  );
  const fx = rows[0] as Record<string, unknown> | undefined;
  if (!fx) {
    return { eur, amountMinor: null, fxRateDate: null, fxTableNo: null, fxMissing: true };
  }
  const rateMicro = Math.round(Number(fx.mid_rate) * 1_000_000);
  return {
    eur,
    amountMinor: compensationPlnMinor(eur, rateMicro),
    fxRateDate: fx.effective_date as string,
    fxTableNo: fx.table_no as string,
    fxMissing: false,
  };
}

export interface CollectionItem {
  invoiceId: string; caseId: string | null; number: string;
  buyerName: string; buyerNip: string | null;
  counterpartyId: string | null; counterpartyEmail: string | null;
  issueDate: string; dueDate: string; daysOverdue: number;
  grossMinor: number; openPrincipalMinor: number;
  accruedInterestMinor: number | null; unchargedInterestMinor: number | null;
  interestRateMissing: string | null;
  openCostsMinor: number; openInterestChargesMinor: number;
  totalDueMinor: number;
  compensation: Awaited<ReturnType<typeof compensationPreview>>;
  caseStatus: string; pauseReason: string | null;
  pausedUntil: string | null; disputeNote: string | null;
  badDebt: ReturnType<typeof badDebtReliefEligible> & {
    status: string; period: string | null; vatMinor: number;
  };
}

async function toItem(
  pool: Pool, organizationId: string, settings: CollectionSettings,
  row: ReceivableRow, asOf: string,
): Promise<CollectionItem> {
  const sums = await chargeSums(pool, organizationId, row.invoiceId);
  const accrued = accruedInterest(row, asOf, interestKindFor(settings, row));
  const uncharged = accrued.ok
    ? Math.max(0, accrued.totalMinor - sums.chargedInterestMinor)
    : null;
  const compensation = sums.hasCompensation
    ? null
    : await compensationPreview(pool, settings, row, asOf);
  const relief = badDebtReliefEligible({
    dueDate: row.dueDate, issueDate: row.issueDate, asOf,
    openMinor: row.openPrincipalMinor,
  });
  // VAT share of the still-open part (proportional, grosze).
  const reliefVat = row.grossMinor > 0
    ? Math.round((row.vatMinor * row.openPrincipalMinor) / row.grossMinor)
    : 0;
  return {
    invoiceId: row.invoiceId, caseId: row.caseId, number: row.number,
    buyerName: row.buyerName, buyerNip: row.buyerNip,
    counterpartyId: row.counterpartyId,
    counterpartyEmail: row.counterpartyEmail,
    issueDate: row.issueDate, dueDate: row.dueDate,
    daysOverdue: Math.max(0, diffDays(row.dueDate, asOf)),
    grossMinor: row.grossMinor,
    openPrincipalMinor: row.openPrincipalMinor,
    accruedInterestMinor: accrued.ok ? accrued.totalMinor : null,
    unchargedInterestMinor: uncharged,
    interestRateMissing: accrued.ok
      ? null
      : `Brak zweryfikowanej stawki odsetek dla okresu ${accrued.missingFrom}–${accrued.missingTo} — uzupełnij obwieszczenie, SALDO nie ekstrapoluje stawek.`,
    openCostsMinor: sums.openCostsMinor,
    openInterestChargesMinor: sums.openInterestMinor,
    totalDueMinor:
      row.openPrincipalMinor + sums.openCostsMinor +
      sums.openInterestMinor + (uncharged ?? 0),
    compensation,
    caseStatus: row.caseStatus ?? "open",
    pauseReason: row.pauseReason, pausedUntil: row.pausedUntil,
    disputeNote: row.disputeNote,
    badDebt: {
      ...relief, status: row.badDebtStatus, period: row.badDebtPeriod,
      vatMinor: reliefVat,
    },
  };
}

export async function getCollections(
  pool: Pool, organizationId: string, asOf = today(),
) {
  const settings = await getSettings(pool, organizationId);
  const rows = await loadReceivables(pool, organizationId);
  const items: CollectionItem[] = [];
  for (const row of rows) {
    if (row.openPrincipalMinor <= 0 && !row.caseId) continue;
    const item = await toItem(pool, organizationId, settings, row, asOf);
    if (item.totalDueMinor <= 0 && item.caseStatus !== "paid") continue;
    items.push(item);
  }
  items.sort((a, b) => b.daysOverdue - a.daysOverdue || b.totalDueMinor - a.totalDueMinor);

  const [sequences, reminders, charges, payments, promises, installments,
    escalations, analytics] = await Promise.all([
    listSequences(pool, organizationId),
    pool.query(
      `select r.*, i.number as invoice_number
         from collection_reminders r
         join sales_invoices i on i.id = r.sales_invoice_id
        where r.organization_id = $1
        order by r.created_at desc limit 100`,
      [organizationId],
    ),
    pool.query(
      `select ch.*, i.number as invoice_number, d.evidence_id
         from collection_charges ch
         join sales_invoices i on i.id = ch.sales_invoice_id
         left join documents d on d.id = ch.document_id
        where ch.organization_id = $1
        order by ch.created_at desc limit 100`,
      [organizationId],
    ),
    pool.query(
      `select p.*, i.number as invoice_number
         from collection_payments p
         join sales_invoices i on i.id = p.sales_invoice_id
        where p.organization_id = $1
        order by p.paid_on desc, p.created_at desc limit 100`,
      [organizationId],
    ),
    pool.query(
      `select pr.*, i.number as invoice_number
         from collection_promises pr
         join collection_cases cc on cc.id = pr.case_id
         join sales_invoices i on i.id = cc.sales_invoice_id
        where pr.organization_id = $1
        order by pr.promised_date desc limit 100`,
      [organizationId],
    ),
    pool.query(
      `select ins.*, i.number as invoice_number
         from collection_installments ins
         join collection_cases cc on cc.id = ins.case_id
         join sales_invoices i on i.id = cc.sales_invoice_id
        where ins.organization_id = $1
        order by ins.due_date limit 200`,
      [organizationId],
    ),
    pool.query(
      `select e.*, i.number as invoice_number
         from collection_escalations e
         join collection_cases cc on cc.id = e.case_id
         join sales_invoices i on i.id = cc.sales_invoice_id
        where e.organization_id = $1
        order by e.created_at desc limit 50`,
      [organizationId],
    ),
    collectionsAnalytics(pool, organizationId, items, asOf),
  ]);

  return {
    asOf, settings, items, sequences,
    reminders: (reminders.rows as Record<string, unknown>[]).map((r) => ({
      id: r.id, invoiceId: r.sales_invoice_id, invoiceNumber: r.invoice_number,
      stepOffsetDays: r.step_offset_days, tone: r.tone,
      scheduledFor: dateText(r.scheduled_for), status: r.status,
      recipientEmail: r.recipient_email, subject: r.subject,
      sentAt: r.sent_at ? new Date(r.sent_at as string).toISOString() : null,
      error: r.error, skipReason: r.skip_reason,
      pcafeOperationId: r.pcafe_operation_id,
    })),
    charges: (charges.rows as Record<string, unknown>[]).map((r) => ({
      id: r.id, invoiceId: r.sales_invoice_id, invoiceNumber: r.invoice_number,
      kind: r.kind, amountMinor: Number(r.amount_minor),
      paidMinor: Number(r.paid_minor), status: r.status,
      periodFrom: dateText(r.period_from), periodTo: dateText(r.period_to),
      eurAmount: r.eur_amount, fxRateDate: dateText(r.fx_rate_date),
      fxTableNo: r.fx_table_no, evidenceId: r.evidence_id,
      proposalId: r.proposal_id, detail: r.detail,
    })),
    payments: (payments.rows as Record<string, unknown>[]).map((r) => ({
      id: r.id, invoiceId: r.sales_invoice_id, invoiceNumber: r.invoice_number,
      amountMinor: Number(r.amount_minor), paidOn: dateText(r.paid_on),
      source: r.source, allocation: r.allocation, note: r.note,
    })),
    promises: (promises.rows as Record<string, unknown>[]).map((r) => ({
      id: r.id, caseId: r.case_id, invoiceNumber: r.invoice_number,
      promisedDate: dateText(r.promised_date),
      amountMinor: r.amount_minor === null ? null : Number(r.amount_minor),
      note: r.note, status: r.status,
    })),
    installments: (installments.rows as Record<string, unknown>[]).map((r) => ({
      id: r.id, caseId: r.case_id, invoiceNumber: r.invoice_number,
      ordinal: r.ordinal, dueDate: dateText(r.due_date),
      amountMinor: Number(r.amount_minor), paidMinor: Number(r.paid_minor),
      status: r.status,
    })),
    escalations: (escalations.rows as Record<string, unknown>[]).map((r) => ({
      id: r.id, caseId: r.case_id, invoiceNumber: r.invoice_number,
      target: r.target, recipientName: r.recipient_name,
      evidenceId: r.evidence_id, status: r.status, package: r.package,
    })),
    analytics,
  };
}

async function collectionsAnalytics(
  pool: Pool, organizationId: string, items: CollectionItem[], asOf: string,
) {
  const aging = agingBuckets(
    items.map((i) => ({ dueDate: i.dueDate, openMinor: i.totalDueMinor })),
    asOf,
  );
  const { rows } = await pool.query(
    `select
       (select count(*)::int from collection_reminders
         where organization_id = $1 and status = 'sent') as reminders_sent,
       (select coalesce(sum(amount_minor),0) from collection_payments
         where organization_id = $1) as recovered_minor,
       (select count(*)::int from collection_promises
         where organization_id = $1 and status = 'kept') as promises_kept,
       (select count(*)::int from collection_promises
         where organization_id = $1 and status = 'broken') as promises_broken`,
    [organizationId],
  );
  const row = rows[0] as Record<string, unknown>;
  // Reminder effectiveness: payments recorded within 14 days after a
  // sent reminder for the same invoice.
  const eff = await pool.query(
    `select count(distinct r.id)::int as effective
       from collection_reminders r
       join collection_payments p
         on p.sales_invoice_id = r.sales_invoice_id
        and p.paid_on >= r.sent_at::date
        and p.paid_on <= r.sent_at::date + 14
      where r.organization_id = $1 and r.status = 'sent'`,
    [organizationId],
  );
  const remindersSent = Number(row.reminders_sent);
  const effective = Number(
    (eff.rows[0] as Record<string, unknown>).effective,
  );
  // DSO trend: open receivables vs revenue of last 90 days, plus the
  // same ratio reconstructed 30 days ago from issue/due dates is not
  // reliable without snapshots — report current DSO and overdue share.
  const revenue = await pool.query(
    `select coalesce(sum(coalesce(base_gross_minor, gross_minor)),0) as gross
       from sales_invoices
      where organization_id = $1 and document_type in ('invoice','settlement')
        and status in ('sent','accepted','imported','issued_offline')
        and issue_date > $2::date - 90 and issue_date <= $2::date`,
    [organizationId, asOf],
  );
  const revenue90 = Number((revenue.rows[0] as Record<string, unknown>).gross);
  const openTotal = items.reduce((s, i) => s + i.totalDueMinor, 0);
  const overdueTotal = items
    .filter((i) => i.daysOverdue > 0)
    .reduce((s, i) => s + i.totalDueMinor, 0);
  return {
    aging,
    openTotalMinor: openTotal,
    overdueTotalMinor: overdueTotal,
    overdueCount: items.filter((i) => i.daysOverdue > 0).length,
    remindersSent,
    remindersEffective: effective,
    reminderEffectivenessPct: remindersSent > 0
      ? Math.round((effective / remindersSent) * 100)
      : null,
    recoveredMinor: Number(row.recovered_minor),
    promisesKept: Number(row.promises_kept),
    promisesBroken: Number(row.promises_broken),
    dsoDays: revenue90 > 0
      ? Math.round((openTotal / revenue90) * 90)
      : null,
    badDebtEligibleCount: items.filter(
      (i) => i.badDebt.eligible && i.badDebt.status === "none",
    ).length,
    badDebtEligibleVatMinor: items
      .filter((i) => i.badDebt.eligible && i.badDebt.status === "none")
      .reduce((s, i) => s + i.badDebt.vatMinor, 0),
  };
}

function renderReminder(
  step: ReminderStep, item: CollectionItem, language: "pl" | "en",
): { subject: string; body: string } {
  const values = {
    numer: item.number,
    kwota: zl(item.openPrincipalMinor),
    termin: item.dueDate,
    kontrahent: item.buyerName,
    dni: String(item.daysOverdue),
    odsetki: zl(item.unchargedInterestMinor ?? 0),
    razem: zl(item.totalDueMinor),
  };
  return {
    subject: renderTemplate(
      language === "en" ? step.subjectEn : step.subjectPl, values,
    ),
    body: renderTemplate(
      language === "en" ? step.bodyEn : step.bodyPl, values,
    ),
  };
}

async function resolveSequence(
  pool: Pool, organizationId: string, counterpartyId: string | null,
): Promise<{ steps: ReminderStep[]; enabled: boolean }> {
  const sequences = await listSequences(pool, organizationId);
  const own = counterpartyId
    ? sequences.find((s) => s.counterpartyId === counterpartyId)
    : undefined;
  const chosen = own ?? sequences.find((s) => s.counterpartyId === null);
  return {
    steps: chosen?.steps ?? [...DEFAULT_REMINDER_STEPS],
    enabled: chosen?.enabled ?? true,
  };
}

async function organizationLanguage(
  pool: Pool, organizationId: string,
): Promise<"pl" | "en"> {
  const { rows } = await pool.query(
    `select language from organizations where id = $1`, [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const lang = (rows[0] as Record<string, unknown> | undefined)?.language;
  return lang === "en" ? "en" : "pl";
}

async function audit(
  pool: Pool, organizationId: string, actor: string,
  action: string, subject: string, details: Record<string, string>,
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId, actor, action, subject,
      occurredAt: new Date().toISOString(), details,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Human-initiated reminder send (direct SMTP / test capture). */
export async function sendReminderNow(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { invoiceId: string; stepOffsetDays?: number; recipientEmail?: string },
  asOf = today(),
) {
  const settings = await getSettings(pool, organizationId);
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const item = await toItem(pool, organizationId, settings, row, asOf);
  if (item.totalDueMinor <= 0) {
    throw new CollectionsError(409, "Należność jest rozliczona — przypomnienia nie wysłano.");
  }
  if (["disputed", "paused", "escalated"].includes(item.caseStatus)) {
    throw new CollectionsError(
      409,
      `Sprawa ma status ${item.caseStatus} — sekwencja wstrzymana, przypomnienia nie wysłano.`,
    );
  }
  const recipient = (input.recipientEmail ?? item.counterpartyEmail ?? "").trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) {
    throw new CollectionsError(
      400,
      "Brak prawidłowego adresu e-mail kontrahenta — uzupełnij kartę CRM albo podaj adres. SALDO nie zgaduje adresów.",
    );
  }
  const sequence = await resolveSequence(pool, organizationId, row.counterpartyId);
  const offset = input.stepOffsetDays ??
    [...sequence.steps]
      .filter((s) => addDays(row.dueDate, s.offsetDays) <= asOf)
      .at(-1)?.offsetDays ??
    sequence.steps[0]?.offsetDays ?? 7;
  const step = sequence.steps.find((s) => s.offsetDays === offset) ??
    sequence.steps.at(-1) as ReminderStep;
  const language = await organizationLanguage(pool, organizationId);
  const { subject, body } = renderReminder(step, item, language);
  const caseId = await ensureCase(pool, organizationId, row);

  const existing = await pool.query(
    `select id, status from collection_reminders
      where case_id = $1 and step_offset_days = $2`,
    [caseId, step.offsetDays],
  );
  if ((existing.rows[0] as Record<string, unknown> | undefined)?.status === "sent") {
    throw new CollectionsError(409, "Ten krok sekwencji został już wysłany — dziennik blokuje duplikat.");
  }
  const delivery = await sendAuthEmail({ to: recipient, subject, text: body });
  const status = delivery.status === "sent" || delivery.status === "captured-test"
    ? "sent" : "failed";
  const { rows } = await pool.query(
    `insert into collection_reminders
       (organization_id, case_id, sales_invoice_id, step_offset_days, tone,
        scheduled_for, status, recipient_email, subject, body, sent_at, error)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
             case when $7 = 'sent' then now() else null end, $11)
     on conflict (case_id, step_offset_days) do update set
       status = excluded.status, recipient_email = excluded.recipient_email,
       subject = excluded.subject, body = excluded.body,
       sent_at = excluded.sent_at, error = excluded.error
     returning id`,
    [organizationId, caseId, row.invoiceId, step.offsetDays, step.tone,
     addDays(row.dueDate, step.offsetDays), status, recipient, subject, body,
     delivery.status === "not_configured"
       ? "Brak konfiguracji SMTP — przypomnienia nie wysłano (bez atrap)."
       : delivery.status === "failed" ? "Wysyłka SMTP nie powiodła się." : null],
  );
  await audit(pool, organizationId, actorUserId,
    status === "sent" ? "collections.reminder.sent" : "collections.reminder.failed",
    row.invoiceId,
    { step: String(step.offsetDays), recipient, delivery: delivery.status });
  if (status !== "sent") {
    throw new CollectionsError(
      503,
      delivery.status === "not_configured"
        ? "Brak konfiguracji SMTP — przypomnienia nie wysłano (bez atrap). Dziennik odnotował próbę."
        : "Wysyłka przypomnienia nie powiodła się — dziennik odnotował próbę.",
    );
  }
  return {
    reminderId: (rows[0] as { id: string }).id,
    status, delivery: delivery.status, recipient, subject,
  };
}

/**
 * Scheduler scan (OPERATOR collections-run): due steps become PCAFE
 * operations; earlier due steps are skipped as superseded; paid /
 * promised / disputed / paused / installment cases stop the sequence.
 */
export async function runCollections(
  pool: Pool, organizationId: string, actorUserId: string, asOf = today(),
) {
  const settings = await getSettings(pool, organizationId);
  if (!settings.enabled) {
    return {
      enabled: false, scanned: 0, operationsCreated: 0,
      skipped: 0, stopped: 0,
      note: "Windykacja wyłączona w ustawieniach — nic nie wysłano ani nie zakolejkowano.",
    };
  }
  await evaluatePromises(pool, organizationId, asOf);
  const rows = await loadReceivables(pool, organizationId);
  const language = await organizationLanguage(pool, organizationId);
  let operationsCreated = 0;
  let skipped = 0;
  let stopped = 0;
  const { createOperation } = await import("@/server/autonomy/service");

  for (const row of rows) {
    const item = await toItem(pool, organizationId, settings, row, asOf);
    const sequence = await resolveSequence(pool, organizationId, row.counterpartyId);
    if (!sequence.enabled) continue;
    const dueSteps = sequence.steps.filter(
      (s) => addDays(row.dueDate, s.offsetDays) <= asOf,
    );
    if (dueSteps.length === 0) continue;
    const caseId = await ensureCase(pool, organizationId, row);

    const stopReason =
      item.totalDueMinor <= 0 ? "Należność rozliczona — sekwencja zatrzymana."
      : item.caseStatus === "disputed" ? "Spór z kontrahentem — sekwencja wstrzymana."
      : item.caseStatus === "paused" &&
          (!item.pausedUntil || item.pausedUntil >= asOf)
        ? `Wstrzymanie windykacji${item.pauseReason ? `: ${item.pauseReason}` : ""}.`
      : item.caseStatus === "installments" ? "Plan ratalny — sekwencja wstrzymana."
      : item.caseStatus === "escalated" ? "Sprawa przekazana do eskalacji."
      : null;
    const promise = await pool.query(
      `select id from collection_promises
        where case_id = $1 and status = 'open' and promised_date >= $2::date`,
      [caseId, asOf],
    );
    const finalStop = stopReason ??
      (promise.rows.length > 0
        ? "Aktywna obietnica płatności — sekwencja wstrzymana do terminu obietnicy."
        : null);

    if (finalStop) {
      for (const step of dueSteps) {
        const res = await pool.query(
          `insert into collection_reminders
             (organization_id, case_id, sales_invoice_id, step_offset_days,
              tone, scheduled_for, status, skip_reason)
           values ($1,$2,$3,$4,$5,$6,'skipped',$7)
           on conflict (case_id, step_offset_days) do nothing`,
          [organizationId, caseId, row.invoiceId, step.offsetDays, step.tone,
           addDays(row.dueDate, step.offsetDays), finalStop],
        );
        if ((res.rowCount ?? 0) > 0) stopped += 1;
      }
      if (item.totalDueMinor <= 0) {
        await pool.query(
          `update collection_cases set status = 'paid', updated_at = now()
            where id = $1 and status not in ('paid','closed')`,
          [caseId],
        );
      }
      continue;
    }

    const latest = dueSteps.at(-1) as ReminderStep;
    for (const step of dueSteps.slice(0, -1)) {
      const res = await pool.query(
        `insert into collection_reminders
           (organization_id, case_id, sales_invoice_id, step_offset_days,
            tone, scheduled_for, status, skip_reason)
         values ($1,$2,$3,$4,$5,$6,'skipped',$7)
         on conflict (case_id, step_offset_days) do nothing`,
        [organizationId, caseId, row.invoiceId, step.offsetDays, step.tone,
         addDays(row.dueDate, step.offsetDays),
         "Krok pominięty — późniejszy krok sekwencji jest już wymagalny (bez wysyłki zaległych przypomnień hurtowo)."],
      );
      if ((res.rowCount ?? 0) > 0) skipped += 1;
    }

    const existing = await pool.query(
      `select id, status from collection_reminders
        where case_id = $1 and step_offset_days = $2`,
      [caseId, latest.offsetDays],
    );
    if (existing.rows.length > 0) continue;
    const recipient = item.counterpartyEmail ?? "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) {
      await pool.query(
        `insert into collection_reminders
           (organization_id, case_id, sales_invoice_id, step_offset_days,
            tone, scheduled_for, status, skip_reason)
         values ($1,$2,$3,$4,$5,$6,'skipped',$7)
         on conflict (case_id, step_offset_days) do nothing`,
        [organizationId, caseId, row.invoiceId, latest.offsetDays, latest.tone,
         addDays(row.dueDate, latest.offsetDays),
         "Brak adresu e-mail kontrahenta w CRM — przypomnienia nie utworzono."],
      );
      skipped += 1;
      continue;
    }
    const { subject, body } = renderReminder(latest, item, language);
    const inserted = await pool.query(
      `insert into collection_reminders
         (organization_id, case_id, sales_invoice_id, step_offset_days, tone,
          scheduled_for, status, recipient_email, subject, body)
       values ($1,$2,$3,$4,$5,$6,'pending-approval',$7,$8,$9)
       on conflict (case_id, step_offset_days) do nothing
       returning id`,
      [organizationId, caseId, row.invoiceId, latest.offsetDays, latest.tone,
       addDays(row.dueDate, latest.offsetDays), recipient, subject, body],
    );
    if (!inserted.rows[0]) continue;
    const reminderId = (inserted.rows[0] as { id: string }).id;
    try {
      const result = await createOperation(pool, {
        organizationId,
        actorUserId: actorUserId === "agent:operator" ? null : actorUserId,
        createdByKind: "agent",
        action: "send-receivable-reminder",
        subjectId: row.invoiceId,
        params: {
          recipientEmail: recipient,
          draftSubject: subject,
          draftBody: body,
          amountMinor: item.totalDueMinor,
          collectionReminderId: reminderId,
        },
        justification:
          `Krok sekwencji windykacyjnej ${latest.offsetDays} dni względem terminu faktury ${row.number}; do zapłaty ${zl(item.totalDueMinor)}.`,
        idempotencyKey: `collections:${caseId}:${latest.offsetDays}`,
      });
      await pool.query(
        `update collection_reminders set pcafe_operation_id = $2 where id = $1`,
        [reminderId, result.operation.id],
      );
      if (result.created) operationsCreated += 1;
    } catch (error) {
      await pool.query(
        `update collection_reminders
            set status = 'failed', error = $2 where id = $1`,
        [reminderId, error instanceof Error ? error.message : String(error)],
      );
    }
  }
  return {
    enabled: true, scanned: rows.length, operationsCreated, skipped, stopped,
    note: "Wymagalne kroki utworzyły operacje PCAFE — wysyłka wymaga mandatu albo akceptacji człowieka na ekranie Autonomia.",
  };
}

async function evaluatePromises(
  pool: Pool, organizationId: string, asOf: string,
) {
  const { rows } = await pool.query(
    `select pr.id, pr.case_id, pr.promised_date::text as promised_date,
            pr.amount_minor, pr.created_at,
            cc.sales_invoice_id
       from collection_promises pr
       join collection_cases cc on cc.id = pr.case_id
      where pr.organization_id = $1 and pr.status = 'open'
        and pr.promised_date < $2::date`,
    [organizationId, asOf],
  );
  for (const row of rows as Record<string, unknown>[]) {
    const paid = await pool.query(
      `select coalesce(sum(amount_minor),0) as total
         from collection_payments
        where case_id = $1 and paid_on <= $2::date
          and created_at >= $3`,
      [row.case_id, row.promised_date, row.created_at],
    );
    const paidMinor = Number((paid.rows[0] as Record<string, unknown>).total);
    const promised = row.amount_minor === null
      ? null : Number(row.amount_minor);
    const kept = promised === null ? paidMinor > 0 : paidMinor >= promised;
    await pool.query(
      `update collection_promises
          set status = $2, resolved_at = now() where id = $1`,
      [row.id, kept ? "kept" : "broken"],
    );
    await pool.query(
      `update collection_cases
          set status = case when status = 'promised' then 'open' else status end,
              updated_at = now()
        where id = $1`,
      [row.case_id],
    );
  }
}

function xmlEscape(s: string): string {
  return esc(s);
}

async function insertProposal(
  pool: Pool, organizationId: string,
  input: {
    sourceKey: string; invoiceId: string; amountMinor: number;
    creditAccount: string; description: string; justification: string;
    evidenceId: string; counterpartyLabel: string; entryDate: string;
  },
): Promise<string | null> {
  const lines = [
    { accountCode: "200", debitMinor: input.amountMinor, creditMinor: 0 },
    { accountCode: input.creditAccount, debitMinor: 0, creditMinor: input.amountMinor },
  ];
  const { rows } = await pool.query(
    `insert into posting_proposals
       (organization_id, source_type, source_id, source_key, period,
        entry_date, description, lines, justification, evidence, confidence,
        counterparty_key, counterparty_label, cost_account_code)
     values ($1,'collection-charge',$2,$3,$4,$5,$6,$7,$8,$9,1,null,$10,null)
     on conflict (organization_id, source_key)
       where status in ('proposed','approved','posted') do nothing
     returning id`,
    [organizationId, input.invoiceId, input.sourceKey,
     input.entryDate.slice(0, 7), input.entryDate, input.description,
     JSON.stringify(lines), input.justification,
     JSON.stringify([{ kind: "document", evidenceId: input.evidenceId }]),
     input.counterpartyLabel],
  );
  return (rows[0] as { id: string } | undefined)?.id ?? null;
}

/** Interest note (+ optional art. 10 compensation) with Evidence ID. */
export async function issueInterestNote(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { invoiceId: string; includeCompensation?: boolean },
  asOf = today(),
) {
  const settings = await getSettings(pool, organizationId);
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const item = await toItem(pool, organizationId, settings, row, asOf);
  if (item.interestRateMissing) {
    throw new CollectionsError(422, item.interestRateMissing);
  }
  const interestMinor = item.unchargedInterestMinor ?? 0;
  const wantCompensation = input.includeCompensation === true;
  let compensationMinor = 0;
  if (wantCompensation) {
    if (!item.compensation) {
      throw new CollectionsError(
        422,
        "Rekompensata art. 10 nie przysługuje albo została już naliczona (transakcja handlowa B2B, po terminie, włączona w ustawieniach).",
      );
    }
    if (item.compensation.fxMissing || item.compensation.amountMinor === null) {
      throw new CollectionsError(
        422,
        `Brak kursu EUR NBP z ostatniego dnia roboczego miesiąca poprzedzającego wymagalność (${compensationRateMonth(row.dueDate)}) w cache — odśwież kursy NBP. SALDO nie zgaduje kursu.`,
      );
    }
    compensationMinor = item.compensation.amountMinor;
  }
  if (interestMinor <= 0 && compensationMinor <= 0) {
    throw new CollectionsError(409, "Brak nienaliczonych odsetek ani rekompensaty do wystawienia noty.");
  }
  const caseId = await ensureCase(pool, organizationId, row);
  const accrued = accruedInterest(row, asOf, interestKindFor(settings, row));
  const segments = accrued.ok ? accrued.segments : [];
  const totalMinor = interestMinor + compensationMinor;
  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<NotaOdsetkowa>`,
    `  <NumerFaktury>${xmlEscape(row.number)}</NumerFaktury>`,
    `  <Kontrahent>${xmlEscape(row.buyerName)}</Kontrahent>`,
    `  <TerminPlatnosci>${row.dueDate}</TerminPlatnosci>`,
    `  <DataWystawienia>${asOf}</DataWystawienia>`,
    `  <OdsetkiGrosze>${interestMinor}</OdsetkiGrosze>`,
    `  <RekompensataGrosze>${compensationMinor}</RekompensataGrosze>`,
    `  <RazemGrosze>${totalMinor}</RazemGrosze>`,
    `  <Segmenty>${xmlEscape(JSON.stringify(segments))}</Segmenty>`,
    `</NotaOdsetkowa>`,
  ].join("\n");
  const stored = await storeDocumentBytes(pool, {
    organizationId, actorUserId, kind: "interest-note",
    source: "collections",
    filename: `nota-odsetkowa-${row.number.replace(/[^\w-]+/g, "_")}-${asOf}.xml`,
    bytes: new TextEncoder().encode(xml),
    auditAction: "collections.interest_note.issued",
    auditDetails: { invoiceId: row.invoiceId, totalMinor: String(totalMinor) },
  });
  const chargeIds: string[] = [];
  let proposalId: string | null = null;
  if (interestMinor > 0) {
    const { rows } = await pool.query(
      `insert into collection_charges
         (organization_id, case_id, sales_invoice_id, kind, amount_minor,
          period_from, period_to, detail, document_id, created_by)
       values ($1,$2,$3,'interest',$4,$5,$6,$7,$8,'human') returning id`,
      [organizationId, caseId, row.invoiceId, interestMinor,
       addDays(row.dueDate, 1), asOf,
       JSON.stringify({ segments, kind: interestKindFor(settings, row) }),
       stored.id],
    );
    chargeIds.push((rows[0] as { id: string }).id);
  }
  if (compensationMinor > 0 && item.compensation) {
    const { rows } = await pool.query(
      `insert into collection_charges
         (organization_id, case_id, sales_invoice_id, kind, amount_minor,
          eur_amount, fx_rate_micro, fx_rate_date, fx_table_no, detail,
          document_id, created_by)
       values ($1,$2,$3,'compensation',$4,$5,$6,$7,$8,$9,$10,'human')
       returning id`,
      [organizationId, caseId, row.invoiceId, compensationMinor,
       item.compensation.eur,
       Math.round((compensationMinor / item.compensation.eur / 100) * 1_000_000),
       item.compensation.fxRateDate, item.compensation.fxTableNo,
       JSON.stringify({ basis: "art. 10 ustawy z 8.03.2013" }), stored.id],
    );
    chargeIds.push((rows[0] as { id: string }).id);
  }
  proposalId = await insertProposal(pool, organizationId, {
    sourceKey: `collection-note:${stored.id}`,
    invoiceId: row.invoiceId, amountMinor: totalMinor,
    creditAccount: "750",
    description: `Nota odsetkowa do faktury ${row.number}`,
    justification:
      `Odsetki za opóźnienie ${zl(interestMinor)}` +
      (compensationMinor > 0
        ? ` i rekompensata art. 10 ${zl(compensationMinor)}` : "") +
      `; dowód ${stored.evidenceId}. Księgowanie wymaga zatwierdzenia człowieka albo mandatu.`,
    evidenceId: stored.evidenceId,
    counterpartyLabel: row.buyerName, entryDate: asOf,
  });
  if (proposalId) {
    await pool.query(
      `update collection_charges set proposal_id = $2 where id = any($1::uuid[])`,
      [chargeIds, proposalId],
    );
  }
  return {
    chargeIds, interestMinor, compensationMinor, totalMinor,
    evidenceId: stored.evidenceId, documentId: stored.id, proposalId,
  };
}

export async function addCostCharge(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { invoiceId: string; amountMinor: number; note?: string },
) {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new CollectionsError(400, "Koszt windykacji musi być dodatnią kwotą w groszach.");
  }
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const caseId = await ensureCase(pool, organizationId, row);
  const { rows } = await pool.query(
    `insert into collection_charges
       (organization_id, case_id, sales_invoice_id, kind, amount_minor, detail)
     values ($1,$2,$3,'cost',$4,$5) returning id`,
    [organizationId, caseId, row.invoiceId, input.amountMinor,
     JSON.stringify({ note: input.note ?? null })],
  );
  await audit(pool, organizationId, actorUserId, "collections.cost.added",
    row.invoiceId, { amountMinor: String(input.amountMinor) });
  return { chargeId: (rows[0] as { id: string }).id };
}

/** Record a (partial) payment with configured allocation order. */
export async function recordPayment(
  pool: Pool, organizationId: string, actorUserId: string,
  input: {
    invoiceId: string; amountMinor: number; paidOn?: string;
    note?: string; allocationOrder?: string;
  },
) {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new CollectionsError(400, "Wpłata musi być dodatnią kwotą w groszach.");
  }
  const paidOn = input.paidOn ?? today();
  const settings = await getSettings(pool, organizationId);
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const item = await toItem(pool, organizationId, settings, row, paidOn);
  const allocation = allocatePayment({
    amountMinor: input.amountMinor,
    openCostsMinor: item.openCostsMinor,
    openInterestMinor:
      item.openInterestChargesMinor + (item.unchargedInterestMinor ?? 0),
    openPrincipalMinor: item.openPrincipalMinor,
    order: input.allocationOrder ?? settings.allocationOrder,
  });
  const caseId = await ensureCase(pool, organizationId, row);

  // Materialize allocated uncharged interest as a paid charge so the
  // accrued-vs-charged ledger stays exact.
  const unchargedAllocated = Math.max(
    0,
    allocation.interestMinor - item.openInterestChargesMinor,
  );
  if (unchargedAllocated > 0) {
    await pool.query(
      `insert into collection_charges
         (organization_id, case_id, sales_invoice_id, kind, amount_minor,
          paid_minor, period_from, period_to, detail, status, created_by)
       values ($1,$2,$3,'interest',$4,$4,$5,$6,$7,'paid','payment-allocation')`,
      [organizationId, caseId, row.invoiceId, unchargedAllocated,
       addDays(row.dueDate, 1), paidOn,
       JSON.stringify({ source: "payment-allocation" })],
    );
  }
  // Apply cost/interest allocations to open charges, oldest first.
  let remainingCosts = allocation.costsMinor;
  let remainingInterest = Math.min(
    allocation.interestMinor, item.openInterestChargesMinor,
  );
  const openCharges = await pool.query(
    `select id, kind, amount_minor, paid_minor from collection_charges
      where organization_id = $1 and sales_invoice_id = $2
        and status = 'open'
      order by created_at`,
    [organizationId, row.invoiceId],
  );
  for (const charge of openCharges.rows as Record<string, unknown>[]) {
    const open = Number(charge.amount_minor) - Number(charge.paid_minor);
    const bucket = charge.kind === "interest" ? "interest" : "costs";
    const available = bucket === "interest" ? remainingInterest : remainingCosts;
    const take = Math.min(open, available);
    if (take <= 0) continue;
    if (bucket === "interest") remainingInterest -= take;
    else remainingCosts -= take;
    await pool.query(
      `update collection_charges
          set paid_minor = paid_minor + $2,
              status = case when paid_minor + $2 >= amount_minor
                            then 'paid' else 'open' end
        where id = $1`,
      [charge.id, take],
    );
  }

  const { rows } = await pool.query(
    `insert into collection_payments
       (organization_id, case_id, sales_invoice_id, amount_minor, paid_on,
        source, allocation, note, created_by)
     values ($1,$2,$3,$4,$5,'manual',$6,$7,$8) returning id`,
    [organizationId, caseId, row.invoiceId, input.amountMinor, paidOn,
     JSON.stringify(allocation), input.note ?? null, actorUserId],
  );
  // Installments: apply payment to earliest open installments.
  let remainingInstallment = input.amountMinor;
  const installments = await pool.query(
    `select id, amount_minor, paid_minor from collection_installments
      where case_id = $1 and status in ('open','overdue')
      order by ordinal`,
    [caseId],
  );
  for (const inst of installments.rows as Record<string, unknown>[]) {
    if (remainingInstallment <= 0) break;
    const open = Number(inst.amount_minor) - Number(inst.paid_minor);
    const take = Math.min(open, remainingInstallment);
    remainingInstallment -= take;
    await pool.query(
      `update collection_installments
          set paid_minor = paid_minor + $2,
              status = case when paid_minor + $2 >= amount_minor
                            then 'paid' else status end
        where id = $1`,
      [inst.id, take],
    );
  }

  const afterRow = await findReceivable(pool, organizationId, input.invoiceId);
  const after = await toItem(pool, organizationId, settings, afterRow, paidOn);
  const settled = after.totalDueMinor <= 0;
  if (settled) {
    await pool.query(
      `update collection_cases set status = 'paid', updated_at = now()
        where id = $1`,
      [caseId],
    );
    await pool.query(
      `update collection_reminders
          set status = 'cancelled',
              skip_reason = 'Należność rozliczona — sekwencja zatrzymana.'
        where case_id = $1 and status in ('queued','pending-approval')`,
      [caseId],
    );
  }
  await evaluatePromises(pool, organizationId, addDays(paidOn, 1));
  await audit(pool, organizationId, actorUserId, "collections.payment.recorded",
    row.invoiceId,
    { amountMinor: String(input.amountMinor), settled: String(settled) });
  return {
    paymentId: (rows[0] as { id: string }).id,
    allocation, settled, totalDueAfterMinor: after.totalDueMinor,
  };
}

export async function setCaseState(
  pool: Pool, organizationId: string, actorUserId: string,
  input: {
    invoiceId: string;
    action: "promise" | "dispute" | "pause" | "resume" | "close";
    promisedDate?: string; amountMinor?: number | null;
    note?: string; pausedUntil?: string | null;
    publicHealthcareDebtor?: boolean;
  },
) {
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const caseId = await ensureCase(pool, organizationId, row);
  if (input.publicHealthcareDebtor !== undefined) {
    await pool.query(
      `update collection_cases set public_healthcare_debtor = $2,
         updated_at = now() where id = $1`,
      [caseId, input.publicHealthcareDebtor],
    );
  }
  let promiseId: string | null = null;
  switch (input.action) {
    case "promise": {
      if (!input.promisedDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.promisedDate)) {
        throw new CollectionsError(400, "Obietnica płatności wymaga daty (YYYY-MM-DD).");
      }
      const { rows } = await pool.query(
        `insert into collection_promises
           (organization_id, case_id, promised_date, amount_minor, note, created_by)
         values ($1,$2,$3,$4,$5,$6) returning id`,
        [organizationId, caseId, input.promisedDate,
         input.amountMinor ?? null, input.note ?? null, actorUserId],
      );
      promiseId = (rows[0] as { id: string }).id;
      await pool.query(
        `update collection_cases set status = 'promised', updated_at = now()
          where id = $1`, [caseId],
      );
      break;
    }
    case "dispute":
      await pool.query(
        `update collection_cases
            set status = 'disputed', dispute_note = $2, updated_at = now()
          where id = $1`, [caseId, input.note ?? null],
      );
      break;
    case "pause":
      await pool.query(
        `update collection_cases
            set status = 'paused', pause_reason = $2, paused_until = $3,
                updated_at = now()
          where id = $1`,
        [caseId, input.note ?? null, input.pausedUntil ?? null],
      );
      break;
    case "resume":
      await pool.query(
        `update collection_cases
            set status = 'open', pause_reason = null, paused_until = null,
                dispute_note = null, updated_at = now()
          where id = $1`, [caseId],
      );
      break;
    case "close":
      await pool.query(
        `update collection_cases set status = 'closed', updated_at = now()
          where id = $1`, [caseId],
      );
      break;
    default:
      throw new CollectionsError(400, "Nieznana akcja sprawy windykacyjnej.");
  }
  await audit(pool, organizationId, actorUserId,
    `collections.case.${input.action}`, row.invoiceId, {});
  return { caseId, promiseId, action: input.action };
}

export async function createInstallmentPlan(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { invoiceId: string; count: number; firstDueDate: string },
  asOf = today(),
) {
  const settings = await getSettings(pool, organizationId);
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const item = await toItem(pool, organizationId, settings, row, asOf);
  if (item.totalDueMinor <= 0) {
    throw new CollectionsError(409, "Należność rozliczona — plan ratalny niepotrzebny.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.firstDueDate)) {
    throw new CollectionsError(400, "Plan ratalny wymaga daty pierwszej raty.");
  }
  const caseId = await ensureCase(pool, organizationId, row);
  const schedule = installmentSchedule({
    totalMinor: item.totalDueMinor, count: input.count,
    firstDueDate: input.firstDueDate,
  });
  await pool.query(
    `update collection_installments set status = 'cancelled'
      where case_id = $1 and status in ('open','overdue')`,
    [caseId],
  );
  for (const inst of schedule) {
    await pool.query(
      `insert into collection_installments
         (organization_id, case_id, ordinal, due_date, amount_minor)
       values ($1,$2,$3,$4,$5)
       on conflict (case_id, ordinal) do update set
         due_date = excluded.due_date,
         amount_minor = excluded.amount_minor,
         paid_minor = 0, status = 'open'`,
      [organizationId, caseId, inst.ordinal, inst.dueDate, inst.amountMinor],
    );
  }
  await pool.query(
    `update collection_cases set status = 'installments', updated_at = now()
      where id = $1`, [caseId],
  );
  await audit(pool, organizationId, actorUserId,
    "collections.installments.created", row.invoiceId,
    { count: String(schedule.length), totalMinor: String(item.totalDueMinor) });
  return { caseId, schedule, totalMinor: item.totalDueMinor };
}

/** Pre-court demand letter: printable HTML + XML evidence document. */
export async function generateDemandLetter(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { invoiceId: string; paymentDays?: number },
  asOf = today(),
) {
  const settings = await getSettings(pool, organizationId);
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const item = await toItem(pool, organizationId, settings, row, asOf);
  const org = await pool.query(
    `select legal_name, nip from organizations where id = $1`, [organizationId],
  );
  const orgName = (org.rows[0] as Record<string, unknown>)?.legal_name as string ?? "Wierzyciel";
  const payBy = addDays(asOf, Math.min(30, Math.max(1, input.paymentDays ?? 7)));
  const lines = [
    [`Faktura ${row.number} (termin ${row.dueDate})`, item.openPrincipalMinor],
    ["Odsetki za opóźnienie (nienaliczone)", item.unchargedInterestMinor ?? 0],
    ["Odsetki naliczone notą (otwarte)", item.openInterestChargesMinor],
    ["Koszty i rekompensata (otwarte)", item.openCostsMinor],
  ] as const;
  const html = `<!doctype html><html lang="pl"><head><meta charset="utf-8">
<title>Wezwanie do zapłaty — ${esc(row.number)}</title>
<style>body{font-family:Georgia,serif;max-width:720px;margin:40px auto;color:#111}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #999;padding:8px;text-align:left}
td:last-child,th:last-child{text-align:right}@media print{button{display:none}}</style></head>
<body><h1>Przedsądowe wezwanie do zapłaty</h1>
<p>${esc(orgName)} wzywa <strong>${esc(row.buyerName)}</strong>${row.buyerNip ? ` (NIP ${esc(row.buyerNip)})` : ""}
do zapłaty należności z faktury <strong>${esc(row.number)}</strong> w terminie do <strong>${payBy}</strong>.</p>
<table><tr><th>Pozycja</th><th>Kwota</th></tr>
${lines.map(([label, amount]) => `<tr><td>${esc(label)}</td><td>${esc(zl(amount))}</td></tr>`).join("")}
<tr><td><strong>Razem do zapłaty</strong></td><td><strong>${esc(zl(item.totalDueMinor))}</strong></td></tr></table>
<p>Faktura jest ${item.daysOverdue} dni po terminie płatności. Odsetki naliczane są dalej do dnia zapłaty.
Brak zapłaty w wyznaczonym terminie może skutkować przekazaniem sprawy do windykacji zewnętrznej
albo na drogę sądową i obciążeniem dodatkowymi kosztami.</p>
<p>Data wystawienia: ${asOf}. Dokument wygenerowany przez SALDO; wydrukuj do PDF z przeglądarki.</p>
</body></html>`;
  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<WezwanieDoZaplaty>`,
    `  <Wierzyciel>${xmlEscape(orgName)}</Wierzyciel>`,
    `  <Dluznik>${xmlEscape(row.buyerName)}</Dluznik>`,
    `  <NumerFaktury>${xmlEscape(row.number)}</NumerFaktury>`,
    `  <TerminPlatnosci>${row.dueDate}</TerminPlatnosci>`,
    `  <ZaplatyDo>${payBy}</ZaplatyDo>`,
    `  <RazemGrosze>${item.totalDueMinor}</RazemGrosze>`,
    `</WezwanieDoZaplaty>`,
  ].join("\n");
  const stored = await storeDocumentBytes(pool, {
    organizationId, actorUserId, kind: "demand-letter",
    source: "collections",
    filename: `wezwanie-${row.number.replace(/[^\w-]+/g, "_")}-${asOf}.xml`,
    bytes: new TextEncoder().encode(xml),
    auditAction: "collections.demand.generated",
    auditDetails: { invoiceId: row.invoiceId, totalMinor: String(item.totalDueMinor) },
  });
  return {
    html, evidenceId: stored.evidenceId, documentId: stored.id,
    totalDueMinor: item.totalDueMinor, payBy,
  };
}

/** Escalation evidence package for external collector / lawyer. */
export async function escalateCase(
  pool: Pool, organizationId: string, actorUserId: string,
  input: {
    invoiceId: string;
    target: "external-collector" | "lawyer" | "court";
    recipientName?: string;
  },
  asOf = today(),
) {
  if (!["external-collector", "lawyer", "court"].includes(input.target)) {
    throw new CollectionsError(400, "Cel eskalacji: external-collector, lawyer albo court.");
  }
  const settings = await getSettings(pool, organizationId);
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const item = await toItem(pool, organizationId, settings, row, asOf);
  const caseId = await ensureCase(pool, organizationId, row);
  const [reminders, charges, payments, promises, invoiceDoc] =
    await Promise.all([
      pool.query(
        `select step_offset_days, status, scheduled_for::text as scheduled_for,
                sent_at, recipient_email, subject
           from collection_reminders where case_id = $1 order by step_offset_days`,
        [caseId],
      ),
      pool.query(
        `select kind, amount_minor, paid_minor, status, period_from::text as period_from,
                period_to::text as period_to
           from collection_charges where case_id = $1 order by created_at`,
        [caseId],
      ),
      pool.query(
        `select amount_minor, paid_on::text as paid_on, allocation, source
           from collection_payments where case_id = $1 order by paid_on`,
        [caseId],
      ),
      pool.query(
        `select promised_date::text as promised_date, amount_minor, status
           from collection_promises where case_id = $1 order by promised_date`,
        [caseId],
      ),
      pool.query(
        `select d.evidence_id, i.ksef_number from sales_invoices i
           left join documents d on d.id = i.xml_document_id
          where i.id = $1`,
        [row.invoiceId],
      ),
    ]);
  const pkg = {
    generatedAt: new Date().toISOString(),
    target: input.target,
    recipientName: input.recipientName ?? null,
    invoice: {
      number: row.number, issueDate: row.issueDate, dueDate: row.dueDate,
      grossMinor: row.grossMinor, openPrincipalMinor: item.openPrincipalMinor,
      totalDueMinor: item.totalDueMinor, daysOverdue: item.daysOverdue,
      evidenceId:
        (invoiceDoc.rows[0] as Record<string, unknown>)?.evidence_id ?? null,
      ksefNumber:
        (invoiceDoc.rows[0] as Record<string, unknown>)?.ksef_number ?? null,
    },
    debtor: { name: row.buyerName, nip: row.buyerNip },
    interest: {
      accruedMinor: item.accruedInterestMinor,
      unchargedMinor: item.unchargedInterestMinor,
      rateMissing: item.interestRateMissing,
    },
    reminders: reminders.rows,
    charges: charges.rows,
    payments: payments.rows,
    promises: promises.rows,
    badDebtRelief: item.badDebt,
    note: "Pakiet dowodów PCAFE: SALDO przygotowuje przekazanie, nie wysyła go samo — wysyłka do windykatora/prawnika wymaga człowieka.",
  };
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<PakietEskalacji>${xmlEscape(JSON.stringify(pkg))}</PakietEskalacji>`;
  const stored = await storeDocumentBytes(pool, {
    organizationId, actorUserId, kind: "escalation-package",
    source: "collections",
    filename: `eskalacja-${row.number.replace(/[^\w-]+/g, "_")}-${asOf}.xml`,
    bytes: new TextEncoder().encode(xml),
    auditAction: "collections.escalation.prepared",
    auditDetails: { invoiceId: row.invoiceId, target: input.target },
  });
  const { rows } = await pool.query(
    `insert into collection_escalations
       (organization_id, case_id, target, recipient_name, package,
        document_id, evidence_id, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [organizationId, caseId, input.target, input.recipientName ?? null,
     JSON.stringify(pkg), stored.id, stored.evidenceId, actorUserId],
  );
  await pool.query(
    `update collection_cases
        set status = 'escalated', escalated_to = $2, escalated_at = now(),
            updated_at = now()
      where id = $1`,
    [caseId, input.target],
  );
  return {
    escalationId: (rows[0] as { id: string }).id,
    evidenceId: stored.evidenceId, package: pkg,
  };
}

/** Mark VAT bad-debt relief applied / reversed; data for JPK correction. */
export async function setBadDebtRelief(
  pool: Pool, organizationId: string, actorUserId: string,
  input: { invoiceId: string; action: "apply" | "reverse"; period?: string },
  asOf = today(),
) {
  const settings = await getSettings(pool, organizationId);
  const row = await findReceivable(pool, organizationId, input.invoiceId);
  const item = await toItem(pool, organizationId, settings, row, asOf);
  const caseId = await ensureCase(pool, organizationId, row);
  if (input.action === "apply") {
    if (!item.badDebt.eligible) {
      throw new CollectionsError(422, `Ulga na złe długi niedostępna: ${item.badDebt.reason}`);
    }
    const period = input.period ?? item.badDebt.reliefDate.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(period)) {
      throw new CollectionsError(400, "Okres korekty JPK musi mieć format YYYY-MM.");
    }
    await pool.query(
      `update collection_cases
          set bad_debt_relief_status = 'applied',
              bad_debt_relief_period = $2,
              bad_debt_relief_vat_minor = $3, updated_at = now()
        where id = $1`,
      [caseId, period, item.badDebt.vatMinor],
    );
    await audit(pool, organizationId, actorUserId,
      "collections.bad_debt.applied", row.invoiceId,
      { period, vatMinor: String(item.badDebt.vatMinor) });
    return {
      status: "applied", period, vatMinor: item.badDebt.vatMinor,
      jpk: {
        period, invoiceNumber: row.number, buyerNip: row.buyerNip,
        netCorrectionMinor: -Math.round(
          (row.netMinor * row.openPrincipalMinor) / Math.max(1, row.grossMinor),
        ),
        vatCorrectionMinor: -item.badDebt.vatMinor,
        marker: "KorektaPodstawyOpodt=1",
        note: "W JPK_V7 wprowadź fakturę z kwotami ujemnymi i KorektaPodstawyOpodt=1, bez GTU i bez WEW (Q&A MF). SALDO nie składa korekty samo.",
      },
    };
  }
  await pool.query(
    `update collection_cases
        set bad_debt_relief_status = 'reversed', updated_at = now()
      where id = $1`,
    [caseId],
  );
  await audit(pool, organizationId, actorUserId,
    "collections.bad_debt.reversed", row.invoiceId, {});
  return {
    status: "reversed",
    note: "Po uregulowaniu/zbyciu wierzytelności zwiększ podstawę i VAT należny w okresie uregulowania (art. 89a ust. 4).",
  };
}

/** Agent context: CFO/GUARDIAN findings + briefing line. */
export async function loadCollectionsAgentContext(
  pool: Pool, organizationId: string, asOf = today(),
) {
  const data = await getCollections(pool, organizationId, asOf).catch(() => null);
  if (!data) return undefined;
  return {
    overdueTotalMinor: data.analytics.overdueTotalMinor,
    overdueCount: data.analytics.overdueCount,
    over90Minor: data.analytics.aging.over90Minor,
    badDebtEligibleCount: data.analytics.badDebtEligibleCount,
    badDebtEligibleVatMinor: data.analytics.badDebtEligibleVatMinor,
    brokenPromises: data.promises.filter((p) => p.status === "broken").length,
    dsoDays: data.analytics.dsoDays,
    topDebtors: data.items
      .filter((i) => i.daysOverdue > 0)
      .slice(0, 5)
      .map((i) => ({
        name: i.buyerName, totalDueMinor: i.totalDueMinor,
        daysOverdue: i.daysOverdue, number: i.number,
      })),
  };
}

export type CollectionsAgentContext = NonNullable<
  Awaited<ReturnType<typeof loadCollectionsAgentContext>>
>;
