-- Migracja 0049: monitoring dotacji/grantów/konkursów (rozbudowa
-- agenta GRANT) oraz ślad oznaczeń AI. Nabory z prawdziwych źródeł:
-- ręcznie z regulaminem (jak dotąd), z feedów RSS/API skonfigurowanych
-- przez operatora albo jako kandydatury z feeda do uzupełnienia przez
-- człowieka. SALDO nie wymyśla naborów ani terminów.
-- Komplet wniosku: checklista z dowodami; brak wymaganej pozycji
-- blokuje status 'ready'. Wysyłka tylko autoryzowaną integracją z
-- akceptacją człowieka — brak takiego kanału = pakiet ZIP i status
-- złożenia ręcznego, nigdy udawana wysyłka.

alter table grant_calls
  add column if not exists source text not null default 'manual'
    check (source in ('manual', 'rss', 'api')),
  add column if not exists source_id text,
  add column if not exists external_ref text,
  add column if not exists fetched_at timestamptz,
  add column if not exists deadline_type text not null default 'official'
    check (deadline_type in ('official', 'statutory', 'contractual', 'internal')),
  add column if not exists target_groups jsonb not null default '[]'::jsonb,
  add column if not exists regions jsonb not null default '[]'::jsonb,
  add column if not exists industries jsonb not null default '[]'::jsonb,
  add column if not exists submission_url text;

create unique index if not exists grant_calls_org_external_unique
  on grant_calls (organization_id, source_id, external_ref)
  where external_ref is not null;

-- Kandydatury z feedów RSS: tytuł + link + data publikacji. Dopiero
-- człowiek — po lekturze regulaminu — zamienia kandydaturę w nabór
-- z terminem; SALDO nie zgaduje terminów z opisów feedów.
create table grant_feed_candidates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source_id text not null,
  title text not null,
  link text not null,
  published_at date,
  description text,
  status text not null default 'new'
    check (status in ('new', 'promoted', 'dismissed')),
  promoted_call_id uuid references grant_calls(id),
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index grant_feed_candidates_org_link_unique
  on grant_feed_candidates (organization_id, source_id, link);
create index grant_feed_candidates_org_idx
  on grant_feed_candidates (organization_id, status, fetched_at desc);

create table grant_feed_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source_id text not null,
  status text not null check (status in ('ok', 'error', 'not_configured')),
  items_new integer not null default 0,
  error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index grant_feed_runs_org_idx
  on grant_feed_runs (organization_id, created_at desc);

-- Preferencje grantowe organizacji: region i branże/tematy używane
-- przez deterministyczne dopasowanie. Brak preferencji = dopasowanie
-- częściowe z jawną przyczyną, nie zgadywanie.
create table grant_preferences (
  organization_id uuid primary key references organizations(id),
  region text,
  industries jsonb not null default '[]'::jsonb,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

-- Wynik dopasowania naboru do profilu organizacji (deterministyczny,
-- z uzasadnieniem punktowym; przeliczany na żądanie).
create table grant_matches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  call_id uuid not null references grant_calls(id),
  score integer not null check (score between 0 and 100),
  eligible boolean not null,
  reasons jsonb not null default '[]'::jsonb,
  days_to_deadline integer,
  computed_at timestamptz not null default now(),
  unique (organization_id, call_id)
);
create index grant_matches_org_score_idx
  on grant_matches (organization_id, score desc);

-- Komplet wniosku o dofinansowanie.
create table grant_applications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  call_id uuid not null references grant_calls(id),
  title text not null,
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'submitted_manual',
      'submitted_integration')),
  requested_minor bigint check (requested_minor is null or requested_minor >= 0),
  project_budget_minor bigint
    check (project_budget_minor is null or project_budget_minor >= 0),
  own_contribution_minor bigint
    check (own_contribution_minor is null or own_contribution_minor >= 0),
  ai_assisted boolean not null default false,
  package_generated_at timestamptz,
  submitted_at timestamptz,
  submission_note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index grant_applications_org_idx
  on grant_applications (organization_id, status, created_at desc);
create unique index grant_applications_id_org_unique
  on grant_applications (id, organization_id);

create table grant_application_items (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references grant_applications(id)
    on delete cascade,
  organization_id uuid not null references organizations(id),
  label text not null,
  kind text not null
    check (kind in ('form', 'budget', 'document', 'declaration', 'letter')),
  required boolean not null default true,
  status text not null default 'missing'
    check (status in ('missing', 'present')),
  document_id uuid references documents(id),
  note text,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (application_id, organization_id)
    references grant_applications (id, organization_id)
);
create index grant_application_items_app_idx
  on grant_application_items (application_id, sort);
