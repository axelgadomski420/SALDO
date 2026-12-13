-- Collections and payment reminders: configurable reminder sequences
-- (per organization / per counterparty), collection cases per sales
-- invoice, reminder send log, interest/compensation/cost charges with
-- Evidence ID documents, partial-payment allocation, payment promises,
-- disputes/pauses, installment plans, escalation packages and VAT
-- bad-debt relief (art. 89a) detection. See docs/COLLECTIONS.md.
--
-- Safety model: automatic reminder sending NEVER bypasses Stage IV —
-- the OPERATOR collections-run task only creates PCAFE operations
-- (send-receivable-reminder); execution needs an owner mandate or a
-- human decision. A human may send a reminder directly from the UI.
-- Interest rates are seeded in code from official notices; a missing
-- rate is an explicit error, never an extrapolated guess.

create table collection_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  interest_kind text not null default 'commercial'
    check (interest_kind in ('commercial', 'statutory')),
  include_compensation boolean not null default true,
  allocation_order text not null default 'costs-interest-principal'
    check (allocation_order in (
      'costs-interest-principal', 'interest-costs-principal',
      'principal-interest-costs', 'principal-costs-interest')),
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table collection_sequences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  -- Null counterparty = organization default sequence.
  counterparty_id uuid references counterparties(id) on delete cascade,
  name text not null,
  enabled boolean not null default true,
  steps jsonb not null default '[]'::jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index collection_sequences_org_default_uq
  on collection_sequences (organization_id)
  where counterparty_id is null;
create unique index collection_sequences_counterparty_uq
  on collection_sequences (organization_id, counterparty_id)
  where counterparty_id is not null;

create table collection_cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  sales_invoice_id uuid not null references sales_invoices(id),
  counterparty_id uuid references counterparties(id),
  status text not null default 'open'
    check (status in ('open', 'promised', 'disputed', 'paused',
                      'installments', 'escalated', 'paid', 'closed')),
  pause_reason text,
  paused_until date,
  dispute_note text,
  public_healthcare_debtor boolean not null default false,
  bad_debt_relief_status text not null default 'none'
    check (bad_debt_relief_status in ('none', 'eligible', 'applied', 'reversed')),
  bad_debt_relief_period char(7),
  bad_debt_relief_vat_minor bigint,
  escalated_to text,
  escalated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, sales_invoice_id)
);
create index collection_cases_org_status_idx
  on collection_cases (organization_id, status);

create table collection_reminders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references collection_cases(id) on delete cascade,
  sales_invoice_id uuid not null references sales_invoices(id),
  step_offset_days int not null,
  tone text not null check (tone in ('friendly', 'firm', 'final')),
  scheduled_for date not null,
  status text not null default 'queued'
    check (status in ('queued', 'sent', 'failed', 'skipped', 'cancelled',
                      'pending-approval')),
  recipient_email text,
  subject text,
  body text,
  channel text not null default 'email' check (channel in ('email')),
  sent_at timestamptz,
  message_id text,
  pcafe_operation_id uuid,
  error text,
  skip_reason text,
  created_at timestamptz not null default now(),
  -- One reminder per sequence step per case: re-running the scheduler
  -- can never double-send the same step.
  unique (case_id, step_offset_days)
);
create index collection_reminders_due_idx
  on collection_reminders (organization_id, status, scheduled_for);

create table collection_charges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references collection_cases(id) on delete cascade,
  sales_invoice_id uuid not null references sales_invoices(id),
  kind text not null check (kind in ('interest', 'compensation', 'cost')),
  amount_minor bigint not null check (amount_minor > 0),
  paid_minor bigint not null default 0 check (paid_minor >= 0),
  -- Interest calculation window / compensation provenance.
  period_from date,
  period_to date,
  eur_amount int,
  fx_rate_micro bigint,
  fx_rate_date date,
  fx_table_no text,
  detail jsonb not null default '{}'::jsonb,
  document_id uuid references documents(id),
  proposal_id uuid,
  status text not null default 'open'
    check (status in ('open', 'paid', 'cancelled')),
  created_by text not null default 'human',
  created_at timestamptz not null default now()
);
create index collection_charges_case_idx
  on collection_charges (organization_id, case_id, status);
-- One compensation per invoice (art. 10: per commercial transaction).
create unique index collection_charges_compensation_uq
  on collection_charges (organization_id, sales_invoice_id)
  where kind = 'compensation' and status <> 'cancelled';

create table collection_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references collection_cases(id) on delete cascade,
  sales_invoice_id uuid not null references sales_invoices(id),
  amount_minor bigint not null check (amount_minor > 0),
  paid_on date not null,
  source text not null default 'manual'
    check (source in ('manual', 'bank')),
  bank_transaction_id uuid references bank_transactions(id),
  allocation jsonb not null default '{}'::jsonb,
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index collection_payments_case_idx
  on collection_payments (organization_id, case_id, paid_on);

create table collection_promises (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references collection_cases(id) on delete cascade,
  promised_date date not null,
  amount_minor bigint check (amount_minor is null or amount_minor > 0),
  note text,
  status text not null default 'open'
    check (status in ('open', 'kept', 'broken', 'cancelled')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index collection_promises_case_idx
  on collection_promises (organization_id, case_id, status);

create table collection_installments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references collection_cases(id) on delete cascade,
  ordinal int not null,
  due_date date not null,
  amount_minor bigint not null check (amount_minor > 0),
  paid_minor bigint not null default 0 check (paid_minor >= 0),
  status text not null default 'open'
    check (status in ('open', 'paid', 'overdue', 'cancelled')),
  created_at timestamptz not null default now(),
  unique (case_id, ordinal)
);

create table collection_escalations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references collection_cases(id) on delete cascade,
  target text not null check (target in ('external-collector', 'lawyer', 'court')),
  recipient_name text,
  package jsonb not null default '{}'::jsonb,
  document_id uuid references documents(id),
  evidence_id text,
  status text not null default 'prepared'
    check (status in ('prepared', 'sent', 'closed')),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

-- OPERATOR: collections-run scans due reminder steps and creates PCAFE
-- operations only; it never sends email directly.
alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run'));
alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run'));

/* Interest-note posting proposals (Wn 200 / Ma 750). */
alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals
  add constraint posting_proposals_source_type_check check (source_type in (
    'sales-invoice', 'purchase-invoice', 'bank-match', 'public-law',
    'bank-fee', 'fx-difference', 'sales-correction', 'purchase-correction',
    'fixed-asset-acquisition', 'fixed-asset-depreciation',
    'fixed-asset-disposal', 'payroll-run',
    'sales-advance', 'sales-settlement',
    'purchase-advance', 'purchase-settlement',
    'stock-receipt', 'stock-issue', 'stock-adjustment',
    'collection-charge'
  ));
