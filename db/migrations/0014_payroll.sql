-- SALDO PAYROLL (kadry i płace): employees with encrypted PESEL/IBAN,
-- contracts (employment / mandate / specific-work / b2b-outside-payroll),
-- basic absences, monthly payroll runs with deterministic items.
-- Sensitive personal data: PESEL and IBAN only as AES-256-GCM ciphertext
-- plus a keyed hash for deduplication and a masked display form.

create table employees (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  first_name text not null,
  last_name text not null,
  pesel_encrypted text not null,
  pesel_hash text not null,
  pesel_masked text not null,
  birth_date date,
  address text,
  email text,
  iban_encrypted text,
  iban_masked text,
  status text not null default 'active'
    check (status in ('active', 'inactive')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, pesel_hash)
);
create index employees_org_idx on employees (organization_id, status);

create table employment_contracts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  employee_id uuid not null references employees(id),
  kind text not null
    check (kind in ('employment', 'mandate', 'specific-work', 'b2b')),
  position text,
  fte_bps integer not null default 10000 check (fte_bps between 1 and 10000),
  gross_minor bigint not null default 0 check (gross_minor >= 0),
  start_date date not null,
  end_date date,
  pit2_reduction_minor bigint not null default 0
    check (pit2_reduction_minor in (0, 10000, 15000, 30000)),
  kup_kind text not null default 'standard'
    check (kup_kind in ('standard', 'commuter', 'none')),
  youth_exemption boolean not null default false,
  student_under26 boolean not null default false,
  other_title_minimum boolean not null default false,
  voluntary_sickness boolean not null default false,
  creative_kup50 boolean not null default false,
  ppk_employee_bps integer not null default 0 check (ppk_employee_bps between 0 and 400),
  ppk_employer_bps integer not null default 0 check (ppk_employer_bps between 0 and 400),
  funds_exempt boolean not null default false,
  opening_ytd_contribution_base_minor bigint not null default 0,
  opening_ytd_taxable_base_minor bigint not null default 0,
  opening_ytd_kup_minor bigint not null default 0,
  opening_ytd_exempt_revenue_minor bigint not null default 0,
  status text not null default 'active'
    check (status in ('active', 'ended')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date is null or end_date >= start_date)
);
create index employment_contracts_org_idx
  on employment_contracts (organization_id, status, start_date);
create index employment_contracts_employee_idx
  on employment_contracts (employee_id);

create table employee_absences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  employee_id uuid not null references employees(id),
  contract_id uuid references employment_contracts(id),
  kind text not null check (kind in ('vacation', 'sick', 'unpaid', 'other')),
  start_date date not null,
  end_date date not null,
  days integer not null check (days > 0),
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index employee_absences_org_idx
  on employee_absences (organization_id, start_date);

create table payroll_settings (
  organization_id uuid primary key references organizations(id),
  accident_rate_bps integer not null default 167
    check (accident_rate_bps between 67 and 333),
  payment_day integer not null default 10 check (payment_day between 1 and 28),
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table payroll_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'paid')),
  payment_date date not null,
  gross_total_minor bigint not null default 0,
  net_total_minor bigint not null default 0,
  zus_total_minor bigint not null default 0,
  pit_total_minor bigint not null default 0,
  employer_cost_total_minor bigint not null default 0,
  proposal_id uuid references posting_proposals(id),
  created_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, period)
);

create table payroll_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  run_id uuid not null references payroll_runs(id) on delete cascade,
  employee_id uuid not null references employees(id),
  contract_id uuid not null references employment_contracts(id),
  contract_kind text not null,
  input jsonb not null default '{}'::jsonb,
  result jsonb not null,
  gross_minor bigint not null,
  net_minor bigint not null,
  zus_minor bigint not null,
  pit_minor bigint not null,
  employer_cost_minor bigint not null,
  created_at timestamptz not null default now(),
  unique (run_id, contract_id)
);
create index payroll_items_org_idx on payroll_items (organization_id, run_id);

-- Payroll posting proposals get their own source type.
alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals
  add constraint posting_proposals_source_type_check check (source_type in (
    'sales-invoice', 'purchase-invoice', 'bank-match', 'public-law',
    'bank-fee', 'fx-difference', 'sales-correction', 'purchase-correction',
    'fixed-asset-acquisition', 'fixed-asset-depreciation',
    'fixed-asset-disposal', 'payroll-run'
  ));

-- Fourteenth agent: HR / PAYROLL.
alter table agent_findings drop constraint if exists agent_findings_agent_id_check;
alter table agent_findings add constraint agent_findings_agent_id_check
  check (agent_id in ('ceo','cfo','future','guardian','tax','accountant','ngo',
    'strategist','red-team','scout','legal','operator','learning','payroll'));
alter table agent_runs drop constraint if exists agent_runs_agent_id_check;
alter table agent_runs add constraint agent_runs_agent_id_check
  check (agent_id in ('ceo','cfo','future','guardian','tax','accountant','ngo',
    'strategist','red-team','scout','legal','operator','learning','payroll'));

-- Payroll settlement accounts for organizations created before payroll.
insert into accounts (organization_id, code, name, kind)
select o.id, v.code, v.name, 'settlement'
  from organizations o
  cross join (values ('230', 'Rozrachunki z pracownikami'),
                     ('240', 'Pozostałe rozrachunki')) as v(code, name)
on conflict (organization_id, code) do nothing;

-- Payroll payer obligations in the tax calendar.
alter table tax_obligations drop constraint if exists tax_obligations_kind_check;
alter table tax_obligations add constraint tax_obligations_kind_check
  check (kind in ('vat-jpk', 'vat-jpk-evidence', 'pit-advance', 'cit-advance',
                  'zus', 'pit-annual', 'cit-annual', 'zus-health-annual',
                  'pit-payer-advance', 'pit-4r', 'pit-11'));
