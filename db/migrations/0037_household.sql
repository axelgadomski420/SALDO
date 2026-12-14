-- SALDO HOUSEHOLD (budżet domowy PRIVATE, Master Prompt 3.0).
-- Amounts are integer minor units (grosze). Data only from the user's
-- real sources: manual entries (optional document evidence) and bank
-- transactions imported through the existing banking pipeline.

create table household_budget_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  month date not null,
  category text not null check (category in (
    'income','housing','utilities','food','transport','health',
    'children','entertainment','subscriptions','installments',
    'savings','other')),
  planned_minor bigint not null check (planned_minor >= 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, month, category)
);
create index household_budget_plans_org_month_idx
  on household_budget_plans (organization_id, month);

create table household_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('income','expense')),
  category text not null check (category in (
    'income','housing','utilities','food','transport','health',
    'children','entertainment','subscriptions','installments',
    'savings','other')),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null default 'PLN',
  entry_date date not null,
  title text not null,
  source text not null default 'manual' check (source in ('manual','bank')),
  bank_transaction_id uuid references bank_transactions(id),
  document_id uuid references documents(id),
  category_source text not null default 'manual'
    check (category_source in ('manual','builtin','learned-rule','user')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'income') = (category = 'income'))
);
-- A bank transaction becomes a household entry at most once: the
-- import is idempotent and actuals never double count.
create unique index household_entries_bank_transaction_unique
  on household_entries (bank_transaction_id)
  where bank_transaction_id is not null;
create index household_entries_org_date_idx
  on household_entries (organization_id, entry_date desc);
create index household_entries_org_category_idx
  on household_entries (organization_id, category, entry_date desc);

-- Categorization learned from user corrections: normalized match
-- value (counterparty/title fragment) -> household category.
create table household_category_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  match_value text not null,
  category text not null check (category in (
    'housing','utilities','food','transport','health','children',
    'entertainment','subscriptions','installments','savings','other')),
  evidence_count integer not null default 1 check (evidence_count > 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, match_value)
);
create index household_category_rules_org_idx
  on household_category_rules (organization_id);

create table household_bills (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  title text not null,
  payee text,
  category text not null check (category in (
    'housing','utilities','food','transport','health','children',
    'entertainment','subscriptions','installments','savings','other')),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null default 'PLN',
  next_due_date date not null,
  recurrence text not null default 'monthly'
    check (recurrence in ('monthly','quarterly','yearly')),
  active boolean not null default true,
  last_paid_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index household_bills_org_due_idx
  on household_bills (organization_id, active, next_due_date);

create table household_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  amount_minor bigint not null check (amount_minor > 0),
  previous_amount_minor bigint check (previous_amount_minor is null or previous_amount_minor > 0),
  currency char(3) not null default 'PLN',
  period text not null default 'monthly' check (period in ('monthly','yearly')),
  next_renewal_date date not null,
  status text not null default 'active' check (status in ('active','cancelled')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index household_subscriptions_org_renewal_idx
  on household_subscriptions (organization_id, status, next_renewal_date);

create table household_goals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  kind text not null default 'savings' check (kind in ('savings','emergency')),
  target_minor bigint not null check (target_minor > 0),
  current_minor bigint not null default 0 check (current_minor >= 0),
  currency char(3) not null default 'PLN',
  deadline date,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index household_goals_org_idx
  on household_goals (organization_id, kind);

create table household_debts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  lender text,
  balance_minor bigint not null check (balance_minor >= 0),
  installment_minor bigint not null check (installment_minor > 0),
  currency char(3) not null default 'PLN',
  due_day integer not null default 10 check (due_day between 1 and 28),
  interest_rate_bps integer check (interest_rate_bps is null or interest_rate_bps >= 0),
  end_date date,
  status text not null default 'active' check (status in ('active','paid')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index household_debts_org_idx
  on household_debts (organization_id, status);
