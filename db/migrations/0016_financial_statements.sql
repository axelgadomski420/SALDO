-- SALDO financial statements (sprawozdania finansowe): account mapping
-- overrides, versioned statements with draft/approved/filed workflow,
-- year closing records. Payloads are deterministic snapshots from the
-- books; approval requires owner + MFA in the service layer. Signing
-- and KRS filing stay outside SALDO (confirmation document is uploaded).

alter table organizations
  add column if not exists krs text,
  add column if not exists legal_form text;

create table statement_account_mappings (
  organization_id uuid not null references organizations(id),
  account_code text not null,
  position_code text not null,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, account_code)
);

create table financial_statements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  fiscal_year integer not null check (fiscal_year between 2000 and 2100),
  variant text not null check (variant in ('micro', 'small', 'other', 'ngo')),
  pnl_variant text not null default 'comparative'
    check (pnl_variant in ('comparative', 'calculation')),
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'filed')),
  version integer not null default 1 check (version >= 1),
  parent_id uuid references financial_statements(id) on delete set null,
  correction_reason text,
  payload jsonb not null,
  notes jsonb not null default '{}'::jsonb,
  prepared_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  filed_at timestamptz,
  filing_document_id uuid references documents(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, fiscal_year, variant, version)
);
create index financial_statements_org_idx
  on financial_statements (organization_id, fiscal_year desc, version desc);

create table statement_year_closings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  fiscal_year integer not null check (fiscal_year between 2000 and 2100),
  status text not null default 'planned'
    check (status in ('planned', 'posted')),
  result_minor bigint not null default 0,
  payload jsonb not null,
  journal_entry_id uuid references journal_entries(id) on delete set null,
  created_by uuid references users(id),
  posted_by uuid references users(id),
  posted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, fiscal_year)
);
create index statement_year_closings_org_idx
  on statement_year_closings (organization_id, fiscal_year desc);
