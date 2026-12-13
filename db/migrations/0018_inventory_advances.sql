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
