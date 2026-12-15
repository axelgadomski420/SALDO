-- SALDO schema snapshot (PostgreSQL) — PODGLAD, nie zrodlo prawdy.
-- Zrodlem prawdy sa wersjonowane migracje w db/migrations/ stosowane przez
-- `npm run db:migrate` (docs/MIGRATIONS.md). Ten plik odzwierciedla schemat
-- po zastosowaniu wszystkich migracji i sluzy do szybkiego przegladu;
-- NIE stosuj go bezposrednio na bazie z danymi. Po dodaniu migracji
-- zaktualizuj snapshot w tym samym commicie.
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
  address_line1 text,
  address_line2 text,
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

-- TOTP secret per user, encrypted at rest with AES-256-GCM
-- (AUTH_SECRET_KEY, format v1.<iv>.<tag>.<ciphertext>); legacy plaintext
-- rows are re-encrypted lazily on first successful read. Never returned
-- by the API.
create table mfa_secrets (
  user_id uuid primary key references users(id) on delete cascade,
  totp_secret_encrypted text not null,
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
  sequence int, -- SALDO numbering only; null for imported historical invoices
  seller_name text not null,
  seller_nip text,
  seller_address_line1 text,
  seller_address_line2 text,
  buyer_name text not null,
  buyer_nip text, -- null: consumer without NIP (FA(3) BrakID)
  buyer_address_line1 text,
  buyer_address_line2 text,
  issue_date date not null,
  sale_date date,
  -- Payment due date driving receivables aging and the cash-flow forecast.
  -- Null on older rows: the twin falls back to issue_date + 14 days.
  payment_due_date date,
  currency char(3) not null default 'PLN' check (currency = 'PLN'),
  exemption_basis text,
  net_minor bigint not null check (net_minor > 0),
  vat_minor bigint not null check (vat_minor >= 0),
  gross_minor bigint not null check (gross_minor > 0),
  status text not null default 'draft'
    check (status in ('draft', 'sending', 'sent', 'accepted', 'rejected',
                      'error', 'needs_reconciliation', 'imported')),
  source text not null default 'saldo' check (source in ('saldo', 'csv-import')),
  import_document_id uuid references documents(id),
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

-- Banking read-only (SALDO BANKING). Access is granted by the account
-- holder at their bank through the provider consent flow; SALDO never
-- stores bank login credentials. Provider secrets (e.g. a Salt Edge
-- connection secret) are stored only as AES-256-GCM ciphertext with the
-- key outside the database. Status 'active' is set only after the
-- provider confirms an active connection.
create table bank_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  provider text not null, -- 'saltedge' | 'statement-import'
  provider_customer_id text,
  external_connection_id text,
  provider_name text,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'expired', 'error')),
  consent_expires_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  encrypted_provider_secret text,
  -- SHA-256 of the one-time state value binding the consent redirect
  -- back to this organization; cleared once the callback completes.
  consent_state_hash char(64),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, external_connection_id)
);
create index bank_connections_organization_idx
  on bank_connections (organization_id, created_at desc);

-- Bank accounts. The full IBAN is never stored: only a masked display
-- form and a SHA-256 hash used for deduplication across syncs/imports.
create table bank_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  connection_id uuid references bank_connections(id),
  external_account_id text,
  iban_masked text,
  iban_hash char(64),
  name text,
  nature text,
  currency char(3) not null default 'PLN',
  balance_minor bigint,
  available_balance_minor bigint,
  balance_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, external_account_id)
);
create unique index bank_accounts_organization_iban_unique
  on bank_accounts (organization_id, iban_hash) where iban_hash is not null;
create index bank_accounts_organization_idx
  on bank_accounts (organization_id, created_at);

-- Bank transactions, signed integer minor units (debits negative).
-- Idempotency: provider transactions by (account_id, external_id),
-- statement imports by dedupe_hash of the canonical transaction form.
create table bank_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  account_id uuid not null references bank_accounts(id),
  external_id text,
  dedupe_hash char(64) not null,
  booking_date date not null,
  value_date date,
  amount_minor bigint not null check (amount_minor <> 0),
  currency char(3) not null default 'PLN',
  counterparty_name text,
  counterparty_account_masked text,
  title text not null default '',
  category text not null default 'other'
    check (category in ('zus', 'tax_office', 'payroll', 'bank_fees',
                        'own_transfer', 'other')),
  match_status text not null default 'unmatched'
    check (match_status in ('unmatched', 'proposed', 'confirmed', 'rejected')),
  source text not null, -- 'saltedge' | 'statement-import'
  source_document_id uuid references documents(id),
  created_at timestamptz not null default now(),
  unique (account_id, external_id)
);
create unique index bank_transactions_account_dedupe_unique
  on bank_transactions (account_id, dedupe_hash);
create index bank_transactions_organization_date_idx
  on bank_transactions (organization_id, booking_date desc);
create index bank_transactions_account_date_idx
  on bank_transactions (account_id, booking_date desc);
create index bank_transactions_organization_category_idx
  on bank_transactions (organization_id, category);

-- Deterministic match proposals between bank transactions and invoices.
-- A proposal never books anything: a user confirms or rejects it.
create table transaction_matches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  transaction_id uuid not null references bank_transactions(id),
  sales_invoice_id uuid references sales_invoices(id),
  document_id uuid references documents(id),
  score int not null check (score between 0 and 100),
  reasons jsonb not null default '[]'::jsonb,
  status text not null default 'proposed'
    check (status in ('proposed', 'confirmed', 'rejected')),
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check ((sales_invoice_id is null) <> (document_id is null))
);
create unique index transaction_matches_sales_unique
  on transaction_matches (transaction_id, sales_invoice_id)
  where sales_invoice_id is not null;
create unique index transaction_matches_document_unique
  on transaction_matches (transaction_id, document_id)
  where document_id is not null;
create index transaction_matches_organization_status_idx
  on transaction_matches (organization_id, status, score desc);

-- AI Router (SALDO BRAIN foundation). Costs are integer micro-USD
-- (1 USD = 1_000_000); model prices are micro-USD per 1M tokens.
-- Prompt content is NEVER stored: the usage ledger keeps only task
-- class, sensitivity, provider/model, token counts and cost.
create table ai_models (
  provider text not null,
  model_id text not null,
  name text not null,
  context_tokens int not null check (context_tokens > 0),
  input_modalities jsonb not null default '["text"]'::jsonb,
  output_modalities jsonb not null default '["text"]'::jsonb,
  prompt_micro_usd_per_million bigint
    check (prompt_micro_usd_per_million is null or prompt_micro_usd_per_million >= 0),
  completion_micro_usd_per_million bigint
    check (completion_micro_usd_per_million is null or completion_micro_usd_per_million >= 0),
  is_free boolean not null default false,
  -- Set only after an operator verifies the provider's DPA/ZDR terms.
  -- Free models are never policy-approved (enforced in application code).
  data_policy_approved boolean not null default false,
  source text not null check (source in ('catalog', 'configured')),
  fetched_at timestamptz not null default now(),
  primary key (provider, model_id)
);

create table ai_budgets (
  organization_id uuid primary key references organizations(id),
  -- Null means unlimited; absence of a row means server defaults.
  monthly_limit_micro_usd bigint
    check (monthly_limit_micro_usd is null or monthly_limit_micro_usd >= 0),
  per_task_limit_micro_usd bigint
    check (per_task_limit_micro_usd is null or per_task_limit_micro_usd >= 0),
  updated_at timestamptz not null default now()
);

create table ai_usage (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  actor_user_id uuid references users(id),
  task_class text not null
    check (task_class in ('classification', 'extraction', 'reasoning',
                          'document-vision', 'legal-research',
                          'high-risk-verification')),
  sensitivity text not null
    check (sensitivity in ('public', 'internal', 'confidential-financial')),
  provider text not null,
  model_id text not null,
  prompt_tokens int,
  completion_tokens int,
  cost_micro_usd bigint,
  status text not null check (status in ('success', 'error', 'cache_hit', 'blocked')),
  latency_ms int,
  error text,
  created_at timestamptz not null default now()
);
create index ai_usage_organization_created_idx
  on ai_usage (organization_id, created_at desc);

-- Response cache for non-confidential classification only, scoped per
-- organization and keyed by hash; confidential-financial content is
-- never cached (enforced in application code).
create table ai_response_cache (
  organization_id uuid not null references organizations(id),
  cache_hash char(64) not null,
  task_class text not null,
  provider text not null,
  model_id text not null,
  response_text text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, cache_hash)
);

-- Stage II: Digital Twin snapshots. The payload is the full deterministic
-- twin (with provenance per value) at taken_at; health_score is the
-- transparent weighted formula result, null when data was insufficient.
create table twin_snapshots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  taken_at timestamptz not null default now(),
  health_score int check (health_score is null or health_score between 0 and 100),
  payload jsonb not null,
  created_by uuid references users(id)
);
create index twin_snapshots_organization_taken_idx
  on twin_snapshots (organization_id, taken_at desc);

-- Stage II agents: rule-based analysts over the twin. A run records what
-- was executed and what it found; findings are deduplicated while open by
-- (organization_id, dedupe_key). Agents never execute financial
-- operations in this stage — findings are warnings and recommendations.
create table agent_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  agent_id text not null check (agent_id in ('cfo', 'future', 'guardian', 'tax', 'accountant', 'ngo',
                        'ceo', 'strategist', 'red-team', 'scout', 'legal', 'operator', 'learning')),
  trigger text not null default 'manual' check (trigger in ('manual', 'schedule')),
  status text not null default 'running'
    check (status in ('running', 'completed', 'failed')),
  findings_count int not null default 0,
  new_findings_count int not null default 0,
  cost_micro_usd bigint not null default 0,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_by uuid references users(id)
);
create index agent_runs_organization_started_idx
  on agent_runs (organization_id, started_at desc);

create table agent_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  run_id uuid references agent_runs(id),
  agent_id text not null check (agent_id in ('cfo', 'future', 'guardian', 'tax', 'accountant', 'ngo',
                        'ceo', 'strategist', 'red-team', 'scout', 'legal', 'operator', 'learning')),
  type text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  title text not null,
  description text not null,
  evidence jsonb not null default '[]'::jsonb,
  recommendation text not null,
  dedupe_key text not null,
  status text not null default 'open'
    check (status in ('open', 'acknowledged', 'dismissed')),
  -- Optional AI explanation via the AI Router (verified:false); the
  -- rule-based finding above is the source of truth.
  ai_explanation text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_by uuid references users(id),
  decided_at timestamptz
);
create unique index agent_findings_open_dedupe_unique
  on agent_findings (organization_id, dedupe_key)
  where status in ('open', 'acknowledged');
create index agent_findings_organization_status_idx
  on agent_findings (organization_id, status, created_at desc);


-- Stage II Tax Engine: versioned deterministic rules (src/domain/tax).
-- Settings are user-confirmed facts about the organization; obligations
-- are generated idempotently from the calendar rules and may be marked
-- done by the user (audited). Estimated amounts are integer grosze and
-- always labelled estimates — never declarations.
create table tax_settings (
  organization_id uuid primary key references organizations(id),
  income_tax_form text not null
    check (income_tax_form in ('pit-scale', 'pit-flat', 'ryczalt', 'cit')),
  ryczalt_rate_bps int
    check (ryczalt_rate_bps is null or ryczalt_rate_bps in
      (1700, 1500, 1400, 1250, 1200, 1000, 850, 550, 300, 200)),
  vat_payer boolean not null default true,
  vat_period text not null default 'monthly'
    check (vat_period in ('monthly', 'quarterly')),
  income_tax_period text not null default 'monthly'
    check (income_tax_period in ('monthly', 'quarterly')),
  cit_small_taxpayer boolean not null default false,
  zus_variant text not null default 'full'
    check (zus_variant in ('full', 'preferential', 'startup-relief',
                           'not-applicable')),
  zus_sickness_insurance boolean not null default true,
  zus_employer boolean not null default false,
  business_start_date date,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table tax_obligations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null
    check (kind in ('vat-jpk', 'vat-jpk-evidence', 'pit-advance',
                    'cit-advance', 'zus', 'pit-annual', 'cit-annual',
                    'zus-health-annual')),
  period text not null, -- YYYY-MM | YYYY-Qn | YYYY
  period_start date not null,
  period_end date not null,
  statutory_due_date date not null,
  due_date date not null, -- shifted to the next working day when needed
  title text not null,
  note text,
  rule_id text not null,
  status text not null default 'upcoming'
    check (status in ('upcoming', 'due', 'overdue', 'done')),
  estimated_amount_minor bigint
    check (estimated_amount_minor is null or estimated_amount_minor >= 0),
  amount_complete boolean not null default false,
  completed_at timestamptz,
  completed_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, kind, period)
);
create index tax_obligations_organization_due_idx
  on tax_obligations (organization_id, due_date);
create index tax_obligations_organization_status_idx
  on tax_obligations (organization_id, status, due_date);

-- Deterministic extraction of purchase-invoice data from FA XML documents
-- (KSeF downloads and manual uploads). One row per document; a failed
-- extraction is stored as failed with the reason, never with guessed
-- amounts. Amounts are integer grosze and may be negative (corrections).
create table purchase_invoice_data (
  document_id uuid primary key references documents(id),
  organization_id uuid not null references organizations(id),
  seller_name text,
  seller_nip text,
  buyer_name text,
  buyer_nip text,
  invoice_number text,
  issue_date date,
  sale_date date,
  currency char(3),
  net_minor bigint,
  vat_minor bigint,
  gross_minor bigint,
  vat_breakdown jsonb not null default '{}'::jsonb,
  extraction_status text not null
    check (extraction_status in ('extracted', 'failed')),
  extraction_error text,
  parser_version text not null,
  extracted_at timestamptz not null default now()
);
create index purchase_invoice_data_organization_issue_idx
  on purchase_invoice_data (organization_id, issue_date);
create index purchase_invoice_data_organization_status_idx
  on purchase_invoice_data (organization_id, extraction_status);

