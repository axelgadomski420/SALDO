-- Etap V: i18n (PL/EN) and multi-currency (PLN/EUR/USD).
--
-- Money stays integer minor units in its own currency. PLN equivalents
-- for VAT/accounting are stored beside the original amounts together
-- with the exact NBP table-A rate (integer micro-PLN per major unit),
-- its effective date and table number, so every conversion is auditable
-- and reproducible. A foreign-currency row without a rate keeps NULL
-- PLN equivalents: explicitly unvalued, never converted at a guessed
-- rate.

alter table users
  add column preferred_locale text
    check (preferred_locale is null or preferred_locale in ('pl-PL', 'en-GB'));

alter table organizations
  add column language text not null default 'pl'
    check (language in ('pl', 'en'));

-- Existing rows may carry legacy free-form values; normalize before
-- constraining. Base currency defaults to PLN and can only change
-- before the organization's first transaction (enforced in the API).
update organizations
   set base_currency = 'PLN'
 where base_currency not in ('PLN', 'EUR', 'USD');
update organizations
   set locale = case when locale like 'en%' then 'en-GB' else 'pl-PL' end,
       language = case when locale like 'en%' then 'en' else 'pl' end;

alter table organizations
  add constraint organizations_base_currency_supported
    check (base_currency in ('PLN', 'EUR', 'USD')),
  add constraint organizations_locale_supported
    check (locale in ('pl-PL', 'en-GB'));

-- Sales invoices may now be issued in EUR/USD. net/vat/gross stay in
-- the invoice currency; base_* are the PLN equivalents at the art. 31a
-- VAT rate. KSeF FA(3) carries KodWaluty + KursWaluty for these.
alter table sales_invoices
  drop constraint if exists sales_invoices_currency_check;
alter table sales_invoices
  add constraint sales_invoices_currency_supported
    check (currency in ('PLN', 'EUR', 'USD')),
  add column fx_rate_micro bigint check (fx_rate_micro is null or fx_rate_micro > 0),
  add column fx_rate_date date,
  add column fx_table_no text,
  add column base_net_minor bigint,
  add column base_vat_minor bigint,
  add column base_gross_minor bigint;

update sales_invoices
   set fx_rate_micro = 1000000,
       fx_rate_date = coalesce(sale_date, issue_date),
       base_net_minor = net_minor,
       base_vat_minor = vat_minor,
       base_gross_minor = gross_minor
 where currency = 'PLN';

-- Purchase invoices: same treatment. Foreign rows extracted before
-- this migration keep NULL base amounts until a rate is applied by
-- re-confirmation/backfill; tax and accounting skip them explicitly
-- instead of treating foreign minor units as grosze.
alter table purchase_invoice_data
  add column fx_rate_micro bigint check (fx_rate_micro is null or fx_rate_micro > 0),
  add column fx_rate_date date,
  add column fx_table_no text,
  add column base_net_minor bigint,
  add column base_vat_minor bigint,
  add column base_gross_minor bigint;

update purchase_invoice_data
   set fx_rate_micro = 1000000,
       fx_rate_date = coalesce(sale_date, issue_date),
       base_net_minor = net_minor,
       base_vat_minor = vat_minor,
       base_gross_minor = gross_minor
 where currency is null or currency = 'PLN';

-- Realized FX differences on settlement, with the posting proposal
-- (Wn/Ma accounts) awaiting human approval or a mandate. One row per
-- settled invoice/transaction match; idempotent by source key.
create table fx_differences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source_kind text not null
    check (source_kind in ('sales-invoice', 'purchase-invoice')),
  source_id text not null,
  transaction_id uuid references bank_transactions(id),
  currency char(3) not null check (currency in ('EUR', 'USD')),
  amount_minor bigint not null,
  booked_rate_micro bigint not null check (booked_rate_micro > 0),
  settlement_rate_micro bigint not null check (settlement_rate_micro > 0),
  booked_pln_minor bigint not null,
  settled_pln_minor bigint not null,
  difference_pln_minor bigint not null,
  direction text not null check (direction in ('gain', 'loss', 'none')),
  debit_account text,
  credit_account text,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, source_kind, source_id, transaction_id)
);
create index fx_differences_organization_idx
  on fx_differences (organization_id, created_at desc);
