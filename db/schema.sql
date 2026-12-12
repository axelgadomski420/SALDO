-- SALDO Foundation schema (PostgreSQL).
-- Design rules: tenant isolation by organization_id on every row, money as
-- integer minor units, append-only audit, explicit corrections only.

create extension if not exists pgcrypto;
create extension if not exists citext;

create type organization_kind as enum ('jdg', 'company', 'ngo');
create type tax_regime as enum ('kpir', 'ryczalt', 'full-accounting');
create type member_role as enum ('owner', 'admin', 'accountant', 'viewer', 'agent');

create table organizations (
  id uuid primary key default gen_random_uuid(),
  kind organization_kind not null,
  tax_regime tax_regime not null,
  legal_name text not null,
  nip text,
  base_currency char(3) not null default 'PLN',
  locale text not null default 'pl-PL',
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique,
  display_name text not null,
  -- scrypt hash in the format scrypt$N$r$p$salt$hash; never a plain password.
  password_hash text,
  email_verified_at timestamptz,
  mfa_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Sessions store only the SHA-256 hash of the bearer token.
create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash char(64) not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);
create index sessions_user_idx on sessions (user_id);
create index sessions_expires_idx on sessions (expires_at);

-- TOTP secret per user. The application must encrypt this value with a
-- KMS-managed key before production use; it is never returned by the API.
create table mfa_secrets (
  user_id uuid primary key references users(id) on delete cascade,
  totp_secret_base32 text not null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);

create table mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  code_hash char(64) not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index mfa_recovery_codes_user_idx on mfa_recovery_codes (user_id);

create unique index organizations_nip_unique
  on organizations (nip) where nip is not null;
create table memberships (
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  role member_role not null,
  primary key (organization_id, user_id)
);
create index memberships_user_idx on memberships (user_id);

-- Every source document gets an Evidence ID; journal entries must cite one.
-- Pre-production project: this schema file is the migration source; a
-- versioned migration tool arrives before the first production deployment.
create table documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  evidence_id text not null,
  kind text not null, -- unclassified until Document Intelligence classifies it
  original_filename text,
  mime_type text,
  size_bytes bigint check (size_bytes is null or size_bytes > 0),
  status text not null default 'received'
    check (status in ('received', 'processing', 'processed', 'rejected')),
  storage_key text not null,
  sha256 char(64) not null,
  source text not null, -- upload | ksef | bank | email | api
  uploaded_by uuid references users(id),
  -- KSeF number for invoices fetched from KSeF; sync idempotency key.
  ksef_number text,
  received_at timestamptz not null default now(),
  unique (organization_id, evidence_id),
  -- Deduplication: identical content inside one organization is one document.
  unique (organization_id, sha256)
);
create index documents_organization_received_idx
  on documents (organization_id, received_at desc);
create index documents_organization_status_idx
  on documents (organization_id, status);
create unique index documents_organization_ksef_number_unique
  on documents (organization_id, ksef_number) where ksef_number is not null;

-- KSeF connection per organization. The KSeF token is stored only as
-- AES-256-GCM ciphertext (key in KSEF_CREDENTIAL_KEY, outside the database);
-- status 'connected' is set only after a real KSeF authentication succeeds.
create table ksef_connections (
  organization_id uuid primary key references organizations(id),
  nip text not null,
  encrypted_token text not null,
  environment text not null check (environment in ('test', 'demo', 'prod')),
  status text not null default 'connected'
    check (status in ('connected', 'error')),
  last_verified_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Sales invoices issued by the organization (FA(3), PLN in this increment).
-- Amounts are integer grosze; quantity is integer milli-units. The send
-- state machine (draft → sending → sent → accepted/rejected, plus
-- needs_reconciliation for ambiguous outcomes) is persisted BEFORE any
-- KSeF call, so a crash or timeout can never cause a blind resend.
create table sales_invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  number text not null, -- own numbering, e.g. FV/2026/1
  issue_year int not null,
  sequence int not null,
  seller_name text not null,
  seller_nip text not null,
  seller_address_line1 text not null,
  seller_address_line2 text,
  buyer_name text not null,
  buyer_nip text, -- null: consumer without NIP (FA(3) BrakID)
  buyer_address_line1 text,
  buyer_address_line2 text,
  issue_date date not null,
  sale_date date,
  currency char(3) not null default 'PLN' check (currency = 'PLN'),
  exemption_basis text,
  net_minor bigint not null check (net_minor > 0),
  vat_minor bigint not null check (vat_minor >= 0),
  gross_minor bigint not null check (gross_minor > 0),
  status text not null default 'draft'
    check (status in ('draft', 'sending', 'sent', 'accepted', 'rejected',
                      'error', 'needs_reconciliation')),
  ksef_number text,
  ksef_session_reference text,
  ksef_invoice_reference text,
  ksef_status_code int,
  ksef_status_description text,
  xml_document_id uuid references documents(id),
  upo_document_id uuid references documents(id),
  last_error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, issue_year, sequence),
  unique (organization_id, number)
);
create index sales_invoices_organization_created_idx
  on sales_invoices (organization_id, created_at desc);
create index sales_invoices_organization_status_idx
  on sales_invoices (organization_id, status);

create table sales_invoice_lines (
  invoice_id uuid not null references sales_invoices(id) on delete cascade,
  organization_id uuid not null,
  ordinal int not null,
  name text not null,
  unit text,
  quantity_milli bigint not null check (quantity_milli > 0),
  unit_net_minor bigint not null check (unit_net_minor > 0),
  vat_rate text not null check (vat_rate in ('23', '8', '5', '0', 'zw')),
  net_minor bigint not null,
  vat_minor bigint not null,
  gross_minor bigint not null,
  primary key (invoice_id, ordinal)
);

create table accounts (
  organization_id uuid not null references organizations(id),
  code text not null,
  name text not null,
  primary key (organization_id, code)
);

create table accounting_periods (
  organization_id uuid not null references organizations(id),
  period char(7) not null, -- YYYY-MM
  closed_at timestamptz,
  primary key (organization_id, period)
);

create table journal_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period char(7) not null,
  description text not null,
  currency char(3) not null default 'PLN',
  status text not null check (status in ('draft', 'proposed', 'posted', 'reversed')),
  reverses_entry_id uuid references journal_entries(id),
  created_by text not null, -- user id or agent id
  created_at timestamptz not null default now(),
  foreign key (organization_id, period)
    references accounting_periods (organization_id, period)
);

create table journal_lines (
  entry_id uuid not null references journal_entries(id),
  organization_id uuid not null,
  account_code text not null,
  debit_minor bigint not null default 0 check (debit_minor >= 0),
  credit_minor bigint not null default 0 check (credit_minor >= 0),
  check (not (debit_minor > 0 and credit_minor > 0)),
  check (debit_minor + credit_minor > 0),
  foreign key (organization_id, account_code)
    references accounts (organization_id, code)
);

create table journal_entry_evidence (
  entry_id uuid not null references journal_entries(id),
  document_id uuid not null references documents(id),
  primary key (entry_id, document_id)
);

-- Append-only: application role gets INSERT/SELECT only; hash chain in app.
create table audit_events (
  organization_id uuid not null references organizations(id),
  sequence bigint not null,
  actor text not null,
  action text not null,
  subject text not null,
  details jsonb not null default '{}'::jsonb,
  previous_hash char(64) not null,
  hash char(64) not null,
  occurred_at timestamptz not null,
  primary key (organization_id, sequence)
);