-- Structural extraction of purchase invoices from PDF/image documents
-- (SALDO DOCUMENT INTELLIGENCE). One row per document. Fields carry
-- per-field confidence and source fragments; nothing reaches
-- purchase_invoice_data until a human confirms. Raw text is capped and
-- hashed; the original document stays in document storage.
create table document_extractions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null unique references documents(id),
  organization_id uuid not null references organizations(id),
  status text not null default 'pending'
    check (status in ('pending', 'extracted', 'needs_review',
                      'needs_ocr_provider', 'confirmed', 'rejected')),
  method text
    check (method in ('pdf-text', 'ocr-ai', 'xml')),
  fields jsonb not null default '{}'::jsonb,
  issues jsonb not null default '[]'::jsonb,
  raw_text text,
  raw_text_hash char(64),
  duplicate_of_document_id uuid references documents(id),
  parser_version text not null,
  confirmed_by uuid references users(id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index document_extractions_organization_status_idx
  on document_extractions (organization_id, status, created_at);
-- Duplicate purchase invoice identity (seller NIP + invoice number) is
-- checked in the service against purchase_invoice_data and confirmed
-- extractions; the fields live in jsonb, so no unique index here.

-- Autonomous Daily Briefing (Stage II). One briefing per organization per
-- local date (idempotent generation); content is the deterministic JSON
-- structure plus rendered Markdown. Delivery status is recorded honestly:
-- a failed email never deletes the briefing.
create table briefing_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default true,
  local_time text not null default '07:00'
    check (local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone text not null default 'Europe/Warsaw',
  channels jsonb not null default '["in_app"]'::jsonb,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table briefings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  briefing_date date not null, -- local date in the organization's timezone
  timezone text not null,
  status text not null default 'generated'
    check (status in ('generated', 'delivered', 'failed')),
  headline text not null,
  content jsonb not null,
  markdown text not null,
  delivery_channel text not null default 'in_app'
    check (delivery_channel in ('in_app', 'email')),
  delivery_error text,
  generated_at timestamptz not null default now(),
  delivered_at timestamptz,
  unique (organization_id, briefing_date)
);
create index briefings_organization_date_idx
  on briefings (organization_id, briefing_date desc);

-- SALDO COLLECTIVE LEARNING (Stage II/III foundation). Agents exchange
-- verified experiences recorded from real outcomes (user decisions,
-- extraction corrections, forecast calibration, tax amounts actually
-- paid) — never model opinions. Learning may only adjust finding
-- priority within explicit bounds; it never changes tax rules,
-- permissions or code. Idempotency: one experience per
-- (organization, kind, subject_key); re-recording updates the outcome.
create table agent_experiences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  agent_id text not null check (agent_id in ('cfo', 'future', 'guardian', 'tax', 'accountant', 'ngo',
                        'ceo', 'strategist', 'red-team', 'scout', 'legal', 'operator', 'learning')),
  kind text not null
    check (kind in ('finding_outcome', 'forecast_outcome', 'match_outcome',
                    'extraction_correction', 'tax_outcome',
                    'posting_outcome', 'strategy_outcome',
                    'operator_outcome', 'learning_outcome')),
  subject_key text not null,
  problem text not null,
  assumptions jsonb not null default '{}'::jsonb,
  action text not null,
  predicted jsonb not null default '{}'::jsonb,
  actual jsonb,
  outcome text not null default 'pending'
    check (outcome in ('pending', 'confirmed', 'refuted', 'partial')),
  effectiveness double precision
    check (effectiveness is null or (effectiveness >= 0 and effectiveness <= 1)),
  cost_micro_usd bigint not null default 0 check (cost_micro_usd >= 0),
  source_refs jsonb not null default '[]'::jsonb,
  reliability double precision not null
    check (reliability >= 0 and reliability <= 1),
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'verified')),
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  verified_at timestamptz,
  unique (organization_id, kind, subject_key)
);
create index agent_experiences_organization_agent_idx
  on agent_experiences (organization_id, agent_id, created_at desc);
create index agent_experiences_organization_kind_idx
  on agent_experiences (organization_id, kind, outcome);

-- Memory layers as views over the same records, not separate silos:
-- long-term = verified experiences, errors = refuted, effective
-- strategies = confirmed with high effectiveness. Short-term memory is
-- the open findings / recent runs that already exist.
create view agent_memory_long_term as
  select * from agent_experiences where verification_status = 'verified';
create view agent_memory_errors as
  select * from agent_experiences
   where verification_status = 'verified' and outcome = 'refuted';
create view agent_memory_effective_strategies as
  select * from agent_experiences
   where verification_status = 'verified' and outcome = 'confirmed'
     and effectiveness >= 0.8;

-- Findings carry the bounded, annotated priority influence of learning.
alter table agent_findings
  add column priority int not null default 30,
  add column priority_note text,
  add column experience_refs jsonb not null default '[]'::jsonb;

-- Amount actually paid, declared by the user when closing an obligation;
-- compared with the Tax Engine estimate as a tax_outcome experience.
alter table tax_obligations
  add column actual_amount_minor bigint
    check (actual_amount_minor is null or actual_amount_minor >= 0);

-- SALDO ACCOUNTING: chart of accounts, posting proposals (dekretacja),
-- learned counterparty rules and period closing. A proposal is never a
-- booking: a human approves it, deterministic ledger validation runs, and
-- only then a journal entry exists. Corrections are reversing entries;
-- closed periods are never edited.
alter table accounts
  add column kind text not null default 'settlement'
    check (kind in ('asset', 'liability', 'equity', 'revenue', 'expense',
                    'settlement')),
  add column is_system boolean not null default false,
  add column is_active boolean not null default true,
  add column created_at timestamptz not null default now();

alter table accounting_periods
  add column closed_by uuid references users(id),
  add column created_at timestamptz not null default now();

alter table journal_entries
  add column entry_date date,
  add column source_type text,
  add column source_id text,
  add column posted_at timestamptz,
  add column reversed_by_entry_id uuid references journal_entries(id);
create index journal_entries_organization_period_idx
  on journal_entries (organization_id, period, created_at);
create index journal_lines_organization_account_idx
  on journal_lines (organization_id, account_code);

create table posting_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source_type text not null
    check (source_type in ('sales-invoice', 'purchase-invoice', 'bank-match',
                           'public-law', 'bank-fee')),
  source_id text not null,
  -- One active proposal per source event; a rejected proposal may be
  -- regenerated, a posted one never duplicates.
  source_key text not null,
  period char(7) not null,
  entry_date date not null,
  description text not null,
  lines jsonb not null,
  justification text not null,
  evidence jsonb not null default '[]'::jsonb,
  confidence double precision not null
    check (confidence >= 0 and confidence <= 1),
  counterparty_key text,
  counterparty_label text,
  cost_account_code text,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'posted', 'rejected')),
  journal_entry_id uuid references journal_entries(id),
  decided_by uuid references users(id),
  decided_at timestamptz,
  rejection_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index posting_proposals_active_source_unique
  on posting_proposals (organization_id, source_key)
  where status in ('proposed', 'approved', 'posted');
create index posting_proposals_organization_status_idx
  on posting_proposals (organization_id, status, created_at desc);
create index posting_proposals_organization_period_idx
  on posting_proposals (organization_id, period, status);

-- Learned, explicit counterparty → cost account rules. Created from an
-- approved posting, visible and deletable by the user — accounting
-- experience, not a black box.
create table posting_rules (
  organization_id uuid not null references organizations(id),
  counterparty_key text not null,
  counterparty_label text,
  cost_account_code text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, counterparty_key),
  foreign key (organization_id, cost_account_code)
    references accounts (organization_id, code)
);

-- SALDO NGO PRO: grant projects, budget lines, tranches, cost
-- allocations, donations and reporting deadlines. Restricted grant money
-- is separated from free cash by the GRANT FIREWALL in the domain layer:
-- project balance = tranches received - grant-funded eligible costs.
-- Allocations are deterministic-rule checked; ineligible attempts are
-- stored as rejected with reasons so the NGO agent can surface them.
create table grant_projects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  grantor text not null,
  contract_number text,
  period_start date not null,
  period_end date not null,
  grant_amount_minor bigint not null check (grant_amount_minor > 0),
  own_contribution_required_minor bigint not null default 0
    check (own_contribution_required_minor >= 0),
  -- Basis points of total project value (grant + own contribution).
  own_contribution_required_bps int
    check (own_contribution_required_bps is null
           or own_contribution_required_bps between 0 and 10000),
  -- Indirect-cost cap as basis points of direct eligible costs.
  indirect_cost_limit_bps int
    check (indirect_cost_limit_bps is null
           or indirect_cost_limit_bps between 0 and 10000),
  status text not null default 'draft'
    check (status in ('draft', 'active', 'settling', 'closed')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end >= period_start)
);
create index grant_projects_organization_idx
  on grant_projects (organization_id, status, period_end);

create table grant_budget_lines (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references grant_projects(id) on delete cascade,
  organization_id uuid not null references organizations(id),
  category text not null,
  name text not null,
  limit_minor bigint not null check (limit_minor > 0),
  is_indirect boolean not null default false,
  ordinal int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, name)
);
create index grant_budget_lines_project_idx
  on grant_budget_lines (project_id, ordinal);

create table grant_tranches (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references grant_projects(id) on delete cascade,
  organization_id uuid not null references organizations(id),
  label text not null,
  planned_date date not null,
  planned_amount_minor bigint not null check (planned_amount_minor > 0),
  received_date date,
  received_amount_minor bigint
    check (received_amount_minor is null or received_amount_minor > 0),
  transaction_id uuid references bank_transactions(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((received_date is null) = (received_amount_minor is null))
);
create index grant_tranches_project_idx
  on grant_tranches (project_id, planned_date);

-- Cost allocation to a project budget line. Exactly one source: a
-- confirmed purchase document, a posted journal entry, a bank outflow,
-- or a manual non-cash volunteer valuation. Rejected attempts are kept
-- with reasons; sums and limits count eligible rows only.
create table project_cost_allocations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  project_id uuid not null references grant_projects(id),
  budget_line_id uuid not null references grant_budget_lines(id),
  source_type text not null
    check (source_type in ('document', 'journal-entry', 'bank-transaction',
                           'manual')),
  document_id uuid references documents(id),
  journal_entry_id uuid references journal_entries(id),
  transaction_id uuid references bank_transactions(id),
  allocated_minor bigint not null check (allocated_minor > 0),
  funding_source text not null
    check (funding_source in ('grant', 'own', 'donation', 'volunteer')),
  cost_date date not null,
  description text not null default '',
  declared_category text,
  eligibility_status text not null
    check (eligibility_status in ('eligible', 'rejected')),
  eligibility_reasons jsonb not null default '[]'::jsonb,
  eligibility_warnings jsonb not null default '[]'::jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (
    (source_type = 'document' and document_id is not null
       and journal_entry_id is null and transaction_id is null)
    or (source_type = 'journal-entry' and journal_entry_id is not null
       and document_id is null and transaction_id is null)
    or (source_type = 'bank-transaction' and transaction_id is not null
       and document_id is null and journal_entry_id is null)
    or (source_type = 'manual' and document_id is null
       and journal_entry_id is null and transaction_id is null)
  )
);
create index project_cost_allocations_project_idx
  on project_cost_allocations (project_id, eligibility_status, cost_date);
create index project_cost_allocations_organization_idx
  on project_cost_allocations (organization_id, created_at desc);
create index project_cost_allocations_document_idx
  on project_cost_allocations (document_id)
  where document_id is not null;

create table donations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  donor_name text,
  anonymous boolean not null default false,
  amount_minor bigint not null check (amount_minor > 0),
  donation_date date not null,
  purpose text,
  restricted boolean not null default false,
  transaction_id uuid references bank_transactions(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (anonymous or donor_name is not null),
  check (not restricted or purpose is not null)
);
create index donations_organization_date_idx
  on donations (organization_id, donation_date desc);

-- A restricted donation feeds a project's own contribution only through
-- this explicit allocation; unused restricted donations stay behind the
-- Grant Firewall.
create table donation_allocations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  donation_id uuid not null references donations(id),
  project_id uuid not null references grant_projects(id),
  amount_minor bigint not null check (amount_minor > 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (donation_id, project_id)
);
create index donation_allocations_project_idx
  on donation_allocations (project_id);

-- Grant reporting deadlines are contractual, not tax obligations, so
-- they live in their own table and are integrated into the Daily
-- Briefing and the NGO agent instead of tax_obligations.
create table grant_deadlines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  project_id uuid not null references grant_projects(id) on delete cascade,
  title text not null,
  kind text not null default 'report'
    check (kind in ('report', 'final-report', 'other')),
  due_date date not null,
  status text not null default 'upcoming'
    check (status in ('upcoming', 'done')),
  completed_at timestamptz,
  completed_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index grant_deadlines_organization_due_idx
  on grant_deadlines (organization_id, status, due_date);

-- Saved financial reports (Autonomous Reporting). The payload is the full
-- deterministic report JSON at generation time, so history never changes
-- when source data is later corrected. One report per kind+period makes
-- the monthly autonomous generation idempotent.
create table reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('summary', 'monthly')),
  period_start date not null,
  period_end date not null,
  payload jsonb not null,
  generated_by uuid references users(id),
  generation_source text not null default 'manual'
    check (generation_source in ('manual', 'cron')),
  generated_at timestamptz not null default now(),
  check (period_end >= period_start),
  unique (organization_id, kind, period_start, period_end)
);
create index reports_organization_generated_idx
  on reports (organization_id, generated_at desc);

-- Etap III COLLECTIVE: CEO decision packages. STRATEGIST simulates,
-- RED TEAM criticizes, GUARDIAN verifies, CEO coordinates — the human
-- decides. A package never executes anything; the decision (with reason)
-- feeds the experience memory as strategy_outcome. One open (proposed)
-- package per dedupe_key so repeated CEO runs do not pile up duplicates.
create table decision_packages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  run_id uuid references agent_runs(id),
  topic text not null,
  problem text not null,
  options jsonb not null default '[]'::jsonb,
  red_team jsonb not null default '{}'::jsonb,
  guardian jsonb not null default '{}'::jsonb,
  ceo_recommendation text not null,
  recommended_option_id text not null,
  priorities jsonb not null default '[]'::jsonb,
  conflicts jsonb not null default '[]'::jsonb,
  finding_ids jsonb not null default '[]'::jsonb,
  dedupe_key text not null,
  status text not null default 'proposed'
    check (status in ('proposed', 'accepted', 'rejected', 'deferred')),
  decision_reason text,
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index decision_packages_open_dedupe_unique
  on decision_packages (organization_id, dedupe_key)
  where status = 'proposed';
create index decision_packages_organization_status_idx
  on decision_packages (organization_id, status, created_at desc);

-- Etap III SCOUT: cached NBP table-A middle rates (public official
-- source, no key). Global reference data, not tenant data; fetched only
-- on explicit refresh, never fabricated on error. The effective date
-- and table number travel with every rate so provenance is explicit.
create table fx_rates (
  id uuid primary key default gen_random_uuid(),
  currency_code char(3) not null,
  currency_name text not null,
  mid_rate numeric(18,6) not null check (mid_rate > 0),
  table_no text not null,
  effective_date date not null,
  source text not null default 'nbp-table-a',
  fetched_at timestamptz not null default now(),
  unique (currency_code, effective_date)
);
create index fx_rates_effective_idx on fx_rates (effective_date desc);

-- Etap III LEGAL: compliance profile per organization (fiscal-year end
-- drives statement/CIT deadlines; OPP status adds public-benefit
-- reporting duties). Defaults: calendar fiscal year, no OPP status.
create table legal_profiles (
  organization_id uuid primary key references organizations(id),
  fiscal_year_end_month int not null default 12
    check (fiscal_year_end_month between 1 and 12),
  opp_status boolean not null default false,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Etap III LEGAL: legal-change registry. Global seed entries
-- (organization_id null) are verified against official sources; manual
-- entries belong to one organization and require a source link.
-- A change without a verifiable source does not enter the registry.
create table legal_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id),
  dedupe_key text not null,
  title text not null,
  description text not null,
  legal_basis text not null,
  source_name text not null,
  source_url text not null check (source_url like 'https://%'),
  effective_date date not null,
  applies_to jsonb not null default '[]'::jsonb,
  impact text not null,
  origin text not null default 'manual' check (origin in ('seed', 'manual')),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create unique index legal_changes_global_dedupe_unique
  on legal_changes (dedupe_key) where organization_id is null;
