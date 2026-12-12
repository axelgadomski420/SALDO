-- P0-13 onboarding klienta.
-- Wizard progress is navigation state only; the activation checklist is
-- always derived from real tables, never from these columns.
-- Historical CSV imports keep a persistent per-row report and cite the
-- import file document (Evidence ID). Imported sales invoices get their
-- own honest status 'imported' — they were issued outside SALDO and are
-- NOT claimed to be KSeF-accepted.

alter table organizations
  add column if not exists address_line1 text,
  add column if not exists address_line2 text;

create table onboarding_state (
  organization_id uuid primary key references organizations(id),
  current_step text not null default 'profile'
    check (current_step in ('profile', 'security', 'integrations', 'data', 'activation')),
  -- Wizard steps / checklist items the user explicitly skipped. Skipping
  -- never marks anything done; it only stops recommending it first.
  skipped jsonb not null default '[]'::jsonb,
  checklist_hidden_at timestamptz,
  checklist_hidden_by uuid references users(id),
  welcome_email_status text
    check (welcome_email_status is null or welcome_email_status in
      ('sent', 'captured-test', 'not_configured', 'failed')),
  welcome_email_at timestamptz,
  -- Declared opening balance: a user declaration, labelled as such
  -- everywhere (bank account nature 'declared-opening-balance').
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

-- Imported historical sales invoices: issued outside SALDO, original
-- number kept, no KSeF claim. Sequence is SALDO numbering only, so it
-- becomes nullable (unique index tolerates multiple NULLs).
alter table sales_invoices
  add column if not exists source text not null default 'saldo'
    check (source in ('saldo', 'csv-import')),
  add column if not exists import_document_id uuid references documents(id);
alter table sales_invoices alter column sequence drop not null;
alter table sales_invoices alter column seller_nip drop not null;
alter table sales_invoices alter column seller_address_line1 drop not null;
alter table sales_invoices drop constraint if exists sales_invoices_status_check;
alter table sales_invoices add constraint sales_invoices_status_check
  check (status in ('draft', 'sending', 'sent', 'accepted', 'rejected',
                    'error', 'needs_reconciliation', 'imported'));
