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
