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
  mfa_enabled boolean not null default false,
  created_at timestamptz not null default now()
);

create table memberships (
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  role member_role not null,
  primary key (organization_id, user_id)
);

-- Every source document gets an Evidence ID; journal entries must cite one.
create table documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  evidence_id text not null,
  kind text not null,
  storage_key text not null,
  sha256 char(64) not null,
  source text not null, -- upload | ksef | bank | email | api
  received_at timestamptz not null default now(),
  unique (organization_id, evidence_id)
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
