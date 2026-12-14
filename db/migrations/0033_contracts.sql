-- Migracja 0033: CONTRACT INTELLIGENCE i umowy (MASTER BUILD PROMPT 3.0).
-- Rejestr umow z cyklem zycia, wersjonowaniem (snapshoty), analiza ryzyk
-- z cytatem i paragrafem z dokumentu, terminami i zobowiazaniami
-- umownymi. Szablony sa szkicami do weryfikacji prawnika. Podpis tylko
-- z dowodem; adapter AutoSignly to Etap D (SignProvider jawnie
-- nieskonfigurowany). Zrodla: docs/CONTRACTS.md.

create table contracts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contract_type text not null check (contract_type in
    ('lease', 'sale', 'loan', 'employment', 'mandate', 'specific-task',
     'b2b', 'commercial', 'leasing', 'nda', 'power-of-attorney',
     'annex', 'termination')),
  title text not null,
  status text not null default 'draft' check (status in
    ('draft', 'negotiation', 'accepted', 'signed', 'active',
     'expiring', 'terminated', 'archived')),
  counterparty_id uuid references counterparties(id),
  case_id uuid references cases(id),
  parent_contract_id uuid references contracts(id),
  party_a_name text not null,
  party_b_name text not null,
  value_minor bigint check (value_minor is null or value_minor >= 0),
  currency text not null default 'PLN' check (currency in ('PLN', 'EUR', 'USD')),
  start_date date,
  end_date date,
  notice_period_days int check (notice_period_days is null or notice_period_days >= 0),
  notice_deadline date,
  recurring_amount_minor bigint
    check (recurring_amount_minor is null or recurring_amount_minor >= 0),
  recurring_period text check (recurring_period is null or recurring_period in
    ('monthly', 'quarterly', 'yearly')),
  payment_day int check (payment_day is null or (payment_day between 1 and 28)),
  template_id text,
  template_version int,
  template_data jsonb not null default '{}'::jsonb,
  body text not null default '',
  document_id uuid references documents(id),
  evidence_id text,
  signed_at timestamptz,
  signature_method text check (signature_method is null or signature_method in
    ('manual-evidence', 'autosignly')),
  signature_evidence_document_id uuid references documents(id),
  version int not null default 1,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date),
  -- Podpis bez dowodu nie istnieje: signed_at wymaga dokumentu dowodowego.
  check (signed_at is null or signature_evidence_document_id is not null)
);
create index contracts_org_status_idx
  on contracts (organization_id, status, end_date);
create index contracts_org_counterparty_idx
  on contracts (organization_id, counterparty_id);

create table contract_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contract_id uuid not null references contracts(id) on delete cascade,
  version int not null,
  snapshot jsonb not null,
  body text not null,
  change_note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (contract_id, version)
);

create table contract_risks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contract_id uuid not null references contracts(id) on delete cascade,
  contract_version int not null,
  code text not null,
  level text not null check (level in ('high', 'medium', 'low', 'observation')),
  title text not null,
  -- Kazde ryzyko z cytatem fragmentu dokumentu; obserwacja o braku
  -- klauzuli ochronnej ma cytat pusty i jest jawnie obserwacja.
  quote text not null default '',
  paragraph text,
  recommendation text not null,
  legal_basis text not null,
  created_at timestamptz not null default now()
);
create index contract_risks_org_idx
  on contract_risks (organization_id, contract_id, level);

create table contract_obligations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contract_id uuid not null references contracts(id) on delete cascade,
  kind text not null check (kind in ('payment', 'notice', 'expiry', 'review')),
  title text not null,
  amount_minor bigint check (amount_minor is null or amount_minor >= 0),
  currency text not null default 'PLN',
  due_date date not null,
  recurrence text check (recurrence is null or recurrence in
    ('monthly', 'quarterly', 'yearly')),
  status text not null default 'open'
    check (status in ('open', 'done', 'dismissed')),
  dedupe_key text not null,
  created_at timestamptz not null default now()
);
create unique index contract_obligations_org_dedupe_unique
  on contract_obligations (organization_id, dedupe_key);
create index contract_obligations_org_due_idx
  on contract_obligations (organization_id, status, due_date);
