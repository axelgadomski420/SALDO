-- Migracja 0055: POJAZDY, PALIWO, KILOMETRÓWKA I DELEGACJE.
--
-- Zasady twarde (docs/VEHICLES_TRIPS.md):
--  - obliczenia podatkowe są deterministyczne i wersjonowane w silniku
--    reguł (src/domain/vehicles.ts, VEHICLES_TAX-2026.1 /
--    MILEAGE-2023.1 / PERDIEM-2023.1) — nigdy LLM, nigdy ekstrapolacja
--    na rok bez reguł (silnik zwraca jawny brak);
--  - faktura kosztowa z KSeF/OCR (purchase_invoice_data) dostaje
--    jedynie PROPOZYCJĘ przypisania do pojazdu (po numerze
--    rejestracyjnym w tekście dokumentu) — przypisanie zatwierdza
--    człowiek; bez potwierdzenia koszt nie wchodzi do rozliczeń;
--  - koszty pojazdu trafiają do księgowości wyłącznie jako PROPOZYCJE
--    dekretacji (source_type 'vehicle-cost'), które zatwierdza człowiek
--    istniejącym silnikiem dekretacji — SALDO nie księguje samo;
--  - delegacja jest sprawą (cases) z terminami typowanymi uczciwie:
--    termin rozliczenia delegacji to termin WEWNĘTRZNY organizacji
--    (rozporządzenie o podróżach służbowych wiąże jednostki budżetowe;
--    dla pracodawców prywatnych 14 dni to praktyka z rozporządzenia,
--    nie termin ustawowy wobec pracownika) — typ 'internal'.

create table vehicles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  registration_number text not null,
  make text,
  model text,
  vehicle_kind text not null default 'passenger_car'
    check (vehicle_kind in ('passenger_car', 'truck', 'motorcycle', 'moped', 'other')),
  engine_capacity_cm3 integer
    check (engine_capacity_cm3 is null or engine_capacity_cm3 > 0),
  ownership text not null
    check (ownership in ('owned', 'leasing', 'rental', 'lent', 'employee_private')),
  usage_mode text not null
    check (usage_mode in ('business_only', 'mixed', 'private_with_log')),
  vat26_filed boolean not null default false,
  vat26_filed_on date,
  mileage_log_kept boolean not null default false,
  fuel_consumption_norm_l100km numeric(6,2)
    check (fuel_consumption_norm_l100km is null or fuel_consumption_norm_l100km > 0),
  assigned_employee_id uuid references employees(id),
  status text not null default 'active'
    check (status in ('active', 'archived')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, registration_number)
);
create index vehicles_org_idx on vehicles (organization_id, status);

-- Koszt pojazdu powiązany z prawdziwą fakturą kosztową (KSeF/OCR).
-- Bez faktury koszt nie istnieje — zero ręcznie wymyślonych kwot.
create table vehicle_costs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  vehicle_id uuid not null references vehicles(id),
  document_id uuid not null references documents(id),
  cost_kind text not null
    check (cost_kind in ('fuel', 'service', 'insurance', 'tires', 'other')),
  assignment_status text not null default 'proposed'
    check (assignment_status in ('proposed', 'confirmed', 'rejected')),
  assignment_basis text,
  liters numeric(10,3),
  proposal_id uuid references posting_proposals(id),
  created_by uuid references users(id),
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, document_id, vehicle_id)
);
create index vehicle_costs_org_vehicle_idx
  on vehicle_costs (organization_id, vehicle_id, assignment_status);

-- Transakcje kart paliwowych importowane plikiem CSV (jak import
-- magazynowy: podgląd i jawny zapis; duplikat po śladzie wiersza).
create table fuel_card_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  vehicle_id uuid references vehicles(id),
  card_label text not null,
  transacted_at date not null,
  station text,
  liters numeric(10,3) not null check (liters > 0),
  gross_minor bigint not null check (gross_minor >= 0),
  odometer_km integer check (odometer_km is null or odometer_km >= 0),
  row_fingerprint text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, row_fingerprint)
);
create index fuel_card_transactions_vehicle_idx
  on fuel_card_transactions (organization_id, vehicle_id, transacted_at);

-- Ewidencja przebiegu pojazdu (kilometrówka). Stawka i wersja reguły
-- zapisywane przy wpisie — rozliczenie odtwarzalne co do grosza.
create table mileage_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  vehicle_id uuid not null references vehicles(id),
  employee_id uuid references employees(id),
  entry_date date not null,
  route_from text not null,
  route_to text not null,
  purpose text not null,
  km numeric(10,1) not null check (km > 0),
  rate_minor_per_km integer not null check (rate_minor_per_km > 0),
  amount_minor bigint not null check (amount_minor >= 0),
  rule_version text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index mileage_entries_org_period_idx
  on mileage_entries (organization_id, vehicle_id, entry_date);

create table mileage_route_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  vehicle_id uuid references vehicles(id),
  label text not null,
  route_from text not null,
  route_to text not null,
  purpose text not null,
  km numeric(10,1) not null check (km > 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, label)
);

-- Delegacje: polecenie wyjazdu jako sprawa (cases) + rozliczenie.
create table business_trips (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid references cases(id),
  employee_id uuid references employees(id),
  traveler_label text not null,
  purpose text not null,
  destination text not null,
  country_code text not null default 'PL',
  transport text not null default 'car'
    check (transport in ('car', 'train', 'plane', 'bus', 'other')),
  vehicle_id uuid references vehicles(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  advance_minor bigint not null default 0 check (advance_minor >= 0),
  advance_currency char(3) not null default 'PLN',
  status text not null default 'planned'
    check (status in ('planned', 'in_progress', 'settled', 'cancelled')),
  settlement jsonb,
  settled_at timestamptz,
  settled_by uuid references users(id),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index business_trips_org_idx
  on business_trips (organization_id, starts_at desc);

-- Udokumentowane koszty delegacji (noclegi, przejazdy) z dowodami.
create table trip_costs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  trip_id uuid not null references business_trips(id),
  cost_kind text not null
    check (cost_kind in ('hotel', 'transport', 'other')),
  cost_date date not null,
  amount_minor bigint not null check (amount_minor >= 0),
  currency char(3) not null default 'PLN',
  document_id uuid references documents(id),
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index trip_costs_trip_idx on trip_costs (trip_id, cost_date);

-- Propozycje dekretacji kosztów pojazdów (człowiek zatwierdza).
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
    'financing-cost', 'vehicle-cost'
  ));
