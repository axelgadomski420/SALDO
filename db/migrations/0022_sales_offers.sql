-- Sales offers and orders (oferty i zamówienia sprzedaży).
-- See docs/SALES_OFFERS.md.
--
-- Offers (OFE) are commercial documents, not tax documents: they never
-- enter VAT registers. Money is integer minor units, quantity milli,
-- discounts/margins basis points. The public acceptance link stores
-- only the SHA-256 hash of the token; acceptance evidence (time, IP,
-- user agent, declared name/e-mail) is kept on the offer row.
-- Editing a sent/viewed offer snapshots the previous version into
-- sales_offer_versions, bumps version and returns it to draft, so a
-- client never accepts content different from what was sent.
--
-- Orders extend the existing sales_orders (ZAM) from migration 0018 —
-- the same rows that carry advance invoices (ZAL/ROZ). This migration
-- adds the offer/opportunity links, delivery terms, per-line delivered
-- and invoiced quantities and stock reservations. Reservations promise
-- stock without moving it: available = on hand - active reservations.

create table sales_settings (
  organization_id uuid primary key references organizations(id),
  -- Minimum margin guard against warehouse cost; 0 = guard off.
  min_margin_bps int not null default 0
    check (min_margin_bps >= 0 and min_margin_bps <= 10000),
  margin_mode text not null default 'warn'
    check (margin_mode in ('warn', 'block')),
  offer_validity_days int not null default 14
    check (offer_validity_days >= 1 and offer_validity_days <= 365),
  reminder_days_before int not null default 3
    check (reminder_days_before >= 0 and reminder_days_before <= 90),
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

/* -------------------------------- price lists ------------------------------- */

create table price_lists (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  -- Counterparty segment this list targets; null = generic list.
  segment text,
  currency char(3) not null default 'PLN'
    check (currency in ('PLN', 'EUR', 'USD')),
  active boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index price_lists_org_idx on price_lists (organization_id, active, name);

create table price_list_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  price_list_id uuid not null references price_lists(id) on delete cascade,
  product_id uuid not null references products(id),
  unit_net_minor bigint not null check (unit_net_minor >= 0),
  -- Quantity tier threshold (milli-units); 0 = any quantity. A higher
  -- tier is the quantity discount (rabat ilościowy).
  min_quantity_milli bigint not null default 0 check (min_quantity_milli >= 0),
  -- Promo window; both null = regular price.
  valid_from date,
  valid_to date,
  created_at timestamptz not null default now(),
  check (valid_from is null or valid_to is null or valid_to >= valid_from)
);
create index price_list_items_product_idx
  on price_list_items (organization_id, product_id);

/* ---------------------------------- offers ---------------------------------- */

create table sales_offers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  number text not null,
  version int not null default 1 check (version >= 1),
  counterparty_id uuid references counterparties(id),
  opportunity_id uuid references crm_opportunities(id),
  buyer_name text not null,
  buyer_nip text,
  buyer_address_line1 text,
  buyer_address_line2 text,
  buyer_email text,
  currency char(3) not null default 'PLN'
    check (currency in ('PLN', 'EUR', 'USD')),
  status text not null default 'draft'
    check (status in ('draft', 'sent', 'viewed', 'accepted',
                      'rejected', 'expired')),
  valid_until date not null,
  payment_terms_days int check (payment_terms_days is null
    or (payment_terms_days >= 0 and payment_terms_days <= 365)),
  payment_terms text,
  delivery_terms text,
  overall_discount_bps int not null default 0
    check (overall_discount_bps >= 0 and overall_discount_bps <= 10000),
  net_before_discount_minor bigint not null default 0,
  discount_minor bigint not null default 0,
  net_minor bigint not null default 0,
  vat_minor bigint not null default 0,
  gross_minor bigint not null default 0,
  exemption_basis text,
  note text,
  -- Margin guard outcome at save time (warnings shown, block refuses).
  margin_warnings jsonb not null default '[]'::jsonb,
  sent_at timestamptz,
  viewed_at timestamptz,
  accepted_at timestamptz,
  rejected_at timestamptz,
  rejection_reason text,
  -- Acceptance evidence from the public link.
  acceptance_name text,
  acceptance_email text,
  acceptance_ip text,
  acceptance_user_agent text,
  -- Public acceptance link: only the token hash is stored.
  token_hash text,
  token_expires_at timestamptz,
  reminder_sent_at timestamptz,
  converted_order_id uuid references sales_orders(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, number)
);
create index sales_offers_org_idx
  on sales_offers (organization_id, status, valid_until);
