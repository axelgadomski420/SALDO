-- Migracja 0026: C2 PIT osoby prywatnej.
-- Rozliczenia osobiste PIT-37/36/38/39 (+ najem ryczalt PIT-28 jako
-- zrodlo), zrodla dochodu (w tym PIT-11 od wielu platnikow), ulgi,
-- korekty jako wersje, statusy draft/approved/filed z UPO tylko
-- recznym i rzeczywistym. Parametry w kodzie wersjonowane per rok
-- ze zrodlem prawnym (docs/PERSONAL_PIT.md); brak parametrow roku =
-- jawny brak, nigdy ekstrapolacja. e-Urzad Skarbowy / Twoj e-PIT bez
-- publicznego API: SALDO przygotowuje dokument i oficjalna sciezke.

create table personal_tax_returns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  tax_year int not null check (tax_year between 2020 and 2100),
  form text not null
    check (form in ('PIT-37', 'PIT-36', 'PIT-38', 'PIT-39')),
  filing_mode text not null default 'single'
    check (filing_mode in ('single', 'joint', 'single_parent')),
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'filed')),
  version int not null default 1,
  correction_of uuid references personal_tax_returns(id),
  correction_justification text,
  spouse jsonb,
  calculation jsonb,
  case_id uuid references cases(id),
  upo_document_id uuid references documents(id),
  filed_at timestamptz,
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, tax_year, form, version)
);
create index personal_tax_returns_org_idx
  on personal_tax_returns (organization_id, tax_year desc, form);

create table personal_income_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  return_id uuid not null references personal_tax_returns(id),
  kind text not null
    check (kind in ('employment', 'mandate', 'pension', 'other_scale',
                    'rental_ryczalt', 'capital', 'real_estate')),
  payer_name text,
  revenue_minor bigint not null default 0,
  costs_minor bigint not null default 0,
  social_minor bigint not null default 0,
  health_minor bigint not null default 0,
  advances_minor bigint not null default 0,
  months int check (months is null or months between 0 and 12),
  commuting boolean not null default false,
  ryczalt_rate_bps int,
  acquisition_date date,
  sale_date date,
  housing_spend_minor bigint not null default 0,
  capital_loss_carry_minor bigint not null default 0,
  document_id uuid references documents(id),
  extraction jsonb,
  confirmed boolean not null default true,
  created_at timestamptz not null default now()
);
create index personal_income_sources_return_idx
  on personal_income_sources (return_id, created_at);

create table personal_reliefs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  return_id uuid not null references personal_tax_returns(id),
  kind text not null
    check (kind in ('children', 'rehabilitation', 'donations',
                    'internet', 'thermomodernization', 'ikze')),
  amount_minor bigint not null default 0,
  children_months jsonb,
  internet_years_used int not null default 0,
  self_employed boolean not null default false,
  note text,
  created_at timestamptz not null default now()
);
create index personal_reliefs_return_idx
  on personal_reliefs (return_id, created_at);
