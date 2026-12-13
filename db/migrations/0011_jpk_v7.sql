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