create unique index sales_offers_token_idx
  on sales_offers (token_hash) where token_hash is not null;

create table sales_offer_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  offer_id uuid not null references sales_offers(id) on delete cascade,
  ordinal int not null,
  product_id uuid references products(id),
  name text not null,
  unit text,
  quantity_milli bigint not null check (quantity_milli > 0),
  -- List net unit price before discounts.
  unit_net_minor bigint not null check (unit_net_minor >= 0),
  discount_bps int not null default 0
    check (discount_bps >= 0 and discount_bps <= 10000),
  vat_rate text not null check (vat_rate in ('23', '8', '5', '0', 'zw')),
  net_before_discount_minor bigint not null,
  line_discount_minor bigint not null default 0,
  overall_discount_minor bigint not null default 0,
  net_minor bigint not null,
  vat_minor bigint not null,
  gross_minor bigint not null,
  -- Warehouse cost snapshot for the margin guard; null = unknown.
  unit_cost_minor bigint,
  unique (offer_id, ordinal)
);
create index sales_offer_lines_offer_idx
  on sales_offer_lines (organization_id, offer_id, ordinal);

/* Immutable snapshot of a superseded sent version. */
create table sales_offer_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  offer_id uuid not null references sales_offers(id) on delete cascade,
  version int not null,
  status text not null,
  snapshot jsonb not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (offer_id, version)
);

/* --------------------------- orders: extension ------------------------------ */

alter table sales_orders
  add column offer_id uuid references sales_offers(id),
  add column opportunity_id uuid references crm_opportunities(id),
  add column buyer_email text,
  add column payment_terms_days int check (payment_terms_days is null
    or (payment_terms_days >= 0 and payment_terms_days <= 365)),
  add column delivery_terms text,
  add column expected_delivery_date date,
  add column overall_discount_bps int not null default 0
    check (overall_discount_bps >= 0 and overall_discount_bps <= 10000),
  add column discount_minor bigint not null default 0;
create index sales_orders_offer_idx
  on sales_orders (organization_id, offer_id) where offer_id is not null;
create index sales_orders_backlog_idx
  on sales_orders (organization_id, status, expected_delivery_date);

alter table sales_order_lines
  add column discount_bps int not null default 0
    check (discount_bps >= 0 and discount_bps <= 10000),
  add column delivered_quantity_milli bigint not null default 0
    check (delivered_quantity_milli >= 0),
  add column invoiced_quantity_milli bigint not null default 0
    check (invoiced_quantity_milli >= 0);

/* Stock promised to an order without moving it. Consumed by partial
   WZ fulfillment, released on cancellation. */
create table stock_reservations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  order_id uuid not null references sales_orders(id) on delete cascade,
  order_line_id uuid not null references sales_order_lines(id) on delete cascade,
  warehouse_id uuid not null references warehouses(id),
  product_id uuid not null references products(id),
  quantity_milli bigint not null check (quantity_milli > 0),
  status text not null default 'active'
    check (status in ('active', 'released', 'consumed')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index stock_reservations_product_idx
  on stock_reservations (organization_id, warehouse_id, product_id, status);
create index stock_reservations_order_idx
  on stock_reservations (organization_id, order_id, status);

/* Partial fulfillment audit: which WZ movement / invoice covered which
   order line quantity. */
create table sales_order_fulfillments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  order_id uuid not null references sales_orders(id) on delete cascade,
  order_line_id uuid not null references sales_order_lines(id) on delete cascade,
  kind text not null check (kind in ('wz', 'invoice')),
  quantity_milli bigint not null check (quantity_milli > 0),
  movement_id uuid references stock_movements(id),
  invoice_id uuid references sales_invoices(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index sales_order_fulfillments_order_idx
  on sales_order_fulfillments (organization_id, order_id, created_at);

/* Invoice lines issued from an order point back at the order line. */
alter table sales_invoice_lines
  add column order_line_id uuid references sales_order_lines(id);

/* Pipeline opportunity may carry its offer. */
alter table crm_opportunities
  add column offer_id uuid references sales_offers(id);