create unique index legal_changes_org_dedupe_unique
  on legal_changes (organization_id, dedupe_key)
  where organization_id is not null;
create index legal_changes_effective_idx
  on legal_changes (effective_date);

-- Etap III OPERATOR: safe internal task queue. Kinds are an allow-list
-- of reversible operations without financial/legal effect; mandate-only
-- work (payments, invoice sending, booking, external e-mail) cannot be
-- queued at all. Claim is atomic (for update skip locked), retries use
-- exponential backoff, exhausted tasks land in dead-letter (failed)
-- with the reason. steps records the PCAFE-lite trail.
create table operator_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed', 'blocked', 'cancelled')),
  scheduled_for timestamptz not null default now(),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 3 check (max_attempts between 1 and 10),
  idempotency_key text not null,
  result jsonb,
  error text,
  steps jsonb not null default '[]'::jsonb,
  created_by_kind text not null default 'human'
    check (created_by_kind in ('agent', 'human', 'schedule')),
  created_by uuid references users(id),
  claimed_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, idempotency_key)
);
create index operator_tasks_due_idx
  on operator_tasks (status, scheduled_for)
  where status = 'queued';
create index operator_tasks_organization_created_idx
  on operator_tasks (organization_id, created_at desc);

create table operator_schedules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted')),
  cadence text not null check (cadence in ('daily', 'weekly', 'monthly')),
  hour int not null default 7 check (hour between 0 and 23),
  enabled boolean not null default true,
  next_run_at timestamptz not null,
  last_run_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, kind, cadence)
);
create index operator_schedules_due_idx
  on operator_schedules (next_run_at) where enabled;

-- Etap III LEARNING: tuning proposals are shadow-backtested suggestions;
-- only a human decision activates a parameter. Parameters are bounded
-- priority adjustments (-15..15), versioned, one active version per key,
-- rollback writes a new version with the previous value. Learning never
-- touches tax rules, permissions or code.
create table tuning_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  parameter_key text not null,
  agent_id text not null,
  finding_type text not null,
  current_value int not null check (current_value between -15 and 15),
  proposed_value int not null check (proposed_value between -15 and 15),
  rationale text not null,
  backtest jsonb not null default '{}'::jsonb,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'rejected')),
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index tuning_proposals_open_unique
  on tuning_proposals (organization_id, parameter_key)
  where status = 'proposed';
create index tuning_proposals_organization_status_idx
  on tuning_proposals (organization_id, status, created_at desc);

create table learning_parameters (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  parameter_key text not null,
  value int not null check (value between -15 and 15),
  version int not null check (version >= 1),
  active boolean not null default true,
  source_proposal_id uuid references tuning_proposals(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, parameter_key, version)
);
create unique index learning_parameters_active_unique
  on learning_parameters (organization_id, parameter_key)
  where active;

-- P0-3: database backup runs (global registry; briefing freshness alert).
create table backup_runs (
  id uuid primary key,
  status text not null default 'running'
    check (status in ('running', 'done', 'failed')),
  trigger text not null,
  target_kind text not null check (target_kind in ('s3', 'local')),
  dump_key text,
  manifest_key text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  sha256 char(64),
  migration_version int,
  encrypted boolean not null default false,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index backup_runs_started_idx on backup_runs (started_at desc);
create index backup_runs_status_finished_idx
  on backup_runs (status, finished_at desc);

-- P0-5 auth completion (snapshot; zrodlo prawdy: migracja 0004)
alter table users
  add column session_idle_timeout_minutes integer
    check (session_idle_timeout_minutes is null
      or session_idle_timeout_minutes between 15 and 10080),
  add column password_changed_at timestamptz;

alter table sessions
  add column user_agent text,
  add column ip_address text;

-- Enrollment jest dwufazowy: pending sekret nie zastepuje aktywnego, dopoki
-- uzytkownik nie potwierdzi go kodem TOTP. last_totp_counter blokuje replay
-- tego samego kodu w oknie tolerancji zegara.
alter table mfa_secrets
  add column pending_secret_encrypted text,
  add column pending_expires_at timestamptz,
  add column last_totp_counter bigint;

-- Wiersze sprzed enrollmentu UI: wlaczona flaga MFA oznacza aktywny sekret.
update mfa_secrets s
   set confirmed_at = coalesce(s.confirmed_at, s.created_at)
  from users u
 where u.id = s.user_id and u.mfa_enabled;

create unique index mfa_recovery_codes_user_hash_unique
  on mfa_recovery_codes (user_id, code_hash);

alter table memberships
  add column created_at timestamptz not null default now(),
  add column invited_by uuid references users(id);

create table auth_tokens (
  id uuid primary key default gen_random_uuid(),
  purpose text not null check (purpose in (
    'email_verification', 'password_reset', 'invitation'
  )),
  user_id uuid references users(id) on delete cascade,
  organization_id uuid references organizations(id) on delete cascade,
  email citext not null,
  token_hash char(64) not null unique,
  payload jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (
    (purpose = 'invitation' and organization_id is not null)
    or (purpose <> 'invitation' and user_id is not null)
  )
);
create index auth_tokens_lookup_idx
  on auth_tokens (purpose, email, created_at desc);
create index auth_tokens_organization_idx
  on auth_tokens (organization_id, purpose, expires_at)
  where organization_id is not null;
create index auth_tokens_user_idx
  on auth_tokens (user_id, purpose, created_at desc)
  where user_id is not null;

-- Ustawienia per organizacja. seat_limit null = brak limitu w mechanizmie;
-- wartosc limitu dla pakietu jest decyzja wlasciciela produktu, kod jej
-- nie wymysla ani nie wpisuje domyslnie.
create table organization_auth_settings (
  organization_id uuid primary key references organizations(id) on delete cascade,
  require_mfa_privileged boolean not null default false,
  mfa_required_since timestamptz,
  mfa_grace_days integer not null default 14
    check (mfa_grace_days between 0 and 90),
  require_verified_email_privileged boolean not null default false,
  seat_limit integer check (seat_limit is null or seat_limit > 0),
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into organization_auth_settings (organization_id)
select id from organizations
on conflict (organization_id) do nothing;

-- Audyt zdarzen konta (organizacyjny lancuch audytu wymaga organization_id,
-- a reset hasla czy uzycie kodu odzyskiwania organizacji nie maja).
-- details nigdy nie zawiera tokenow, kodow ani hasel.
create table auth_audit_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id) on delete set null,
  organization_id uuid references organizations(id) on delete set null,
  actor_user_id uuid references users(id) on delete set null,
  action text not null,
  subject text not null,
  details jsonb not null default '{}'::jsonb,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index auth_audit_events_user_idx
  on auth_audit_events (user_id, created_at desc);
create index auth_audit_events_organization_idx
  on auth_audit_events (organization_id, created_at desc)
  where organization_id is not null;

-- P0-8 platnosci (snapshot; zrodlo prawdy: migracja 0005)
create table billing_customers (
  organization_id uuid primary key references organizations(id) on delete cascade,
  stripe_customer_id text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references organizations(id) on delete cascade,
  plan_kind text not null check (plan_kind in ('jdg', 'company', 'ngo')),
  plan_id text not null check (plan_id in ('jdg-pro', 'spolka-pro', 'ngo-pro')),
  status text not null check (status in (
    'trialing', 'active', 'past_due', 'canceled', 'incomplete',
    'incomplete_expired', 'unpaid', 'paused'
  )),
  stripe_subscription_id text unique,
  stripe_price_id text,
  -- Snapshot cennika z chwili utworzenia/zmiany subskrypcji (grosze).
  price_net_minor integer not null check (price_net_minor > 0),
  price_gross_minor integer check (price_gross_minor is null or price_gross_minor > 0),
  currency text not null default 'PLN' check (currency = 'PLN'),
  current_period_start timestamptz,
  current_period_end timestamptz,
  trial_end timestamptz,
  cancel_at_period_end boolean not null default false,
  canceled_at timestamptz,
  -- Od kiedy subskrypcja jest past_due (start okresu laski). Ustawiane
  -- czasem zdarzenia Stripe, czyszczone po udanej platnosci.
  past_due_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subscriptions_status_idx on subscriptions (status);

-- Idempotencja webhookow: kazde zdarzenie Stripe przetwarzane raz.
-- payload trzymamy do audytu/replay diagnostycznego; nie zawiera danych
-- karty (Stripe ich nie wysyla w zdarzeniach Billing).
create table billing_events (
  stripe_event_id text primary key,
  type text not null,
  organization_id uuid references organizations(id) on delete set null,
  payload jsonb not null,
  processed_at timestamptz not null default now()
);
create index billing_events_organization_idx
  on billing_events (organization_id, processed_at desc)
  where organization_id is not null;

create table billing_invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  stripe_invoice_id text not null unique,
  stripe_subscription_id text,
  number text,
  status text not null,
  currency text not null default 'PLN',
  net_minor integer,
  vat_minor integer,
  gross_minor integer,
  amount_paid_minor integer,
  hosted_invoice_url text,
  invoice_pdf_url text,
  period_start timestamptz,
  period_end timestamptz,
  issued_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index billing_invoices_organization_idx
  on billing_invoices (organization_id, created_at desc);

-- P0-9 RODO (snapshot; zrodlo prawdy: migracja 0006)
alter table organizations
  add column deletion_requested_at timestamptz,
  add column deletion_scheduled_for timestamptz,
  add column deleted_at timestamptz,
  add column anonymized_at timestamptz;

alter table users
  add column deletion_requested_at timestamptz,
  add column deletion_scheduled_for timestamptz,
  add column deleted_at timestamptz,
  add column anonymized_at timestamptz;

-- Wersje dokumentow prawnych. is_current wskazuje wersje wymagana do
-- akceptacji; zmiana wersji w tej tabeli (deploy) wymusza ponowna
-- akceptacje przy logowaniu / pierwszym uzyciu organizacji.
create table legal_documents (
  kind text not null check (kind in ('terms', 'privacy', 'dpa', 'cookies')),
  version text not null,
  title text not null,
  effective_at timestamptz not null default now(),
  is_current boolean not null default false,
  draft boolean not null default true,
  primary key (kind, version)
);
create unique index legal_documents_current_unique
  on legal_documents (kind) where is_current;

insert into legal_documents (kind, version, title, is_current, draft) values
  ('terms', '2026-12-12-draft.1', 'Regulamin SALDO', true, true),
  ('privacy', '2026-12-12-draft.1', 'Polityka prywatności SALDO', true, true),
  ('dpa', '2026-12-12-draft.1', 'Umowa powierzenia przetwarzania danych (DPA)', true, true),
  ('cookies', '2026-12-12-draft.1', 'Polityka cookies SALDO', true, true)
on conflict (kind, version) do nothing;

-- Zgody: regulamin i prywatnosc (wymagane), marketing (osobna, odwolywalna).
-- Kazdy wpis to zdarzenie z wersja dokumentu; biezacy stan to najnowszy wpis.
create table consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  organization_id uuid references organizations(id) on delete set null,
  document_kind text not null check (document_kind in ('terms', 'privacy', 'marketing')),
  document_version text not null,
  granted boolean not null,
  source text not null default 'settings'
    check (source in ('registration', 'invitation', 'login', 'settings')),
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index consent_records_user_idx
  on consent_records (user_id, document_kind, created_at desc);

-- Rejestr podprocesorow. Seed to faktyczne KATEGORIE integracji SALDO
-- oznaczone do uzupelnienia przez wlasciciela (konkretny dostawca, kraj,
-- status DPA) — rejestr nie wymysla umow, ktorych nie ma.
create table subprocessors (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text not null,
  purpose text not null,
  country text not null default 'do uzupełnienia',
  dpa_status text not null default 'to_complete'
    check (dpa_status in ('signed', 'pending', 'to_complete', 'not_applicable')),
  data_categories text not null default '',
  optional boolean not null default false,
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into subprocessors (name, category, purpose, data_categories, optional, notes) values
  ('Hosting aplikacji i bazy danych (dostawca do uzupełnienia)', 'hosting',
   'Utrzymanie aplikacji SALDO i bazy PostgreSQL w UE',
   'wszystkie dane konta i organizacji', false,
   'Właściciel uzupełnia konkretnego dostawcę, region i status DPA przed produkcją.'),
  ('Magazyn obiektowy S3-compatible (dostawca do uzupełnienia)', 'storage',
   'Przechowywanie dokumentów źródłowych i pakietów eksportu',
   'dokumenty organizacji, pakiety eksportu', false,
   'Właściciel uzupełnia dostawcę, region, wersjonowanie i status DPA.'),
  ('Stripe', 'payments',
   'Płatności i subskrypcje PRO (Checkout, portal klienta, faktury abonamentowe)',
   'dane płatnika organizacji, kwoty abonamentu; dane karty wyłącznie u Stripe', false,
   'Status DPA i region przetwarzania do potwierdzenia na koncie Stripe właściciela.'),
  ('Usługa SMTP transakcyjnego (dostawca do uzupełnienia)', 'email',
   'Wysyłka emaili transakcyjnych (weryfikacja, reset hasła, zaproszenia, briefing)',
   'adres email, treść powiadomień', false,
   'Właściciel uzupełnia dostawcę, SPF/DKIM/DMARC i status DPA.'),
  ('Dostawcy AI z AI Routera (opcjonalnie, po zatwierdzeniu DPA)', 'ai',
   'Opcjonalne wyjaśnienia i ekstrakcja wyłącznie dla dostawców zatwierdzonych polityką danych',
   'agregaty wewnętrzne; dane poufne finansowe tylko do dostawców zatwierdzonych', true,
   'Domyślnie żaden dostawca nie jest zatwierdzony dla danych poufnych finansowych.'),
  ('Salt Edge (Open Banking AIS, opcjonalnie)', 'banking',
   'Odczyt rachunków i transakcji po zgodzie w banku',
   'rachunki i transakcje bankowe organizacji', true,
   'Aktywny dopiero po podłączeniu konta partnerskiego i DPA.'),
  ('Krajowy System e-Faktur (Ministerstwo Finansów)', 'statutory',
   'Wysyłka i odbiór faktur ustrukturyzowanych — odbiorca ustawowy, nie podprocesor',
   'faktury sprzedaży i zakupu', false,
   'Przetwarzanie na podstawie przepisów prawa; DPA nie dotyczy.')
on conflict (name) do nothing;

-- Zadania eksportu danych. Pakiet ZIP lezy w magazynie dokumentow pod
-- kluczem privacy-exports/...; link pobrania jest jednorazowy (hash
-- tokenu), wazny 24 h od gotowosci.
create table data_export_jobs (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('organization', 'user')),
  organization_id uuid references organizations(id) on delete set null,
  user_id uuid references users(id) on delete set null,
  requested_by uuid references users(id) on delete set null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'ready', 'failed', 'expired', 'downloaded')),
  storage_key text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  sha256 char(64),
  download_token_hash char(64) unique,
  manifest jsonb not null default '{}'::jsonb,
  error text,
  expires_at timestamptz,
  downloaded_at timestamptz,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  check ((scope = 'organization' and organization_id is not null)
      or (scope = 'user' and user_id is not null))
);
create index data_export_jobs_organization_idx
  on data_export_jobs (organization_id, created_at desc)
  where organization_id is not null;
