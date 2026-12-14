-- SALDO PROJECTS & TIME (projekty, zadania, kamienie milowe, czas
-- pracy, stawki, fakturowanie czasu, rentownosc projektu).
-- Kwoty w groszach (integer minor units), czas w minutach (integer).
-- Zadnych fikcyjnych danych: przychod projektu pochodzi z faktur
-- wygenerowanych z zatwierdzonego czasu i jawnych wpisow przychodu,
-- koszty z czasu (stawka kosztowa) i jawnych kosztow bezposrednich.
--
-- Composite FK tenanta (jak 0039/0040): tabele deklaruja composite FK
-- (kolumna, organization_id) -> (id, organization_id) wprost, a cele
-- FK spoza tego przyrostu dostaja "if not exists" unique (id,
-- organization_id), zeby swieza instalacja i istniejaca baza
-- zachowywaly sie identycznie.

create unique index if not exists counterparties_id_org_unique
  on counterparties (id, organization_id);
create unique index if not exists employees_id_org_unique
  on employees (id, organization_id);
create unique index if not exists grant_projects_id_org_unique
  on grant_projects (id, organization_id);
create unique index if not exists sales_invoices_id_org_unique
  on sales_invoices (id, organization_id);
create unique index if not exists documents_id_org_unique
  on documents (id, organization_id);

create table projects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  code text,
  -- Klient/kontrahent projektu (CRM); null = projekt wewnetrzny.
  counterparty_id uuid,
  -- Powiazanie z centrum kosztow kontrolingu (kind 'project' lub inne).
  cost_center_id uuid,
  -- Powiazanie z projektem grantowym NGO: ten sam byt operacyjny,
  -- budzet grantu zyje w grant_projects, tu tylko link bez dublowania.
  grant_project_id uuid,
  status text not null default 'planned'
    check (status in ('planned', 'active', 'on_hold', 'completed', 'cancelled')),
  start_date date,
  end_date date,
  -- Budzet godzin w minutach i budzet kosztow w groszach; null = brak.
  budget_minutes integer check (budget_minutes is null or budget_minutes >= 0),
  budget_cost_minor bigint check (budget_cost_minor is null or budget_cost_minor >= 0),
  -- Domyslne stawki projektu (grosze/godzine); stawka per osoba w
  -- project_rates ma pierwszenstwo.
  default_billable_rate_minor bigint
    check (default_billable_rate_minor is null or default_billable_rate_minor >= 0),
  default_cost_rate_minor bigint
    check (default_cost_rate_minor is null or default_cost_rate_minor >= 0),
  -- Prog alertu zuzycia budzetu w bps (9000 = 90%).
  alert_threshold_bps integer not null default 9000
    check (alert_threshold_bps between 1 and 20000),
  description text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, code),
  foreign key (counterparty_id, organization_id)
    references counterparties (id, organization_id),
  foreign key (cost_center_id, organization_id)
    references cost_centers (id, organization_id),
  foreign key (grant_project_id, organization_id)
    references grant_projects (id, organization_id),
  check (end_date is null or start_date is null or end_date >= start_date)
);
create index projects_org_status_idx
  on projects (organization_id, status, start_date desc);
create index projects_counterparty_idx
  on projects (organization_id, counterparty_id);

create table project_milestones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  project_id uuid not null,
  name text not null,
  due_date date,
  status text not null default 'pending'
    check (status in ('pending', 'done', 'cancelled')),
  completed_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (project_id, organization_id)
    references projects (id, organization_id) on delete cascade,
  check ((status = 'done') = (completed_at is not null))
);
create index project_milestones_project_idx
  on project_milestones (organization_id, project_id, due_date);

