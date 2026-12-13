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