create index data_export_jobs_user_idx
  on data_export_jobs (user_id, created_at desc)
  where user_id is not null;
create index data_export_jobs_status_idx
  on data_export_jobs (status, created_at);

-- Zadania usuniecia z karencja (domyslnie 14 dni) i raportem purge.
create table deletion_requests (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('organization', 'user')),
  organization_id uuid references organizations(id) on delete set null,
  user_id uuid references users(id) on delete set null,
  requested_by uuid references users(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'cancelled', 'processing', 'completed',
                      'completed_with_legal_hold', 'failed')),
  scheduled_for timestamptz not null,
  cancelled_at timestamptz,
  completed_at timestamptz,
  report jsonb not null default '{}'::jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((scope = 'organization' and organization_id is not null)
      or (scope = 'user' and user_id is not null))
);
create unique index deletion_requests_pending_organization_unique
  on deletion_requests (organization_id)
  where scope = 'organization' and status in ('pending', 'processing');
create unique index deletion_requests_pending_user_unique
  on deletion_requests (user_id)
  where scope = 'user' and status in ('pending', 'processing');
create index deletion_requests_due_idx
  on deletion_requests (status, scheduled_for);

-- Legal hold: kategorie objete obowiazkiem przechowywania (ksiegowosc /
-- podatki, orientacyjnie 5 lat) nie sa kasowane w purge do retain_until.
-- Podstawa i data konca sa jawne; wartosci potwierdza prawnik.
create table legal_holds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  category text not null check (category in ('accounting-tax', 'billing', 'audit')),
  legal_basis text not null,
  retain_until date not null,
  status text not null default 'active' check (status in ('active', 'released')),
  notes text,
  created_by uuid references users(id) on delete set null,
  released_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index legal_holds_active_unique
  on legal_holds (organization_id, category) where status = 'active';
create index legal_holds_organization_idx
  on legal_holds (organization_id, status, retain_until);



-- P0-13 onboarding: wizard progress (navigation state only; the
-- activation checklist is derived from real tables) and historical
-- CSV import reports citing the import file document (Evidence ID).
create table onboarding_state (
  organization_id uuid primary key references organizations(id),
  current_step text not null default 'profile'
    check (current_step in ('profile', 'security', 'integrations', 'data', 'activation')),
  skipped jsonb not null default '[]'::jsonb,
  checklist_hidden_at timestamptz,
  checklist_hidden_by uuid references users(id),
  welcome_email_status text
    check (welcome_email_status is null or welcome_email_status in
      ('sent', 'captured-test', 'not_configured', 'failed')),
  welcome_email_at timestamptz,
  opening_balance_minor bigint,
  opening_balance_date date,
  opening_balance_account_id uuid references bank_accounts(id),
  activation_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table onboarding_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('sales', 'purchase')),
  mode text not null check (mode in ('all-or-nothing', 'partial')),
  document_id uuid references documents(id),
  original_filename text,
  rows_total int not null default 0,
  rows_imported int not null default 0,
  rows_skipped_duplicate int not null default 0,
  rows_error int not null default 0,
  mapping jsonb not null default '{}'::jsonb,
  errors jsonb not null default '[]'::jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index onboarding_imports_organization_idx
  on onboarding_imports (organization_id, created_at desc);

-- P0-12/P0-7 scheduler + monitoring (migration 0008 snapshot).
create table job_runs (
  id uuid primary key default gen_random_uuid(),
  job_id text not null,
  slot_at timestamptz not null,
  status text not null
    check (status in ('running', 'done', 'failed', 'skipped')),
  trigger text not null default 'dispatch'
    check (trigger in ('dispatch', 'catch-up', 'manual', 'skipped')),
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms int check (duration_ms is null or duration_ms >= 0),
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  unique (job_id, slot_at)
);
create index job_runs_job_started_idx on job_runs (job_id, created_at desc);
create index job_runs_status_idx on job_runs (status, created_at desc);

create table alert_events (
  id uuid primary key default gen_random_uuid(),
  kind text not null
    check (kind in ('job-failed', 'backup-stale', 'health-degraded',
                    'operator-dead-letter', 'test')),
  dedupe_key text not null,
  severity text not null check (severity in ('warning', 'critical')),
  title text not null,
  detail text not null,
  channels jsonb not null default '{}'::jsonb,
  suppressed boolean not null default false,
  created_at timestamptz not null default now()
);
create index alert_events_dedupe_idx
  on alert_events (dedupe_key, created_at desc);
create index alert_events_created_idx on alert_events (created_at desc);

-- Etap V i18n + multi-currency (migration 0010 snapshot).
-- users.preferred_locale ('pl-PL'|'en-GB'), organizations.language
-- ('pl'|'en'), organizations.base_currency ('PLN'|'EUR'|'USD'),
-- organizations.locale ('pl-PL'|'en-GB'); sales_invoices and
-- purchase_invoice_data gain fx_rate_micro, fx_rate_date, fx_table_no,
-- base_net_minor, base_vat_minor, base_gross_minor (PLN equivalents,
-- NULL = explicitly unvalued foreign invoice).
create table fx_differences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source_kind text not null check (source_kind in ('sales', 'purchase')),
  source_id uuid not null,
  transaction_id uuid not null references bank_transactions(id),
  currency char(3) not null check (currency in ('EUR', 'USD')),
  amount_minor bigint not null,
  booked_rate_micro bigint not null,
  settlement_rate_micro bigint not null,
  booked_pln_minor bigint not null,
  settled_pln_minor bigint not null,
  difference_pln_minor bigint not null,
  direction text not null check (direction in ('gain', 'loss', 'none')),
  debit_account text,
  credit_account text,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  unique (organization_id, source_kind, source_id, transaction_id)
);
create index fx_differences_organization_idx
  on fx_differences (organization_id, created_at desc);
-- JPK_V7 generation (structure version (3), periods from 2026-02-01).
--
-- SALDO generates the XML file and stores it as a document with an
-- Evidence ID. Submission to the MF gateway is NOT faked: the user
-- signs/sends the file externally (Klient JPK_WEB / e-mikrofirma /
-- accounting software) and records the filing plus the UPO here.
-- See docs/JPK_V7.md for official sources and limitations.

-- Taxpayer identification for Podmiot1 + KodUrzedu. A natural person
-- (JDG) is identified by first name, surname and date of birth; other
-- taxpayers by full name (organizations.legal_name). Nothing is
-- guessed from the legal name: missing data blocks generation.
alter table tax_settings
  add column jpk_tax_office_code text
    check (jpk_tax_office_code is null or jpk_tax_office_code ~ '^[0-9]{4}$'),
  add column jpk_contact_email text,
  add column jpk_contact_phone text,
  add column jpk_first_name text,
  add column jpk_last_name text,
  add column jpk_birth_date date;

-- JPK markers on sales invoices: GTU_01..GTU_13, procedure markers,
-- evidence type (RO/WEW/FP) and the KSeF marker used when the invoice
-- has no KSeF number yet (OFF/BFK/DI). Null marker = derived at
-- generation time (NrKSeF when present, DI for RO/WEW, else BFK).
alter table sales_invoices
  add column jpk_gtu_codes text[] not null default '{}',
  add column jpk_procedure_codes text[] not null default '{}',
  add column jpk_document_code text
    check (jpk_document_code is null or jpk_document_code in ('RO', 'WEW', 'FP')),
  add column jpk_ksef_marker text
    check (jpk_ksef_marker is null or jpk_ksef_marker in ('OFF', 'BFK', 'DI')),
  add column jpk_counterparty_country text
    check (jpk_counterparty_country is null
           or jpk_counterparty_country ~ '^[A-Z]{2}$');

-- Purchase side: evidence type (MK/VAT_RR/WEW), KSeF marker, receipt
-- date (DataWplywu), fixed-asset classification (K_40/K_41 vs
-- K_42/K_43) and the IMP procedure flag (import of goods).
alter table purchase_invoice_data
  add column jpk_document_code text
    check (jpk_document_code is null
           or jpk_document_code in ('MK', 'VAT_RR', 'WEW')),
  add column jpk_ksef_marker text
    check (jpk_ksef_marker is null or jpk_ksef_marker in ('OFF', 'BFK', 'DI')),
  add column jpk_receipt_date date,
  add column jpk_fixed_asset boolean not null default false,
  add column jpk_imp boolean not null default false,
  add column jpk_counterparty_country text
    check (jpk_counterparty_country is null
           or jpk_counterparty_country ~ '^[A-Z]{2}$');

-- One row per generated file. Idempotent per organization + kind +
-- evidence month + correction number: regenerating the same slot
-- returns the stored file instead of creating a duplicate.
create table jpk_files (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('monthly', 'quarterly')),
  -- Evidence month YYYY-MM (JPK_V7K evidence is monthly; the
  -- declaration in the third month covers the whole quarter).
  period char(7) not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  declaration_period text, -- YYYY-MM | YYYY-Qn | null (evidence only)
  structure_version int not null default 3,
  correction_no int not null default 0 check (correction_no >= 0),
  correction_reason text,
  status text not null default 'generated'
    check (status in ('generated', 'validated', 'submitted',
                      'accepted', 'rejected')),
  checksum char(64) not null,
  document_id uuid not null references documents(id),
  upo_document_id uuid references documents(id),
  validation jsonb not null default '{}'::jsonb,
  declaration jsonb,
  sales_count int not null default 0,
  purchase_count int not null default 0,
  output_vat_minor bigint,
  input_vat_minor bigint,
  payable_minor bigint,
  excess_minor bigint,
  generated_by uuid references users(id),
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, kind, period, correction_no)
);
create index jpk_files_organization_period_idx
  on jpk_files (organization_id, period desc, correction_no desc);
-- (migration 0011 snapshot above)

-- KSeF corrections (migration 0012 snapshot; source of truth:
-- db/migrations/0012_ksef_corrections.sql)
-- KSeF corrective invoices (faktury korygujące, FA(3) RodzajFaktury=KOR).
--
-- A sales correction is a sales_invoices row with document_type =
-- 'correction'. Its net/vat/gross are SIGNED DIFFERENCES (after -
-- before), exactly like FA(3) P_13/P_14/P_15; its lines are the
-- after-state and correction_before snapshots the before-state lines
-- and party data. correction_of_invoice_id is the immediate document
-- being corrected (an invoice or a previous correction — chains),
-- correction_root_invoice_id is the root original that
-- DaneFaKorygowanej always references. vat_settlement_date is the
-- art. 29a settlement date; null means "not yet settleable" (offline
-- in-minus correction without buyer confirmation) and such a
-- correction must not enter VAT registers/JPK yet.
-- See docs/KSEF_CORRECTIONS.md for official sources.

alter table sales_invoices
  add column document_type text not null default 'invoice'
    check (document_type in ('invoice', 'correction')),
  add column correction_of_invoice_id uuid references sales_invoices(id),
  add column correction_root_invoice_id uuid references sales_invoices(id),
  add column correction_reason text,
  add column correction_type int
    check (correction_type is null or correction_type in (1, 2, 3)),
  add column correction_direction text
    check (correction_direction is null or correction_direction in
           ('in_minus', 'in_plus', 'mixed', 'formal')),
  add column correction_path text
    check (correction_path is null or correction_path in ('ksef', 'offline')),
  add column correction_before jsonb,
  add column corrected_number text,
  add column corrected_issue_date date,
  add column corrected_ksef_number text,
  add column vat_settlement_date date,
  add column buyer_confirmation_date date;

-- Ordinary invoices keep positive totals; corrections carry signed
-- differences (negative in minus, zero for a formal correction).
alter table sales_invoices drop constraint if exists sales_invoices_net_minor_check;
alter table sales_invoices drop constraint if exists sales_invoices_vat_minor_check;
alter table sales_invoices drop constraint if exists sales_invoices_gross_minor_check;
alter table sales_invoices add constraint sales_invoices_amounts_check
  check (
    (document_type = 'invoice' and net_minor > 0 and vat_minor >= 0
       and gross_minor > 0)
    or document_type = 'correction'
  );
alter table sales_invoices add constraint sales_invoices_correction_link_check
  check (
    (document_type = 'invoice' and correction_of_invoice_id is null)
    or (document_type = 'correction'
        and correction_of_invoice_id is not null
        and correction_root_invoice_id is not null
        and correction_path is not null)
  );

-- 'issued_offline': a correction issued outside KSeF (explicit path for
-- originals without a KSeF number); never resent to KSeF afterwards.
alter table sales_invoices drop constraint if exists sales_invoices_status_check;
alter table sales_invoices add constraint sales_invoices_status_check
  check (status in ('draft', 'sending', 'sent', 'accepted', 'rejected',
                    'error', 'needs_reconciliation', 'imported',
                    'issued_offline'));

-- Separate numbering series: FV/<year>/<n> and KOR/<year>/<n>.
alter table sales_invoices
  drop constraint if exists sales_invoices_organization_id_issue_year_sequence_key;
create unique index sales_invoices_numbering_unique
  on sales_invoices (organization_id, issue_year, document_type, sequence)
  where sequence is not null;
create index sales_invoices_correction_root_idx
  on sales_invoices (organization_id, correction_root_invoice_id, created_at);
create index sales_invoices_correction_of_idx
  on sales_invoices (organization_id, correction_of_invoice_id);
create index sales_invoices_vat_settlement_idx
  on sales_invoices (organization_id, vat_settlement_date);

-- After-state correction lines may be zero (removed position /
-- correction to zero); the sign lives in the difference totals.
alter table sales_invoice_lines
  drop constraint if exists sales_invoice_lines_quantity_milli_check;
alter table sales_invoice_lines
  drop constraint if exists sales_invoice_lines_unit_net_minor_check;
alter table sales_invoice_lines
  add constraint sales_invoice_lines_quantity_milli_check
    check (quantity_milli >= 0),
  add constraint sales_invoice_lines_unit_net_minor_check
    check (unit_net_minor >= 0);

-- Purchase corrections: recognized from FA(3) XML (KSeF sync or
-- upload). Amounts are signed differences. A correction waits in the
-- confirmation queue (review_status = 'pending') and only confirmed
-- corrections affect input VAT / accounting. vat_settlement_date is
-- the art. 86 ust. 19a / general-rules settlement date (receipt of
-- the correction for in minus; never before receipt for in plus).
alter table purchase_invoice_data
  add column document_type text not null default 'invoice'
    check (document_type in ('invoice', 'correction')),
  add column correction_reason text,
  add column correction_type int
    check (correction_type is null or correction_type in (1, 2, 3)),
  add column corrected_invoice_number text,
  add column corrected_issue_date date,
  add column corrected_ksef_number text,
  add column original_document_id uuid references documents(id),
  add column review_status text not null default 'confirmed'
    check (review_status in ('pending', 'confirmed', 'rejected')),
  add column received_date date,
  add column vat_settlement_date date,
  add column reviewed_by uuid references users(id),
  add column reviewed_at timestamptz;
create index purchase_invoice_data_review_idx
  on purchase_invoice_data (organization_id, review_status, document_type);
create index purchase_invoice_data_corrected_idx
  on purchase_invoice_data (organization_id, seller_nip, corrected_invoice_number);