create table project_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  project_id uuid not null,
  milestone_id uuid,
  title text not null,
  status text not null default 'todo'
    check (status in ('todo', 'in_progress', 'done', 'cancelled')),
  -- Przypisanie: pracownik (HR) i/lub uzytkownik systemu.
  assignee_employee_id uuid,
  assignee_user_id uuid references users(id),
  due_date date,
  estimate_minutes integer check (estimate_minutes is null or estimate_minutes >= 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (project_id, organization_id)
    references projects (id, organization_id) on delete cascade,
  foreign key (milestone_id, organization_id)
    references project_milestones (id, organization_id),
  foreign key (assignee_employee_id, organization_id)
    references employees (id, organization_id)
);
create index project_tasks_project_idx
  on project_tasks (organization_id, project_id, status, due_date);
create index project_tasks_assignee_idx
  on project_tasks (organization_id, assignee_employee_id, status);

-- Stawki godzinowe per osoba i projekt (grosze/godzine). Wiersz bez
-- pracownika = stawka projektowa dla wszystkich; wiersz pracownika
-- wygrywa z projektowa, a ta z domyslna projektu.
create table project_rates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  project_id uuid not null,
  employee_id uuid,
  billable_rate_minor bigint not null check (billable_rate_minor >= 0),
  cost_rate_minor bigint not null default 0 check (cost_rate_minor >= 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (project_id, employee_id),
  foreign key (project_id, organization_id)
    references projects (id, organization_id) on delete cascade,
  foreign key (employee_id, organization_id)
    references employees (id, organization_id)
);
create index project_rates_project_idx
  on project_rates (organization_id, project_id);

-- Wpisy czasu pracy. Stawki sa snapshotem z chwili zapisu wpisu, wiec
-- pozniejsza zmiana stawek nie przepisuje historii. Czas z timera:
-- timer_started_at ustawione, minutes dopisywane przy zatrzymaniu.
-- Zatwierdzony czas fakturowalny moze trafic na fakture dokladnie raz
-- (invoice_id), faktura powstaje istniejacym createInvoice.
create table time_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  project_id uuid not null,
  task_id uuid,
  employee_id uuid,
  user_id uuid references users(id),
  entry_date date not null,
  minutes integer not null default 0 check (minutes >= 0),
  timer_started_at timestamptz,
  billable boolean not null default true,
  hourly_rate_minor bigint check (hourly_rate_minor is null or hourly_rate_minor >= 0),
  cost_rate_minor bigint check (cost_rate_minor is null or cost_rate_minor >= 0),
  status text not null default 'draft'
    check (status in ('draft', 'submitted', 'approved', 'rejected')),
  approved_by uuid references users(id),
  approved_at timestamptz,
  invoice_id uuid,
  note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (project_id, organization_id)
    references projects (id, organization_id) on delete cascade,
  foreign key (task_id, organization_id)
    references project_tasks (id, organization_id),
  foreign key (employee_id, organization_id)
    references employees (id, organization_id),
  foreign key (invoice_id, organization_id)
    references sales_invoices (id, organization_id),
  check ((status = 'approved') = (approved_at is not null)),
  check (timer_started_at is not null or minutes > 0)
);
create index time_entries_project_idx
  on time_entries (organization_id, project_id, entry_date desc);
create index time_entries_employee_idx
  on time_entries (organization_id, employee_id, entry_date desc);
create index time_entries_status_idx
  on time_entries (organization_id, status, billable);
create index time_entries_invoice_idx
  on time_entries (organization_id, invoice_id) where invoice_id is not null;

-- Jawne koszty bezposrednie i pozostale przychody projektu (poza
-- czasem i fakturami z czasu). amount_minor zawsze dodatni, kierunek
-- okresla kind.
create table project_costs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  project_id uuid not null,
  kind text not null check (kind in ('cost', 'revenue')),
  entry_date date not null,
  amount_minor bigint not null check (amount_minor > 0),
  title text not null,
  document_id uuid,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (project_id, organization_id)
    references projects (id, organization_id) on delete cascade,
  foreign key (document_id, organization_id)
    references documents (id, organization_id)
);
create index project_costs_project_idx
  on project_costs (organization_id, project_id, kind, entry_date desc);
