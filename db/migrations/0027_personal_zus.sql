-- Migracja 0027: C3 ZUS obywatela.
-- Historia ubezpieczenia z danych legalnie dostarczonych przez
-- użytkownika (eZUS bez publicznego API), kapitał początkowy i
-- subkonto, szacunki emerytury z założeniami, decyzje ZUS z terminem
-- odwołania. Wnioski jako sprawy kategorii zus + szkice MAILBOX;
-- status wysłany tylko z rzeczywistym potwierdzeniem użytkownika.

create table zus_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references organizations(id),
  sex text check (sex in ('female', 'male')),
  birth_date date,
  account_capital_minor bigint not null default 0,
  initial_capital_minor bigint not null default 0,
  subaccount_minor bigint not null default 0,
  capital_as_of date,
  capital_source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table zus_periods (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null
    check (kind in ('employment', 'self_employment', 'mandate',
                    'unemployment', 'childcare', 'education', 'military',
                    'other_contributory', 'non_contributory', 'gap')),
  start_date date not null,
  end_date date,
  payer_name text,
  document_id uuid references documents(id),
  source text not null default 'manual'
    check (source in ('manual', 'document', 'pit11', 'payroll')),
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (end_date is null or end_date >= start_date)
);
create index zus_periods_org_idx
  on zus_periods (organization_id, start_date);

create table zus_contributions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  year int not null check (year between 1999 and 2100),
  base_minor bigint not null default 0,
  pension_contribution_minor bigint not null default 0,
  estimated boolean not null default false,
  source text not null default 'manual'
    check (source in ('manual', 'document', 'pit11', 'payroll')),
  document_id uuid references documents(id),
  created_at timestamptz not null default now(),
  unique (organization_id, year, source)
);
create index zus_contributions_org_idx
  on zus_contributions (organization_id, year);

create table zus_estimates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  input jsonb not null,
  result jsonb not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index zus_estimates_org_idx
  on zus_estimates (organization_id, created_at desc);

create table zus_decisions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null default 'other'
    check (kind in ('pension', 'disability', 'allowance',
                    'recalculation', 'refusal', 'other')),
  reference text,
  decision_date date,
  delivery_date date,
  delivery_confirmed boolean not null default false,
  appeal_deadline date,
  analysis jsonb,
  document_id uuid references documents(id),
  case_id uuid references cases(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index zus_decisions_org_idx
  on zus_decisions (organization_id, created_at desc);