-- Posting proposals for corrections (signed/reversed lines). Also adds
-- 'fx-difference', which the domain already emitted (Stage V) but the
-- baseline check constraint never allowed.
alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals add constraint posting_proposals_source_type_check
  check (source_type in ('sales-invoice', 'purchase-invoice', 'bank-match',
                         'public-law', 'bank-fee', 'fx-difference',
                         'sales-correction', 'purchase-correction'));

-- PCAFE mandate action: sending a corrective invoice to KSeF, with the
-- same limit machinery as sending an invoice (absolute difference).
alter table mandates drop constraint if exists mandates_actions_check;
alter table mandates add constraint mandates_actions_check
  check (actions <@ array['post-proposal', 'send-invoice-ksef',
                           'send-correction-ksef',
                           'send-receivable-reminder',
                           'prepare-payment-package']::text[]
         and cardinality(actions) >= 1);
alter table pcafe_operations drop constraint if exists pcafe_operations_action_check;
alter table pcafe_operations add constraint pcafe_operations_action_check
  check (action in ('post-proposal', 'send-invoice-ksef',
                    'send-correction-ksef',
                    'send-receivable-reminder',
                    'prepare-payment-package'));

-- (migration 0012 snapshot above)

-- Fixed assets (migration 0013 snapshot; source of truth: db/migrations/0013_fixed_assets.sql)
-- Fixed assets and depreciation (środki trwałe i amortyzacja).
--
-- Tax depreciation (art. 22a–22o PIT / 16a–16o CIT, Wykaz stawek) and
-- book depreciation (ustawa o rachunkowości art. 32) are separate tracks
-- on one register row; monthly write-offs are materialised in
-- depreciation_entries per track so Tax Engine, KPiR, reports and the
-- twin read booked facts, not recomputed guesses. See
-- docs/FIXED_ASSETS.md for official sources.

create table fixed_assets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  inventory_number text not null,
  name text not null,
  asset_kind text not null default 'fixed-asset'
    check (asset_kind in ('fixed-asset', 'intangible')),
  kst_symbol text not null default '',
  commissioned_date date not null,
  acquisition_date date,
  initial_value_minor bigint not null check (initial_value_minor > 0),
  source_document_id uuid references documents(id),
  source_evidence_id text,
  ot_document_id uuid references documents(id),
  location text,
  responsible_person text,
  factory_new boolean not null default false,
  passenger_car boolean not null default false,
  -- Tax track.
  tax_method text not null default 'linear'
    check (tax_method in ('linear', 'degressive', 'individual', 'one-off', 'none')),
  tax_rate_bps int not null default 0 check (tax_rate_bps >= 0),
  tax_coefficient_x100 int not null default 200
    check (tax_coefficient_x100 between 100 and 200),
  tax_period_months int check (tax_period_months is null or tax_period_months >= 1),
  one_off_route text
    check (one_off_route is null or one_off_route in
           ('low-value', 'factory-new', 'de-minimis')),
  rate_justification text,
  -- Book track (ustawa o rachunkowości): own period/rate and residual.
  book_method text not null default 'linear'
    check (book_method in ('linear', 'degressive', 'individual', 'one-off', 'none')),
  book_rate_bps int not null default 0 check (book_rate_bps >= 0),
  book_period_months int check (book_period_months is null or book_period_months >= 1),
  book_residual_minor bigint not null default 0 check (book_residual_minor >= 0),
  status text not null default 'active'
    check (status in ('active', 'disposed', 'liquidated')),
  disposed_date date,
  disposal_proceeds_minor bigint check (disposal_proceeds_minor is null or disposal_proceeds_minor >= 0),
  disposal_document_id uuid references documents(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, inventory_number)
);
create index fixed_assets_organization_status_idx
  on fixed_assets (organization_id, status, commissioned_date);
create index fixed_assets_source_document_idx
  on fixed_assets (organization_id, source_document_id)
  where source_document_id is not null;

create table fixed_asset_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  asset_id uuid not null references fixed_assets(id),
  kind text not null
    check (kind in ('improvement', 'suspension', 'disposal', 'liquidation')),
  event_date date not null,
  amount_minor bigint check (amount_minor is null or amount_minor >= 0),
  until_period char(7),
  description text,
  document_id uuid references documents(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index fixed_asset_events_asset_idx
  on fixed_asset_events (organization_id, asset_id, event_date);

-- Materialised monthly write-offs. One row per asset/track/period;
-- re-running a month is idempotent and never duplicates a write-off.
create table depreciation_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  asset_id uuid not null references fixed_assets(id),
  track text not null check (track in ('tax', 'book')),
  period char(7) not null,
  amount_minor bigint not null check (amount_minor > 0),
  accumulated_minor bigint not null,
  net_book_value_minor bigint not null,
  proposal_id uuid references posting_proposals(id),
  created_at timestamptz not null default now(),
  unique (organization_id, asset_id, track, period)
);
create index depreciation_entries_organization_period_idx
  on depreciation_entries (organization_id, period, track);

create table fixed_asset_inventories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  inventory_date date not null,
  status text not null default 'open'
    check (status in ('open', 'completed')),
  protocol_document_id uuid references documents(id),
  created_by uuid references users(id),
  completed_by uuid references users(id),
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create table fixed_asset_inventory_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  inventory_id uuid not null references fixed_asset_inventories(id),
  asset_id uuid not null references fixed_assets(id),
  state text not null default 'unchecked'
    check (state in ('unchecked', 'present', 'missing', 'damaged', 'surplus')),
  note text,
  unique (inventory_id, asset_id)
);
create index fixed_asset_inventory_items_inventory_idx
  on fixed_asset_inventory_items (organization_id, inventory_id);

-- Posting proposals: acquisition (Wn 010 / Ma 201), monthly book
-- depreciation (Wn 400 / Ma 070), disposal/liquidation result.
alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals add constraint posting_proposals_source_type_check
  check (source_type in ('sales-invoice', 'purchase-invoice', 'bank-match',
                         'public-law', 'bank-fee', 'fx-difference',
                         'sales-correction', 'purchase-correction',
                         'fixed-asset-acquisition',
                         'fixed-asset-depreciation',
                         'fixed-asset-disposal'));

-- OPERATOR monthly depreciation run: materialises write-offs and book
-- posting PROPOSALS only; booking stays human/mandate (post-proposal).
alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly'));
alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly'));

-- (migration 0013 snapshot above)

-- HR/payroll (migration 0014 snapshot; source of truth: db/migrations/0014_payroll.sql)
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

-- (migration 0014 snapshot above)
-- SALDO public API: API keys with scopes, outgoing webhooks with signed
-- deliveries, and idempotency records for v1 writes. Key secrets and
-- webhook signing secrets are never stored in plain text (SHA-256 hash /
-- AES-256-GCM ciphertext). Sensitive scopes (payroll/billing/autonomy)
-- are rejected in the domain layer and by the check below.

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  prefix text not null unique,
  secret_hash char(64) not null,
  scopes text[] not null,
  ip_allowlist text[] not null default '{}',
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (cardinality(scopes) > 0),
  check (not (scopes && array[
    'payroll:read','payroll:run','hr:read','hr:manage',
    'billing:read','billing:manage','autonomy:read','autonomy:manage',
    'privacy:read','privacy:manage','members:manage','organization:manage'
  ]::text[]))
);
create index api_keys_org_idx on api_keys (organization_id, created_at desc);

create table webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  url text not null,
  secret_encrypted text not null,
  events text[] not null,
  enabled boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (cardinality(events) > 0)
);
create index webhook_endpoints_org_idx
  on webhook_endpoints (organization_id, enabled);

create table webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  endpoint_id uuid not null references webhook_endpoints(id) on delete cascade,
  event_id uuid not null,
  event_type text not null,
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'delivered', 'failed', 'dead')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_status_code integer,
  last_error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  unique (endpoint_id, event_id)
);
create index webhook_deliveries_due_idx
  on webhook_deliveries (status, next_attempt_at);
create index webhook_deliveries_org_idx
  on webhook_deliveries (organization_id, created_at desc);

create table api_idempotency (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  api_key_id uuid not null references api_keys(id) on delete cascade,
  idempotency_key text not null,
  method text not null,
  path text not null,
  request_hash char(64) not null,
  response_status integer not null,
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  unique (organization_id, api_key_id, idempotency_key, method, path)
);
create index api_idempotency_created_idx on api_idempotency (created_at);

-- Inventory and advance invoices (migration 0018 snapshot; source of
-- truth: db/migrations/0018_inventory_advances.sql)
-- Inventory (magazyn) and advance invoices (faktury zaliczkowe ZAL/ROZ).
-- See docs/INVENTORY_ADVANCES.md for official MF FA(3) sources.
--
-- Canonical advance semantics: sales_invoices net/vat/gross (and base_*)
-- always store the INCREMENTAL taxable amount of the document itself —
-- ZAL = the advance portion, ROZ = full sale minus prior advances — so
-- VAT registers, JPK and the Tax Engine sum documents exactly once.
-- Full order totals, prior advances and the amount still due live in
-- dedicated columns; the order lines needed for FA(3) Zamowienie /
-- FaWiersz are snapshotted in advance_snapshot jsonb. Revenue (PIT/CIT)
-- is NOT the ZAL net: it is recognised in full on the ROZ sale date.

/* ------------------------- inventory settings ------------------------ */

create table inventory_settings (
  organization_id uuid primary key references organizations(id),
  valuation_method text not null default 'fifo'
    check (valuation_method in ('fifo', 'average')),
  allow_negative_stock boolean not null default false,
  auto_issue_on_invoice boolean not null default false,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  sku text not null,
  name text not null,
  unit text not null default 'szt.',
  vat_rate text not null default '23'
    check (vat_rate in ('23', '8', '5', '0', 'zw')),
  sale_price_net_minor bigint not null default 0 check (sale_price_net_minor >= 0),
  gtu_code text check (gtu_code is null or gtu_code ~ '^GTU_(0[1-9]|1[0-3])$'),
  reorder_level_milli bigint not null default 0 check (reorder_level_milli >= 0),
  active boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, sku)
);
create index products_org_idx on products (organization_id, active, name);

create table warehouses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  code text not null,
  name text not null,
  is_default boolean not null default false,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, code)
);
create index warehouses_org_idx on warehouses (organization_id, is_default desc, code);

/* --------------------------- stock movements -------------------------- */
/* quantity_milli is signed (receipts +, issues -); value_minor is the
   signed stock value change in grosze at the valuation cost. */

create table stock_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  warehouse_id uuid not null references warehouses(id),
  product_id uuid not null references products(id),
  movement_type text not null
    check (movement_type in ('PZ', 'WZ', 'RW', 'PW', 'MM', 'COUNT')),
  document_number text not null,
  occurred_on date not null,
  quantity_milli bigint not null check (quantity_milli <> 0),
  unit_cost_minor bigint not null default 0 check (unit_cost_minor >= 0),
  value_minor bigint not null,
  source_type text check (source_type is null or source_type in
    ('purchase-document', 'sales-invoice', 'manual', 'transfer', 'count')),
  source_id text,
  source_document_id uuid references documents(id),
  transfer_group_id uuid,
  note text,
  proposal_id uuid references posting_proposals(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index stock_movements_org_idx
  on stock_movements (organization_id, occurred_on desc, created_at desc);
create index stock_movements_product_idx
  on stock_movements (organization_id, warehouse_id, product_id, occurred_on);
create index stock_movements_source_idx
  on stock_movements (organization_id, source_type, source_id);

/* FIFO cost layers: one row per receipt, consumed oldest first. */
create table stock_layers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  warehouse_id uuid not null references warehouses(id),
  product_id uuid not null references products(id),
  movement_id uuid not null references stock_movements(id),
  received_on date not null,
  quantity_remaining_milli bigint not null check (quantity_remaining_milli >= 0),
  unit_cost_minor bigint not null check (unit_cost_minor >= 0),
  created_at timestamptz not null default now()
);
create index stock_layers_fifo_idx
  on stock_layers (organization_id, warehouse_id, product_id, received_on, created_at)
  where quantity_remaining_milli > 0;

/* Running balance per warehouse+product (quantity and value), updated
   transactionally with every movement; the register value source. */
create table stock_balances (
  organization_id uuid not null references organizations(id),
  warehouse_id uuid not null references warehouses(id),
  product_id uuid not null references products(id),
  quantity_milli bigint not null default 0,
  value_minor bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (organization_id, warehouse_id, product_id)
);

/* ------------------------------ sales orders -------------------------- */

create table sales_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  number text not null,
  buyer_name text not null,
  buyer_nip text,
  buyer_address_line1 text,
  buyer_address_line2 text,
  currency char(3) not null default 'PLN',
  status text not null default 'confirmed'
    check (status in ('draft', 'confirmed', 'partially_delivered',
                      'completed', 'cancelled')),
  net_minor bigint not null check (net_minor > 0),
  vat_minor bigint not null check (vat_minor >= 0),
  gross_minor bigint not null check (gross_minor > 0),
  exemption_basis text,
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, number)
);
create index sales_orders_org_idx
  on sales_orders (organization_id, status, created_at desc);

create table sales_order_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  order_id uuid not null references sales_orders(id) on delete cascade,
  ordinal int not null,
  product_id uuid references products(id),
  name text not null,
  unit text,
  quantity_milli bigint not null check (quantity_milli > 0),
  unit_net_minor bigint not null check (unit_net_minor > 0),
  vat_rate text not null check (vat_rate in ('23', '8', '5', '0', 'zw')),
  net_minor bigint not null,
  vat_minor bigint not null,
  gross_minor bigint not null,
  unique (order_id, ordinal)
);
create index sales_order_lines_order_idx
  on sales_order_lines (organization_id, order_id, ordinal);

/* --------------------- advance / settlement invoices ------------------ */

alter table sales_invoices
  drop constraint if exists sales_invoices_document_type_check;
alter table sales_invoices
  add constraint sales_invoices_document_type_check
  check (document_type in ('invoice', 'correction', 'advance', 'settlement'));

alter table sales_invoices
  add column order_id uuid references sales_orders(id),
  add column advance_received_date date,
  add column order_total_net_minor bigint,
  add column order_total_vat_minor bigint,
  add column order_total_gross_minor bigint,
  add column prior_advance_net_minor bigint not null default 0,
  add column prior_advance_vat_minor bigint not null default 0,
  add column prior_advance_gross_minor bigint not null default 0,
  add column amount_due_minor bigint,
  add column advance_snapshot jsonb,
  add column correction_target_kind text
    check (correction_target_kind is null or correction_target_kind in
           ('invoice', 'advance', 'settlement'));

alter table sales_invoices
  drop constraint if exists sales_invoices_amounts_check;
alter table sales_invoices add constraint sales_invoices_amounts_check
  check (
    (document_type = 'invoice' and net_minor > 0 and vat_minor >= 0
       and gross_minor > 0)
    or (document_type = 'advance' and net_minor >= 0 and vat_minor >= 0
       and gross_minor > 0)
    -- ROZ increment may be zero (100% advance, voluntary final invoice)
    -- or negative (advances exceeded the final value: refund due).
    or document_type in ('correction', 'settlement')
  );

alter table sales_invoices
  drop constraint if exists sales_invoices_correction_link_check;
