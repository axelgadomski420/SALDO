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
