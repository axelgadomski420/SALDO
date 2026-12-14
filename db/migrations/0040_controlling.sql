-- SALDO CONTROLLING (budzety, centra kosztow, wariancja plan/wykonanie,
-- prognoza konca roku, KPI, miekka blokada wydatkow ponad budzet).
-- Kwoty w groszach (integer minor units). Wykonanie pochodzi z
-- zaksięgowanych zapisow (journal_entries status 'posted' /
-- journal_lines) mapowanych przez budget_account_mappings albo z
-- jawnych wpisow budget_actual_entries (manual/document); zadnych
-- fikcyjnych danych.
--
-- Composite FK tenanta (jak w 0039): migracja 0039 zamienia tylko FK
-- istniejace w chwili jej uruchomienia, wiec tabele z 0040 musza
-- deklarowac composite FK (kolumna, organization_id) ->
-- (id, organization_id) wprost, a tabele docelowe musza miec
-- unique (id, organization_id). Dzieki temu swieza instalacja
-- (0037 -> 0038 -> 0039 -> 0040) i istniejaca baza zachowuja sie
-- identycznie: powiazanie rekordu innej organizacji jest niemozliwe
-- na poziomie bazy. Kolumna nullable + organization_id not null
-- dziala poprawnie (MATCH SIMPLE: null w kolumnie FK wylacza
-- sprawdzenie).

-- Cel FK dla budget_actual_entries.document_id. 0039 tworzy ten
-- indeks, jesli istnial jednokolumnowy FK do documents z tabeli
-- tenanta; "if not exists" czyni 0040 samowystarczalnym.
create unique index if not exists documents_id_org_unique
  on documents (id, organization_id);

create table cost_centers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  code text not null,
  name text not null,
  kind text not null default 'cost'
    check (kind in ('cost', 'profit', 'project', 'department')),
  manager_name text,
  is_active boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id)
);
create index cost_centers_org_idx
  on cost_centers (organization_id, is_active, kind);

create table budgets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  fiscal_year integer not null check (fiscal_year between 1990 and 2100),
  name text not null,
  version integer not null default 1 check (version >= 1),
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'archived')),
  -- Poprzednia wersja budzetu (rewizja); ta sama organizacja.
  parent_budget_id uuid,
  -- Prog alertu zuzycia budzetu w bps (9000 = 90% planu YTD).
  alert_threshold_bps integer not null default 9000
    check (alert_threshold_bps between 1 and 20000),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, fiscal_year, name, version),
  foreign key (parent_budget_id, organization_id)
    references budgets (id, organization_id),
  check ((approved_by is null) = (approved_at is null)),
  check (status <> 'approved' or approved_at is not null)
);
create index budgets_org_year_idx
  on budgets (organization_id, fiscal_year, status);

create table budget_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  budget_id uuid not null,
  cost_center_id uuid,
  category text not null check (category in (
    'revenue', 'operating_cost', 'capex', 'other_income', 'other_cost')),
  -- Opcjonalne konto ksiegowe; composite FK do accounts
  -- (organization_id, code). Null = linia tylko na poziomie kategorii.
  account_code text,
  month integer not null check (month between 1 and 12),
  planned_minor bigint not null check (planned_minor >= 0),
  cost_behavior text not null default 'na'
    check (cost_behavior in ('fixed', 'variable', 'na')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (budget_id, organization_id)
    references budgets (id, organization_id) on delete cascade,
  foreign key (cost_center_id, organization_id)
    references cost_centers (id, organization_id),
  foreign key (organization_id, account_code)
    references accounts (organization_id, code)
);
create index budget_lines_budget_idx
  on budget_lines (organization_id, budget_id, category, month);
create index budget_lines_center_idx
  on budget_lines (organization_id, cost_center_id, category);

-- Mapowanie konta ksiegowego na kategorie budzetowa (i opcjonalnie
-- centrum oraz zachowanie kosztu): wykonanie z journal_lines
-- zaksięgowanych zapisow trafia do wariancji przez to mapowanie.
create table budget_account_mappings (
  organization_id uuid not null references organizations(id),
  account_code text not null,
  cost_center_id uuid,
  category text not null check (category in (
    'revenue', 'operating_cost', 'capex', 'other_income', 'other_cost')),
  cost_behavior text not null default 'na'
    check (cost_behavior in ('fixed', 'variable', 'na')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, account_code),
  foreign key (organization_id, account_code)
    references accounts (organization_id, code),
  foreign key (cost_center_id, organization_id)
    references cost_centers (id, organization_id)
);
create index budget_account_mappings_center_idx
  on budget_account_mappings (organization_id, cost_center_id, category);

-- Jawne wykonanie poza ksiegami (np. budzet projektu, korekta).
-- amount_minor moze byc ujemny (korekta/storno wpisu).
create table budget_actual_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  cost_center_id uuid,
  category text not null check (category in (
    'revenue', 'operating_cost', 'capex', 'other_income', 'other_cost')),
  account_code text,
  entry_date date not null,
  amount_minor bigint not null,
  title text not null,
  source text not null default 'manual'
    check (source in ('manual', 'document')),
  document_id uuid,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (cost_center_id, organization_id)
    references cost_centers (id, organization_id),
  foreign key (organization_id, account_code)
    references accounts (organization_id, code),
  foreign key (document_id, organization_id)
    references documents (id, organization_id),
  check (source <> 'document' or document_id is not null)
);
-- Dokument staje sie wpisem wykonania co najwyzej raz: import jest
-- idempotentny i wykonanie nigdy nie liczy sie podwojnie.
create unique index budget_actual_entries_document_unique
  on budget_actual_entries (document_id)
  where document_id is not null;
create index budget_actual_entries_org_date_idx
  on budget_actual_entries (organization_id, entry_date desc);
create index budget_actual_entries_org_category_idx
  on budget_actual_entries (organization_id, category, entry_date desc);
create index budget_actual_entries_center_idx
  on budget_actual_entries (organization_id, cost_center_id, category);

-- Kontrola wydatku wzgledem budzetu (soft block): wydatek ponad plan
-- YTD wymaga uzasadnienia (>= 10 znakow), ale nie jest twardo
-- blokowany; kazda kontrola zostawia slad z wartosciami z chwili
-- sprawdzenia.
create table budget_expense_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  budget_id uuid not null,
  cost_center_id uuid,
  category text not null check (category in (
    'revenue', 'operating_cost', 'capex', 'other_income', 'other_cost')),
  month integer not null check (month between 1 and 12),
  amount_minor bigint not null check (amount_minor > 0),
  planned_ytd_minor bigint not null check (planned_ytd_minor >= 0),
  -- Moze byc ujemne (korekty wykonania przewazaja nad wpisami).
  actual_ytd_minor bigint not null,
  -- planned - actual - amount; ujemne = przekroczenie planu YTD.
  remaining_minor bigint not null,
  status text not null
    check (status in ('within_budget', 'soft_block_justified')),
  justification text,
  requested_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (budget_id, organization_id)
    references budgets (id, organization_id),
  foreign key (cost_center_id, organization_id)
    references cost_centers (id, organization_id),
  check (status <> 'soft_block_justified'
    or (justification is not null
        and length(trim(justification)) >= 10))
);
create index budget_expense_checks_org_idx
  on budget_expense_checks (organization_id, budget_id, created_at desc);