alter table sales_invoices add constraint sales_invoices_correction_link_check
  check (
    (document_type in ('invoice', 'advance', 'settlement')
       and correction_of_invoice_id is null)
    or (document_type = 'correction'
        and correction_of_invoice_id is not null
        and correction_root_invoice_id is not null
        and correction_path is not null)
  );

create index sales_invoices_order_idx
  on sales_invoices (organization_id, order_id, created_at);

/* Which advance invoices a settlement invoice settles, with the
   allocated incremental amounts (several ZAL -> one ROZ). */
create table sales_invoice_advances (
  organization_id uuid not null references organizations(id),
  settlement_invoice_id uuid not null references sales_invoices(id),
  advance_invoice_id uuid not null references sales_invoices(id),
  allocated_net_minor bigint not null,
  allocated_vat_minor bigint not null,
  allocated_gross_minor bigint not null,
  created_at timestamptz not null default now(),
  primary key (settlement_invoice_id, advance_invoice_id)
);
create index sales_invoice_advances_advance_idx
  on sales_invoice_advances (organization_id, advance_invoice_id);

/* Invoice lines may reference a stocked product (WZ automation). */
alter table sales_invoice_lines
  add column product_id uuid references products(id);

/* ------------------------- purchase advances -------------------------- */
/* Purchase ZAL/ROZ recognised from FA(3) XML: amounts are already the
   incremental P_13/P_14 of the document, so input VAT sums once.
   full_* carries the whole transaction value of a ROZ (FaWiersz sum)
   for cost recognition at delivery. */

alter table purchase_invoice_data
  drop constraint if exists purchase_invoice_data_document_type_check;
alter table purchase_invoice_data
  add constraint purchase_invoice_data_document_type_check
  check (document_type in ('invoice', 'correction', 'advance', 'settlement'));
alter table purchase_invoice_data
  add column full_net_minor bigint,
  add column full_vat_minor bigint,
  add column full_gross_minor bigint;

/* ------------------------- posting proposals -------------------------- */

alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals
  add constraint posting_proposals_source_type_check check (source_type in (
    'sales-invoice', 'purchase-invoice', 'bank-match', 'public-law',
    'bank-fee', 'fx-difference', 'sales-correction', 'purchase-correction',
    'fixed-asset-acquisition', 'fixed-asset-depreciation',
    'fixed-asset-disposal', 'payroll-run',
    'sales-advance', 'sales-settlement',
    'purchase-advance', 'purchase-settlement',
    'stock-receipt', 'stock-issue', 'stock-adjustment'
  ));

-- E-commerce integration and OSS/WSTO (migration 0019 snapshot; source of
-- truth: db/migrations/0019_ecommerce.sql)
-- E-commerce integrations: Allegro / Shopify / WooCommerce shop orders,
-- automation (invoice, WZ/COGS, commission, payout matching), stock sync
-- queue and OSS/WSTO records. See docs/ECOMMERCE.md for official sources.
--
-- Credentials are stored only AES-256-GCM encrypted (ECOMMERCE_SECRET_KEY
-- or AUTH_SECRET_KEY). Without credentials a connection stays explicitly
-- 'not_configured' — SALDO never fakes a shop connection or a sync.
--
-- OSS semantics: a B2C distance sale to another EU country is taxed in
-- Poland (JPK procedure WSTO_EE) only while the EU-wide threshold
-- (10 000 EUR = 42 000 zł, art. 22a VAT Act) is not exceeded in the
-- current and previous year and the seller has not opted into OSS.
-- Above the threshold / after opting in, destination-country VAT is
-- recorded in oss_records for the quarterly VIU-DO declaration and the
-- invoice is excluded from JPK_V7 and Polish output VAT.

create table ecommerce_settings (
  organization_id uuid primary key references organizations(id),
  -- b2c_invoice: invoice every B2C order; b2c_receipt: no invoice for
  -- B2C unless the buyer asks (order keeps a receipt note instead).
  b2c_document_mode text not null default 'b2c_invoice'
    check (b2c_document_mode in ('b2c_invoice', 'b2c_receipt')),
  auto_invoice boolean not null default false,
  auto_wz boolean not null default false,
  -- Sending the generated invoice to KSeF is a mandate (PCAFE) action;
  -- this flag only records the owner's intent, never bypasses PCAFE.
  ksef_via_mandate boolean not null default false,
  oss_registered boolean not null default false,
  oss_threshold_pln_minor bigint not null default 4200000
    check (oss_threshold_pln_minor > 0),
  prior_year_wsto_net_pln_minor bigint not null default 0
    check (prior_year_wsto_net_pln_minor >= 0),
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table shop_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  platform text not null
    check (platform in ('allegro', 'shopify', 'woocommerce')),
  name text not null,
  shop_url text,
  external_shop_id text,
  status text not null default 'not_configured'
    check (status in ('not_configured', 'configured', 'connected',
                      'error', 'disabled')),
  -- AES-256-GCM ciphertext of the JSON credential object; never plaintext.
  encrypted_credentials text,
  credential_hint text,
  settings jsonb not null default '{}'::jsonb,
  last_sync_at timestamptz,
  last_error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, platform, name)
);
create index shop_connections_org_idx
  on shop_connections (organization_id, platform, status);

create table shop_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  connection_id uuid not null references shop_connections(id),
  platform text not null
    check (platform in ('allegro', 'shopify', 'woocommerce')),
  external_id text not null,
  external_number text,
  status text not null default 'new'
    check (status in ('new', 'paid', 'fulfilled', 'cancelled',
                      'refunded', 'partially_refunded')),
  payment_status text,
  fulfillment_status text,
  buyer_name text,
  buyer_email text,
  buyer_tax_id text,
  buyer_country char(2),
  shipping_country char(2),
  shipping_address text,
  currency char(3) not null default 'PLN',
  ordered_at timestamptz,
  paid_at timestamptz,
  items_gross_minor bigint not null default 0,
  shipping_gross_minor bigint not null default 0,
  discount_gross_minor bigint not null default 0,
  total_gross_minor bigint not null default 0,
  commission_minor bigint not null default 0 check (commission_minor >= 0),
  payout_minor bigint,
  refunded_minor bigint not null default 0 check (refunded_minor >= 0),
  invoice_id uuid references sales_invoices(id),
  automation_status text not null default 'pending'
    check (automation_status in ('pending', 'done', 'blocked', 'skipped')),
  automation_error text,
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, external_id)
);
create index shop_orders_org_idx
  on shop_orders (organization_id, ordered_at desc, created_at desc);
create index shop_orders_status_idx
  on shop_orders (organization_id, status, automation_status);

create table shop_order_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  order_id uuid not null references shop_orders(id) on delete cascade,
  ordinal int not null,
  external_id text,
  sku text,
  product_id uuid references products(id),
  name text not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  unit_gross_minor bigint not null default 0,
  gross_minor bigint not null default 0,
  -- Polish VAT rate of the matched product, when known.
  vat_rate text check (vat_rate is null or vat_rate in ('23', '8', '5', '0', 'zw')),
  -- Tax rate reported by the platform, basis points (1900 = 19%).
  tax_rate_bps int check (tax_rate_bps is null or tax_rate_bps between 0 and 10000),
  unique (order_id, ordinal)
);
create index shop_order_lines_order_idx
  on shop_order_lines (organization_id, order_id, ordinal);

create table shop_order_refunds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  order_id uuid not null references shop_orders(id) on delete cascade,
  external_id text not null,
  amount_minor bigint not null check (amount_minor > 0),
  reason text,
  occurred_at timestamptz,
  created_at timestamptz not null default now(),
  unique (order_id, external_id)
);

create table shop_product_mappings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  connection_id uuid not null references shop_connections(id),
  product_id uuid not null references products(id),
  external_product_id text not null,
  external_variant_id text,
  sku text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, external_product_id, external_variant_id)
);
create index shop_product_mappings_org_idx
  on shop_product_mappings (organization_id, connection_id, product_id);

/* --------------------------- OSS / WSTO --------------------------- */

/* Destination-country VAT rates with provenance. A missing rate blocks
   OSS invoicing explicitly — SALDO never guesses a foreign rate. */
create table oss_vat_rates (
  country char(2) not null,
  rate_kind text not null check (rate_kind in ('standard', 'reduced')),
  rate_bps int not null check (rate_bps between 0 and 10000),
  valid_from date not null,
  valid_to date,
  source_url text not null,
  source_checked_on date not null,
  primary key (country, rate_kind, valid_from)
);

/* Seed: standard rates of all EU member states and a reduced-rate subset,
   per European Commission Your Europe / Taxes in Europe Database (TEDB),
   checked 2026-12-13. See docs/ECOMMERCE.md. */
