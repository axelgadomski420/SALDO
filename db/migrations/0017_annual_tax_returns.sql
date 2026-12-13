-- SALDO annual tax returns: CIT-8, PIT-36, PIT-36L, PIT-28.
-- Manual tax adjustments (NKUP, exempt income, reliefs, ZUS, advances)
-- with justification and evidence, a loss register with 5-year/50%
-- settlement, and versioned returns draft/approved/filed.
-- Approval requires owner + MFA in the service layer; e-Deklaracje
-- signing/sending stays outside SALDO (UPO uploaded manually).

create table annual_tax_adjustments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  form text not null check (form in ('cit-8', 'pit-36', 'pit-36l', 'pit-28')),
  tax_year integer not null check (tax_year between 2000 and 2100),
  kind text not null check (kind in (
    'nkup', 'exempt-income', 'other-deduction', 'capital-revenue',
    'capital-cost', 'zus-social', 'zus-health', 'relief',
    'advance-paid', 'revenue-rate')),
  category text not null,
  amount_minor bigint not null check (amount_minor >= 0),
  justification text not null check (length(trim(justification)) >= 3),
  evidence_id text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index annual_tax_adjustments_org_idx
  on annual_tax_adjustments (organization_id, form, tax_year);

create table tax_losses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  loss_year integer not null check (loss_year between 2000 and 2100),
  source text not null check (source in ('other', 'capital', 'business')),
  amount_minor bigint not null check (amount_minor > 0),
  deducted_minor bigint not null default 0
    check (deducted_minor >= 0 and deducted_minor <= amount_minor),
  one_off_used boolean not null default false,
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, loss_year, source)
);
create index tax_losses_org_idx
  on tax_losses (organization_id, loss_year);

create table annual_tax_returns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  form text not null check (form in ('cit-8', 'pit-36', 'pit-36l', 'pit-28')),
  tax_year integer not null check (tax_year between 2000 and 2100),
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'filed')),
  version integer not null default 1 check (version >= 1),
  parent_id uuid references annual_tax_returns(id) on delete set null,
  correction_reason text,
  payload jsonb not null,
  prepared_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  filed_at timestamptz,
  upo_document_id uuid references documents(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, form, tax_year, version)
);
create index annual_tax_returns_org_idx
  on annual_tax_returns (organization_id, tax_year desc, form, version desc);
