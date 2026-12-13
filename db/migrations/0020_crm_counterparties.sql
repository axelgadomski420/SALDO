-- CRM and counterparties: registry with contacts/addresses/bank accounts,
-- registry verification evidence (MF VAT white list, VIES, GUS BIR, KRS),
-- deterministic payment-behaviour scoring, credit limits, light CRM
-- (notes/tasks/reminders/timeline) and a sales pipeline. See
-- docs/CRM_COUNTERPARTIES.md for official sources and limits.
--
-- Verification rows are append-only evidence: every check stores the
-- source, the query date, the request/consultation identifier returned
-- by the registry and the raw status, so a due-diligence check can be
-- proven later. SALDO never invents a registry answer: without the GUS
-- key the GUS check is explicitly 'not_configured', and a network
-- failure is stored as an error, not as a status.

create table counterparties (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null default 'customer'
    check (kind in ('customer', 'supplier', 'both', 'other')),
  name text not null,
  -- Polish NIP (10 digits, checksum-validated in code) and/or EU VAT id
  -- with country prefix (e.g. DE123456789). At least the name is always
  -- present; consumers without a tax id are allowed but never deduped
  -- by name alone into a merge without a human decision.
  nip text check (nip is null or nip ~ '^[0-9]{10}$'),
  vat_eu text,
  regon text,
  krs text,
  legal_form text,
  country char(2) not null default 'PL',
  address_line1 text,
  address_line2 text,
  postal_code text,
  city text,
  email text,
  phone text,
  website text,
  tags text[] not null default '{}',
  segment text,
  -- Commercial terms.
  payment_terms_days int check (payment_terms_days is null
    or (payment_terms_days >= 0 and payment_terms_days <= 365)),
  credit_limit_minor bigint check (credit_limit_minor is null
    or credit_limit_minor >= 0),
  credit_limit_mode text not null default 'warn'
    check (credit_limit_mode in ('warn', 'block')),
  -- Latest known VAT status from a registry check (evidence rows in
  -- counterparty_verifications); null = never verified.
  vat_status text check (vat_status is null or vat_status in
    ('active', 'exempt', 'removed', 'not_registered', 'valid', 'invalid')),
  vat_status_checked_at timestamptz,
  source text not null default 'manual'
    check (source in ('manual', 'csv-import', 'sales-invoice',
                      'purchase-invoice', 'shop-order', 'registry')),
  -- Set when this record was merged into another one; merged rows stay
  -- for audit and are excluded from lists and dedupe.
  merged_into_id uuid references counterparties(id),
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One live record per tax id per organization (dedupe backbone).
create unique index counterparties_org_nip_uq
  on counterparties (organization_id, nip)
  where nip is not null and merged_into_id is null;
create unique index counterparties_org_vat_eu_uq
  on counterparties (organization_id, vat_eu)
  where vat_eu is not null and merged_into_id is null;
create index counterparties_org_idx
  on counterparties (organization_id, kind, name)
  where merged_into_id is null;

create table counterparty_contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  name text not null,
  role text,
  email text,
  phone text,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);
create index counterparty_contacts_idx
  on counterparty_contacts (organization_id, counterparty_id);

create table counterparty_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  -- Full IBAN is needed for payment packages; stored as given by the
  -- user/registry, masked in API list views.
  iban text not null,
  bank_name text,
  currency char(3) not null default 'PLN',
  -- White-list account assignment evidence (check method).
  whitelist_assigned boolean,
  whitelist_checked_at timestamptz,
  whitelist_request_id text,
  created_at timestamptz not null default now(),
  unique (counterparty_id, iban)
);
create index counterparty_bank_accounts_idx
  on counterparty_bank_accounts (organization_id, counterparty_id);

create table counterparty_verifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  source text not null
    check (source in ('mf-white-list', 'vies', 'gus-bir', 'krs', 'nip-checksum')),
  status text not null
    check (status in ('active', 'exempt', 'removed', 'not_registered',
                      'valid', 'invalid', 'found', 'not_found',
                      'not_configured', 'error')),
  -- Date the registry answer refers to (white list is date-scoped).
  query_date date not null,
  -- requestId (MF) / consultation number (VIES) — the due-diligence proof.
  request_id text,
  detail jsonb not null default '{}'::jsonb,
  checked_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index counterparty_verifications_idx
  on counterparty_verifications (organization_id, counterparty_id, created_at desc);

-- Light CRM: notes, tasks, reminders and interaction log in one timeline.
create table crm_activities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid references counterparties(id) on delete cascade,
  kind text not null
    check (kind in ('note', 'task', 'reminder', 'call', 'email', 'meeting')),
  title text not null,
  body text,
  due_at timestamptz,
  status text not null default 'open'
    check (status in ('open', 'done', 'cancelled')),
  completed_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index crm_activities_org_idx
  on crm_activities (organization_id, status, due_at);
create index crm_activities_counterparty_idx
  on crm_activities (organization_id, counterparty_id, created_at desc);

create table crm_opportunities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid references counterparties(id) on delete set null,
  title text not null,
  stage text not null default 'lead'
    check (stage in ('lead', 'qualified', 'offer', 'negotiation',
                     'won', 'lost')),
  value_minor bigint not null default 0 check (value_minor >= 0),
  currency char(3) not null default 'PLN',
  probability_pct int not null default 10
    check (probability_pct >= 0 and probability_pct <= 100),
  expected_close_date date,
  sales_order_id uuid references sales_orders(id),
  sales_invoice_id uuid references sales_invoices(id),
  lost_reason text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index crm_opportunities_org_idx
  on crm_opportunities (organization_id, stage, expected_close_date);

-- Link existing business records to the registry. Nullable: historical
-- rows and consumers without a tax id stay unlinked until matched.
alter table sales_invoices
  add column counterparty_id uuid references counterparties(id);
create index sales_invoices_counterparty_idx
  on sales_invoices (organization_id, counterparty_id)
  where counterparty_id is not null;
alter table purchase_invoice_data
  add column counterparty_id uuid references counterparties(id);
alter table shop_orders
  add column counterparty_id uuid references counterparties(id);
alter table sales_orders
  add column counterparty_id uuid references counterparties(id);