insert into oss_vat_rates (country, rate_kind, rate_bps, valid_from, source_url, source_checked_on) values
  ('AT','standard',2000,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('BE','standard',2100,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('BG','standard',2000,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('HR','standard',2500,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('CY','standard',1900,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('CZ','standard',2100,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('DK','standard',2500,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('EE','standard',2400,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('FI','standard',2550,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('FR','standard',2000,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('DE','standard',1900,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('EL','standard',2400,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('HU','standard',2700,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('IE','standard',2300,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('IT','standard',2200,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('LV','standard',2100,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('LT','standard',2100,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('LU','standard',1700,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('MT','standard',1800,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('NL','standard',2100,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('PL','standard',2300,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('PT','standard',2300,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('RO','standard',2100,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('SK','standard',2300,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('SI','standard',2200,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('ES','standard',2100,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('SE','standard',2500,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('DE','reduced',700,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('CZ','reduced',1200,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('FR','reduced',1000,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('AT','reduced',1000,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('NL','reduced',900,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('ES','reduced',1000,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13'),
  ('IT','reduced',1000,'2026-01-01','https://europa.eu/youreurope/business/taxation/vat/vat-rules-rates/index_en.htm','2026-12-13')
on conflict do nothing;

create table oss_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  shop_order_id uuid references shop_orders(id),
  invoice_id uuid references sales_invoices(id),
  country char(2) not null,
  treatment text not null check (treatment in ('wsto_pl', 'oss')),
  sale_date date not null,
  quarter char(7) not null, -- YYYY-Qn, VIU-DO period
  currency char(3) not null default 'PLN',
  net_minor bigint not null,
  vat_minor bigint not null,
  gross_minor bigint not null,
  net_pln_minor bigint not null,
  vat_pln_minor bigint not null,
  rate_bps int not null check (rate_bps between 0 and 10000),
  threshold_before_pln_minor bigint not null default 0,
  created_at timestamptz not null default now(),
  unique (organization_id, shop_order_id)
);
create index oss_records_org_idx
  on oss_records (organization_id, quarter, country, treatment);

/* ------------------------- stock sync queue ------------------------ */

create table stock_sync_queue (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  connection_id uuid not null references shop_connections(id),
  product_id uuid references products(id),
  sku text not null,
  external_product_id text,
  quantity_milli bigint not null check (quantity_milli >= 0),
  status text not null default 'queued'
    check (status in ('queued', 'sent', 'failed', 'conflict', 'blocked')),
  attempts int not null default 0,
  idempotency_key text not null,
  last_error text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, idempotency_key)
);
create index stock_sync_queue_org_idx
  on stock_sync_queue (organization_id, status, created_at);

create table shop_sync_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  connection_id uuid references shop_connections(id),
  direction text not null check (direction in ('inbound', 'outbound')),
  event_type text not null,
  external_id text,
  status text not null check (status in ('ok', 'error', 'duplicate', 'ignored')),
  error text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index shop_sync_events_org_idx
  on shop_sync_events (organization_id, created_at desc);

/* --------------------- invoice tax treatment ----------------------- */

alter table sales_invoices
  add column buyer_country char(2),
  add column vat_treatment text not null default 'domestic'
    check (vat_treatment in ('domestic', 'wsto_pl', 'oss', 'wdt', 'export')),
  add column oss_country char(2),
  add column oss_rate_bps int
    check (oss_rate_bps is null or oss_rate_bps between 0 and 10000);

/* Invoice lines may carry a destination-country OSS rate (e.g. DE 19,
   FI 25.5) in addition to the Polish rate set. */
alter table sales_invoice_lines
  drop constraint if exists sales_invoice_lines_vat_rate_check;
alter table sales_invoice_lines
  add constraint sales_invoice_lines_vat_rate_check
  check (vat_rate = 'zw' or vat_rate ~ '^[0-9]{1,2}([.][0-9])?$');

/* ------------------------- posting proposals ----------------------- */

alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals
  add constraint posting_proposals_source_type_check check (source_type in (
    'sales-invoice', 'purchase-invoice', 'bank-match', 'public-law',
    'bank-fee', 'fx-difference', 'sales-correction', 'purchase-correction',
    'fixed-asset-acquisition', 'fixed-asset-depreciation',
    'fixed-asset-disposal', 'payroll-run',
    'sales-advance', 'sales-settlement',
    'purchase-advance', 'purchase-settlement',
    'stock-receipt', 'stock-issue', 'stock-adjustment',
    'shop-commission', 'shop-payout'
  ));

/* ----------------------------- OPERATOR ---------------------------- */

alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync'));
alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync'));


-- CRM and counterparties (migration 0020 snapshot; source of truth:
-- db/migrations/0020_crm_counterparties.sql)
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

-- Panel administratora platformy (migration 0045 snapshot).
-- Tabele platformowe: swiadomie bez organization_id (nie sa danymi
-- najemcy); dostep wylacznie dla PLATFORM_ADMIN_EMAILS, kazdy podglad
-- i akcja trafiaja do platform_audit_log.
create table platform_settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table platform_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  level text not null default 'info'
    check (level in ('info', 'warning', 'critical')),
  active boolean not null default true,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index platform_announcements_active_idx
  on platform_announcements (active, starts_at desc)
  where active;

create table platform_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null references users(id),
  admin_email text not null,
  action text not null,
  target_type text,
  target_id text,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index platform_audit_log_created_idx
  on platform_audit_log (created_at desc);
create index platform_audit_log_target_idx
  on platform_audit_log (target_type, target_id, created_at desc);

-- Pobieranie po NIP z GUS REGON i weryfikacja łączona (migration 0046 snapshot).
alter table counterparties
  add column if not exists pkd_code text,
  add column if not exists pkd_name text,
  add column if not exists registration_date date,
  add column if not exists activity_status text
    check (activity_status is null or activity_status in
      ('active', 'suspended', 'ended', 'unknown')),
  add column if not exists activity_end_date date,
  add column if not exists registry_source text,
  add column if not exists registry_fetched_at timestamptz;

alter table organizations
  add column if not exists regon text;

create unique index if not exists counterparties_id_org_unique
  on counterparties (id, organization_id);

create table if not exists counterparty_registry_fetches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid,
  nip text not null check (nip ~ '^[0-9]{10}$'),
  environment text not null check (environment in ('production', 'test')),
  status text not null
    check (status in ('found', 'not_found', 'not_configured', 'error')),
  report_type text,
  profile jsonb,
  error text,
  fetched_by uuid references users(id),
  applied_at timestamptz,
  applied_counterparty_id uuid,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (counterparty_id, organization_id)
    references counterparties (id, organization_id),
  foreign key (applied_counterparty_id, organization_id)
    references counterparties (id, organization_id)
);
create index if not exists counterparty_registry_fetches_idx
  on counterparty_registry_fetches (organization_id, nip, created_at desc);
create index if not exists counterparty_registry_fetches_cp_idx
  on counterparty_registry_fetches (organization_id, counterparty_id, created_at desc)
  where counterparty_id is not null;

alter table counterparty_verifications
  drop constraint if exists counterparty_verifications_source_check;
alter table counterparty_verifications
  add constraint counterparty_verifications_source_check
  check (source in ('mf-white-list', 'vies', 'gus-bir', 'krs',
                    'nip-checksum', 'ceidg', 'combined'));
-- 0047: Uzupełnienie braków kodowych z audytu produkcyjnego
-- (docs/PRODUCTION_GAPS_AUDIT.md): rezerwacje budżetu AI (F-03),
-- status skanowania AV dokumentów (SEC-06), przebiegi retencji,
-- rejestr naruszeń RODO (72 h), raporty wartości tygodniowej.

-- F-03: rezerwacja kosztu AI PRZED wywołaniem dostawcy. Rezerwacja
-- zajmuje budżet na czas wywołania (TTL), potem jest rozliczana
-- faktycznym kosztem albo zwalniana; wygasłe rezerwacje nie blokują
-- budżetu. Dzięki temu równoległe wywołania nie przekroczą limitu.
create table ai_budget_reservations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  estimated_cost_micro_usd bigint not null check (estimated_cost_micro_usd >= 0),
  actual_cost_micro_usd bigint,
  status text not null default 'reserved'
    check (status in ('reserved', 'settled', 'released', 'expired')),
  expires_at timestamptz not null,
  settled_at timestamptz,
  created_at timestamptz not null default now()
);
create index ai_budget_reservations_active_idx
  on ai_budget_reservations (organization_id, status, expires_at);

-- SEC-06: wynik skanowania antywirusowego dokumentu. Brak
-- skonfigurowanego skanera = status 'not_configured' (jawny, nigdy
-- 'clean'); zainfekowany plik dostaje status dokumentu 'rejected'
-- (kwarantanna: bajty nie trafiają do dalszego przetwarzania).
alter table documents
  add column av_scan_status text not null default 'not_configured'
    check (av_scan_status in
      ('not_configured', 'pending', 'clean', 'infected', 'error', 'accepted_unscanned')),
  add column av_scanned_at timestamptz,
  add column av_engine text,
  add column av_detail text;

-- Retencja w praktyce: przebieg joba czyszczącego (dry-run albo
-- wykonanie) z podsumowaniem per kategoria. Kategorie objęte aktywnym
-- legal hold nigdy nie są czyszczone — hold wygrywa zawsze.
create table retention_runs (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('dry_run', 'execute')),
  initiated_by uuid references users(id) on delete set null,
  trigger text not null default 'manual'
    check (trigger in ('manual', 'scheduler')),
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Rejestr naruszeń ochrony danych (RODO art. 33): incydent ze statusem
-- oceny ryzyka i terminem 72 h od wykrycia. SALDO liczy termin
-- i oznacza przekroczenia; zgłoszenie do UODO pozostaje decyzją
-- i działaniem właściciela/administratora (brak wysyłki z systemu).
create table gdpr_breach_incidents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  title text not null,
  description text not null default '',
  detected_at timestamptz not null default now(),
  deadline_at timestamptz not null,
  status text not null default 'detected'
    check (status in ('detected', 'assessing', 'notified', 'no_notification_needed', 'closed')),
  risk_level text not null default 'unknown'
    check (risk_level in ('unknown', 'low', 'high')),
  data_categories text not null default '',
  subjects_count integer,
  reported_by uuid references users(id) on delete set null,
  resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index gdpr_breach_incidents_org_idx
  on gdpr_breach_incidents (organization_id, detected_at desc);

-- Tygodniowy raport wartości SALDO dla właściciela organizacji:
-- jeden raport na organizację i tydzień ISO, generowany z prawdziwych
-- danych (zadania, ustalenia, dokumenty, terminy), kanał: powiadomienie
-- + ten rekord jako dowód wygenerowania.
create table weekly_value_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  week_start date not null,
  summary jsonb not null,
  created_at timestamptz not null default now(),
  unique (organization_id, week_start)
);

-- Podtypy profilu FOUNDATION i fundacja rodzinna (migration 0048 snapshot).
create table ngo_profiles (
  organization_id uuid primary key references organizations(id),
  subtype text not null default 'foundation'
    check (subtype in ('foundation', 'family_foundation',
      'association_registered', 'association_ordinary')),
  registration_date date,
  statutory_audit_required boolean not null default false,
  last_audit_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table family_beneficiaries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  full_name text not null,
  tax_group text not null
    check (tax_group in ('founder', 'zero', 'one', 'two', 'other')),
  relationship text,
  proportion_bps integer not null default 0
    check (proportion_bps between 0 and 10000),
  share_bps integer check (share_bps is null or share_bps between 0 and 10000),
  status text not null default 'active'
    check (status in ('active', 'removed')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index family_beneficiaries_org_idx
  on family_beneficiaries (organization_id, status);
create unique index family_beneficiaries_id_org_unique
  on family_beneficiaries (id, organization_id);

create table family_assets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  kind text not null
    check (kind in ('cash', 'real_estate', 'shares', 'securities', 'other')),
  value_minor bigint not null check (value_minor > 0),
  contributed_by text not null,
  contribution_date date not null,
  covers_founding_fund boolean not null default false,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index family_assets_org_idx
  on family_assets (organization_id, contribution_date);

create table family_benefits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  beneficiary_id uuid not null,
  kind text not null default 'benefit'
    check (kind in ('benefit', 'dissolution', 'hidden_profit')),
  benefit_date date not null,
  amount_minor bigint not null check (amount_minor > 0),
  tax_group_snapshot text not null,
  proportion_bps_snapshot integer not null,
  cit_rate_bps integer not null,
  cit_minor bigint not null,
  pit_preferred_minor bigint not null,
  pit_preferred_rate_bps integer not null,
  pit_standard_minor bigint not null,
  pit_minor bigint not null,
  tax_due_date date not null,
  rules_version text not null,
  legal_basis text not null,
  status text not null default 'planned'
    check (status in ('planned', 'paid')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (beneficiary_id, organization_id)
    references family_beneficiaries (id, organization_id)
);
create index family_benefits_org_idx
  on family_benefits (organization_id, benefit_date desc);

create table ngo_dues (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  member_name text not null,
  period_year integer not null check (period_year between 1990 and 2100),
  amount_minor bigint not null check (amount_minor > 0),
  paid_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index ngo_dues_org_idx
  on ngo_dues (organization_id, period_year, member_name);
-- Migracja 0049: monitoring dotacji/grantów/konkursów (rozbudowa
-- agenta GRANT) oraz ślad oznaczeń AI. Nabory z prawdziwych źródeł:
-- ręcznie z regulaminem (jak dotąd), z feedów RSS/API skonfigurowanych
-- przez operatora albo jako kandydatury z feeda do uzupełnienia przez
-- człowieka. SALDO nie wymyśla naborów ani terminów.
-- Komplet wniosku: checklista z dowodami; brak wymaganej pozycji
-- blokuje status 'ready'. Wysyłka tylko autoryzowaną integracją z
-- akceptacją człowieka — brak takiego kanału = pakiet ZIP i status
-- złożenia ręcznego, nigdy udawana wysyłka.

alter table grant_calls
  add column if not exists source text not null default 'manual'
    check (source in ('manual', 'rss', 'api')),
  add column if not exists source_id text,
  add column if not exists external_ref text,
  add column if not exists fetched_at timestamptz,
  add column if not exists deadline_type text not null default 'official'
    check (deadline_type in ('official', 'statutory', 'contractual', 'internal')),
  add column if not exists target_groups jsonb not null default '[]'::jsonb,
  add column if not exists regions jsonb not null default '[]'::jsonb,
  add column if not exists industries jsonb not null default '[]'::jsonb,
  add column if not exists submission_url text;

create unique index if not exists grant_calls_org_external_unique
  on grant_calls (organization_id, source_id, external_ref)
  where external_ref is not null;

-- Kandydatury z feedów RSS: tytuł + link + data publikacji. Dopiero
-- człowiek — po lekturze regulaminu — zamienia kandydaturę w nabór
-- z terminem; SALDO nie zgaduje terminów z opisów feedów.
create table grant_feed_candidates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source_id text not null,
  title text not null,
  link text not null,
  published_at date,
  description text,
  status text not null default 'new'
    check (status in ('new', 'promoted', 'dismissed')),
  promoted_call_id uuid references grant_calls(id),
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index grant_feed_candidates_org_link_unique
  on grant_feed_candidates (organization_id, source_id, link);
create index grant_feed_candidates_org_idx
  on grant_feed_candidates (organization_id, status, fetched_at desc);

create table grant_feed_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source_id text not null,
  status text not null check (status in ('ok', 'error', 'not_configured')),
  items_new integer not null default 0,
  error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index grant_feed_runs_org_idx
  on grant_feed_runs (organization_id, created_at desc);

-- Preferencje grantowe organizacji: region i branże/tematy używane
-- przez deterministyczne dopasowanie. Brak preferencji = dopasowanie
-- częściowe z jawną przyczyną, nie zgadywanie.
create table grant_preferences (
  organization_id uuid primary key references organizations(id),
  region text,
  industries jsonb not null default '[]'::jsonb,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

-- Wynik dopasowania naboru do profilu organizacji (deterministyczny,
-- z uzasadnieniem punktowym; przeliczany na żądanie).
create table grant_matches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  call_id uuid not null references grant_calls(id),
  score integer not null check (score between 0 and 100),
  eligible boolean not null,
  reasons jsonb not null default '[]'::jsonb,
  days_to_deadline integer,
  computed_at timestamptz not null default now(),
  unique (organization_id, call_id)
);
create index grant_matches_org_score_idx
  on grant_matches (organization_id, score desc);

-- Komplet wniosku o dofinansowanie.
create table grant_applications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  call_id uuid not null references grant_calls(id),
  title text not null,
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'submitted_manual',
      'submitted_integration')),
  requested_minor bigint check (requested_minor is null or requested_minor >= 0),
  project_budget_minor bigint
    check (project_budget_minor is null or project_budget_minor >= 0),
  own_contribution_minor bigint
    check (own_contribution_minor is null or own_contribution_minor >= 0),
  ai_assisted boolean not null default false,
  package_generated_at timestamptz,
  submitted_at timestamptz,
  submission_note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index grant_applications_org_idx
  on grant_applications (organization_id, status, created_at desc);
create unique index grant_applications_id_org_unique
  on grant_applications (id, organization_id);

create table grant_application_items (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references grant_applications(id)
    on delete cascade,
  organization_id uuid not null references organizations(id),
  label text not null,
  kind text not null
    check (kind in ('form', 'budget', 'document', 'declaration', 'letter')),
  required boolean not null default true,
  status text not null default 'missing'
    check (status in ('missing', 'present')),
  document_id uuid references documents(id),
  note text,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (application_id, organization_id)
    references grant_applications (id, organization_id)
);
create index grant_application_items_app_idx
  on grant_application_items (application_id, sort);
-- Migracja 0050: PFRON / SODiR etap 1.
-- Rejestr orzeczeń o niepełnosprawności przy pracowniku (dane
-- zdrowotne = szczególna kategoria RODO, art. 9): symbol przyczyny
-- i numer orzeczenia wyłącznie jako szyfrogram AES-256-GCM (klucz HR,
-- jak PESEL/IBAN), odczyty audytowane, dostęp tylko hr:read/payroll:run.
-- Kalkulator dofinansowań Wn-D (art. 26a ustawy o rehabilitacji),
-- refundacja Wn-U-G (art. 25a) i pakiety Wn-D + INF-D-P jako DANE
-- PRZYGOTOWAWCZE: SALDO niczego nie wysyła do SODiR (brak
-- zweryfikowanego API) — złożenie rejestruje człowiek jako sprawę
-- z dowodem. Etap 2 (kalkulator wpłat DEK) poza zakresem.

create table employee_disability_certificates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  employee_id uuid not null references employees(id),
  degree text not null check (degree in ('significant', 'moderate', 'mild')),
  special_condition boolean not null default false,
  cause_symbol_encrypted text,
  certificate_number_encrypted text,
  valid_from date not null,
  valid_to date,
  issuing_authority text,
  status text not null default 'active'
    check (status in ('active', 'superseded', 'revoked')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from)
);
create index disability_certificates_org_idx
  on employee_disability_certificates (organization_id, status, valid_to);
create index disability_certificates_employee_idx
  on employee_disability_certificates (employee_id, status);
create unique index disability_certificates_id_org_unique
  on employee_disability_certificates (id, organization_id);

-- Wyliczenia dofinansowania per pracownik i miesiąc (snapshot wejść
-- i wyniku z wersją reguły — przeliczenie nigdy nie nadpisuje historii).
create table pfron_subsidy_calculations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  employee_id uuid not null references employees(id),
  certificate_id uuid references employee_disability_certificates(id),
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  payroll_item_id uuid references payroll_items(id),
  inputs jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  subsidy_minor bigint not null default 0 check (subsidy_minor >= 0),
  rule_version text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, employee_id, period)
);
create index pfron_subsidy_calc_org_idx
  on pfron_subsidy_calculations (organization_id, period);

-- Pakiet Wn-D + INF-D-P (dane przygotowawcze). Korekta = nowa wersja
-- pakietu dla tego samego okresu; poprzednie wersje zostają.
create table pfron_packages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  version integer not null default 1 check (version >= 1),
  status text not null default 'prepared'
    check (status in ('prepared', 'submitted_manually', 'paid_confirmed')),
  total_subsidy_minor bigint not null default 0 check (total_subsidy_minor >= 0),
  wn_d jsonb not null default '{}'::jsonb,
  inf_d_p jsonb not null default '{}'::jsonb,
  case_id uuid references cases(id),
  submitted_at timestamptz,
  submission_evidence text,
  confirmed_paid_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, period, version)
);
create index pfron_packages_org_idx
  on pfron_packages (organization_id, period, status);

-- Wn-U-G: refundacja składek osoby niepełnosprawnej prowadzącej
-- działalność (art. 25a) jako dane przygotowawcze per miesiąc.
create table pfron_wnug_calculations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  degree text not null check (degree in ('significant', 'moderate', 'mild')),
  pension_contributions_minor bigint not null default 0
    check (pension_contributions_minor >= 0),
  refund_minor bigint not null default 0 check (refund_minor >= 0),
  result jsonb not null default '{}'::jsonb,
  rule_version text not null,
  status text not null default 'prepared'
    check (status in ('prepared', 'submitted_manually', 'paid_confirmed')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, period)
);

-- Termin Wn-D w kalendarzu obowiązków podatkowych.
alter table tax_obligations drop constraint if exists tax_obligations_kind_check;
alter table tax_obligations add constraint tax_obligations_kind_check
  check (kind in ('vat-jpk', 'vat-jpk-evidence', 'pit-advance', 'cit-advance',
                  'zus', 'pit-annual', 'cit-annual', 'zus-health-annual',
                  'pit-payer-advance', 'pit-4r', 'pit-11', 'pfron-wn-d'));

-- F-11C: wyjątek jedynaka z niepełnosprawnością (art. 27f ust. 2e
-- ustawy o PIT) — flaga przy uldze na dzieci, zasilana z rejestru
-- orzeczeń albo oświadczenia podatnika.
alter table personal_reliefs
  add column if not exists only_child_disabled boolean not null default false;
-- Migracja 0051: integracja Base (BaseLinker) + import plików
-- magazynowych oraz kolory tożsamości per organizacja.
--
-- Base: token użytkownika wyłącznie jako szyfrogram (klucz magazynu,
-- jak poświadczenia sklepów); bez tokenu połączenie ma jawny status
-- 'not_configured' i synchronizacja odmawia. Dokumenty z Base są
-- deduplikowane po (organization_id, external_type, external_id) —
-- ponowna synchronizacja nigdy nie tworzy drugiego dokumentu.
-- Konflikty stanów magazynowych są jawne: wiersz w
-- base_stock_conflicts ze źródłem prawdy wybranym per połączenie.
--
-- Kolory per organizacja: organizations.color_variant wskazuje wariant
-- z palety rodziny profilu (src/domain/profileThemes.ts); NULL =
-- wariant domyślny profilu. Kolor nigdy nie jest jedyną informacją —
-- nazwa organizacji i etykieta profilu pozostają zawsze widoczne.

create table base_connections (
  organization_id uuid primary key references organizations(id),
  token_encrypted text,
  inventory_id bigint,
  stock_source text not null default 'manual'
    check (stock_source in ('saldo', 'base', 'manual')),
  status text not null default 'not_configured'
    check (status in ('not_configured', 'connected', 'error')),
  last_error text,
  last_sync_at timestamptz,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table base_sync_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('orders', 'invoices', 'stock', 'full')),
  status text not null check (status in ('ok', 'error', 'not_configured')),
  fetched integer not null default 0,
  created_count integer not null default 0,
  duplicates integer not null default 0,
  conflicts integer not null default 0,
  detail text,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index base_sync_runs_org_idx
  on base_sync_runs (organization_id, created_at desc);

create table base_external_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  external_type text not null check (external_type in ('order', 'invoice')),
  external_id text not null,
  saldo_invoice_id uuid references sales_invoices(id),
  payload_hash text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, external_type, external_id)
);

create table base_stock_conflicts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  sku text not null,
  saldo_quantity_milli bigint not null,
  base_quantity_milli bigint not null,
  resolution text check (resolution in ('saldo', 'base')),
  status text not null default 'open'
    check (status in ('open', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references users(id)
);
create index base_stock_conflicts_org_idx
  on base_stock_conflicts (organization_id, status, created_at desc);

create table warehouse_import_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  preset text not null check (preset in ('base', 'subiekt', 'optima', 'generic')),
  file_name text not null,
  file_format text not null check (file_format in ('csv', 'xlsx')),
  status text not null check (status in ('validated', 'applied', 'rejected')),
  total_rows integer not null default 0,
  valid_rows integer not null default 0,
  report jsonb not null default '[]'::jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index warehouse_import_batches_org_idx
  on warehouse_import_batches (organization_id, created_at desc);

alter table organizations add column if not exists color_variant text;
-- Migracja 0052: kalkulator finansowania (faktoring, pożyczka,
-- ubezpieczenia) z odesłaniem do dostawcy.
--
-- SALDO nie ma umowy partnerskiej ani API żadnego dostawcy
-- finansowania: kalkulator liczy deterministycznie z opublikowanych
-- taryf (rejestr w src/domain/financing.ts, każda taryfa ze źródłem
-- i datą weryfikacji), a kliknięcie „Przejdź do dostawcy” jest zwykłym
-- linkiem zewnętrznym. Tabela financing_redirect_clicks zapisuje
-- wyłącznie fakt kliknięcia (dostawca, rodzaj produktu, czas) —
-- bez kwot, bez danych faktur, bez danych wrażliwych.
--
-- Koszt faktycznie poniesionego finansowania użytkownik rejestruje
-- ręcznie; powstaje z niego wyłącznie PROPOZYCJA dekretacji
-- (source_type 'financing-cost', Wn 751 Koszty finansowe /
-- Ma 130 Rachunek bankowy), którą zatwierdza człowiek istniejącym
-- silnikiem dekretacji. SALDO nigdy nie księguje kosztu samo.

create table financing_redirect_clicks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid references users(id),
  provider_id text not null,
  product_kind text not null check (product_kind in ('factoring', 'loan', 'insurance')),
  created_at timestamptz not null default now()
);
create index financing_redirect_clicks_org_idx
  on financing_redirect_clicks (organization_id, created_at desc);

alter table posting_proposals
  drop constraint if exists posting_proposals_source_type_check;
alter table posting_proposals
  add constraint posting_proposals_source_type_check check (source_type in (
    'sales-invoice', 'purchase-invoice', 'bank-match', 'public-law',
    'bank-fee', 'fx-difference', 'sales-correction', 'purchase-correction',
    'fixed-asset-acquisition', 'fixed-asset-depreciation',
    'fixed-asset-disposal', 'payroll-run',
    'sales-advance', 'sales-settlement',
    'purchase-advance', 'purchase-settlement',
    'stock-receipt', 'stock-issue', 'stock-adjustment',
    'shop-commission', 'shop-payout', 'collection-charge',
    'financing-cost'
  ));
-- Migracja 0053: pakiet automatyzacji klasy mainstream
-- (docs/MAINSTREAM_AUTOMATION.md).
--
-- Zasada pakietu: automatyzacja PRZYGOTOWUJE i PROPONUJE, człowiek
-- akceptuje skutki prawne i finansowe (PCAFE). SALDO nie składa
-- wniosków do S24 ani urzędów (S24 nie ma API do składania wniosków),
-- nie tworzy organizacji z powietrza (propozycja przejęcia powstaje
-- wyłącznie z odpowiedzi prawdziwych rejestrów: otwarte API KRS MS,
-- GUS BIR, biała lista VAT MF, CEIDG za tokenem) i nie zgaduje zmian
-- u kontrahentów (alert tylko z diffu dwóch prawdziwych odpisów).

-- 1. Przejęcie firmy jednym numerem: propozycja PRZED powstaniem
-- organizacji (dlatego klucz to użytkownik, nie organizacja).
create table automation_takeovers (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references users(id),
  lookup_kind text not null check (lookup_kind in ('nip', 'krs')),
  lookup_value text not null,
  status text not null default 'draft'
    check (status in ('draft', 'accepted', 'rejected', 'failed')),
  error text,
  -- Proponowane dane organizacji zbudowane wyłącznie z rejestrów.
  proposed jsonb not null default '{}'::jsonb,
  -- Wynik każdego źródła: status, requestId/dowód, data pobrania.
  sources jsonb not null default '[]'::jsonb,
  accepted_organization_id uuid references organizations(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index automation_takeovers_user_idx
  on automation_takeovers (created_by, created_at desc);

-- 2. Salda otwarcia: zestaw linii Wn/Ma zapisywany jako bilans
-- otwarcia dopiero po walidacji sum (co do grosza) i akceptacji;
-- zaksięgowanie tworzy wpis dziennika z dowodem (Evidence ID).
create table opening_balance_sets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  as_of_date date not null,
  period char(7) not null,
  status text not null default 'draft'
    check (status in ('draft', 'posted')),
  evidence_document_id uuid references documents(id),
  journal_entry_id uuid references journal_entries(id),
  total_debit_minor bigint not null default 0,
  total_credit_minor bigint not null default 0,
  created_by uuid references users(id),
  posted_by uuid references users(id),
  posted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index opening_balance_sets_org_idx
  on opening_balance_sets (organization_id, created_at desc);

create table opening_balance_lines (
  id uuid primary key default gen_random_uuid(),
  set_id uuid not null references opening_balance_sets(id) on delete cascade,
  organization_id uuid not null,
  account_code text not null,
  side text not null check (side in ('debit', 'credit')),
  amount_minor bigint not null check (amount_minor > 0),
  label text,
  foreign key (organization_id, account_code)
    references accounts (organization_id, code)
);
create index opening_balance_lines_set_idx
  on opening_balance_lines (set_id);

-- 3. Kreator nowej spółki „S24-ready”: dane pod wzorzec, projekt umowy
-- jako dokument przygotowawczy i checklista złożenia. Status
-- 'filed_manually' ustawia wyłącznie człowiek po faktycznym złożeniu
-- w S24 — SALDO niczego nie składa.
create table company_formations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid references cases(id),
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'filed_manually', 'abandoned')),
  data jsonb not null default '{}'::jsonb,
  articles_draft text,
  checklist jsonb not null default '[]'::jsonb,
  filed_note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index company_formations_org_idx
  on company_formations (organization_id, created_at desc);

-- 4. Monitoring zmian KRS kontrahentów: snapshot z prawdziwego odpisu
-- i alert wyłącznie z diffu kolejnego odpisu.
create table counterparty_watches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid not null references counterparties(id),
  krs text not null,
  snapshot jsonb not null default '{}'::jsonb,
  last_checked_at timestamptz,
  last_error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, counterparty_id)
);
create index counterparty_watches_org_idx
  on counterparty_watches (organization_id);

create table counterparty_change_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  watch_id uuid not null references counterparty_watches(id),
  counterparty_id uuid not null references counterparties(id),
  changes jsonb not null default '[]'::jsonb,
  source text not null default 'krs',
  status text not null default 'open'
    check (status in ('open', 'acknowledged')),
  created_at timestamptz not null default now()
);
create index counterparty_change_alerts_org_idx
  on counterparty_change_alerts (organization_id, status, created_at desc);

-- 5. Cykliczna re-weryfikacja rejestrów (biała lista / CEIDG / VIES):
-- przebieg miesięczny z wynikami per kontrahent i liczbą alertów.
create table reverification_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period char(7) not null,
  trigger text not null default 'manual'
    check (trigger in ('manual', 'scheduler')),
  results jsonb not null default '[]'::jsonb,
  alerts_count int not null default 0,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index reverification_runs_org_idx
  on reverification_runs (organization_id, period desc);

-- 6. Ściganie dokumentów od klientów biura: wiersz per organizacja
-- klienta, okres i rodzaj brakującego dokumentu. Przypomnienie ma
-- jawny status kanału: 'sent' tylko po prawdziwej wysyłce, inaczej
-- 'draft' (szkic do ręcznej wysyłki) albo 'failed'.
create table office_document_requests (
  id uuid primary key default gen_random_uuid(),
  client_organization_id uuid not null references organizations(id),
  requested_by uuid not null references users(id),
  period char(7) not null,
  item_kind text not null
    check (item_kind in ('bank-statement', 'purchase-invoices',
                         'sales-invoices', 'documents')),
  status text not null default 'missing'
    check (status in ('missing', 'requested', 'received', 'waived')),
  reminder_count int not null default 0,
  last_reminder_at timestamptz,
  last_reminder_channel text,
  last_reminder_status text,
  escalation_level int not null default 0,
  draft_text text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_organization_id, period, item_kind)
);
create index office_document_requests_user_idx
  on office_document_requests (requested_by, status, period);

-- 7. Zamykanie miesiąca w tle: paczka przygotowana automatycznie,
-- miesiąc zamyka dopiero zatwierdzenie paczki przez człowieka
-- (istniejący silnik closePeriod). Bez zatwierdzenia miesiąc
-- pozostaje otwarty.
create table month_close_packages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period char(7) not null,
  status text not null default 'prepared'
    check (status in ('prepared', 'approved', 'rejected')),
  payload jsonb not null default '{}'::jsonb,
  prepared_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, period)
);
create index month_close_packages_org_idx
  on month_close_packages (organization_id, period desc);

-- 8. Onboarding/offboarding pracownika jednym obiegiem: sprawa
-- (cases) z szablonem kroków i terminami typowanymi + powiązanie
-- z pracownikiem. Zgłoszenia ZUS pozostają ręczne przez PUE.
create table hr_lifecycle_flows (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  employee_id uuid references employees(id),
  employee_name text not null,
  kind text not null check (kind in ('onboarding', 'offboarding')),
  start_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index hr_lifecycle_flows_org_idx
  on hr_lifecycle_flows (organization_id, created_at desc);

-- Migracja 0054: kolejka offline przyjmuje także zadania
-- (Premium Masterpiece, docs/PREMIUM_EXPERIENCE.md). Operacje
-- finansowe pozostają offline zabronione — patrz src/domain/pwa.ts.
alter table offline_queue_items
  drop constraint if exists offline_queue_items_kind_check;
alter table offline_queue_items
  add constraint offline_queue_items_kind_check
  check (kind in ('note', 'document-draft', 'task'));
-- Migracja 0060: PRZEGLĄD UPRASZCZAJĄCY UI (docs/SIMPLICITY_REVIEW.md).
--
-- Zasada właściciela: „mało na widoku, dużo w aplikacji; bez wpisywania
-- i zaznaczania; proste, łatwe i potężne”. Sekcje zaawansowane głównych
-- powierzchni roboczych chowają się pod „Pokaż więcej”, a preferencja
-- rozwinięcia jest zapamiętywana per użytkownik i organizacja — na
-- serwerze, nie tylko w przeglądarce, żeby podążała za użytkownikiem
-- między urządzeniami.
--
-- Zasady twarde:
--  - preferencja dotyczy WYŁĄCZNIE ekspozycji widoku (co widać od razu),
--    nigdy dostępności funkcji: ukryta sekcja jest zawsze jednym
--    kliknięciem od użytkownika i niczego nie wyłącza;
--  - view_key jest kluczem z zamkniętego katalogu w kodzie
--    (src/domain/simplicity.ts), walidowanym po stronie serwera;
--  - wiersz należy do pary (organizacja, użytkownik): cudza preferencja
--    jest niewidoczna (izolacja tenanta jak wszędzie).

create table user_view_preferences (
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  view_key text not null,
  expanded boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id, view_key)
);
-- Migracja 0061: UDOSKONALONY SAMOUK (docs/TUTORIAL.md).
--
-- Dyrektywa właściciela 2026-12-15: instrukcja w aplikacji ma prowadzić
-- użytkownika krok po kroku ludzkim językiem — od pierwszego logowania
-- do pierwszej wartości — a nie być dokumentacją funkcji.
--
-- Zasady twarde:
--  - POSTĘP samouka NIE jest tu przechowywany: każdy krok jest wykrywany
--    z prawdziwych danych organizacji (organizacja z NIP, konto bankowe
--    lub transakcje z wyciągu, faktura, decyzja człowieka w kolejce
--    PCAFE, terminy/alerty, eksport paczki miesiąca w dzienniku audytu).
--    Tabela trzyma wyłącznie to, czego z danych wywnioskować się nie da:
--    które kroki użytkownik świadomie POMINĄŁ i czy odłożył samouk
--    na później (dismissed_at);
--  - wiersz należy do pary (organizacja, użytkownik): cudzy stan jest
--    niewidoczny (izolacja tenanta jak wszędzie);
--  - krok pominięty można cofnąć; pominięcie niczego nie wyłącza ani
--    nie blokuje — samouk jest przewodnikiem, nie bramką.

create table tutorial_progress (
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  skipped_steps jsonb not null default '[]'::jsonb,
  dismissed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
