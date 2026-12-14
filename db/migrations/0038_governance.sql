-- SALDO GOVERNANCE (COMPANY sp. z o.o. + FOUNDATION fundacja,
-- Master Prompt 3.0). Organy, kadencje, wspolnicy i udzialy,
-- zgromadzenia, uchwaly z glosowaniem, obowiazki governance z
-- terminami typowanymi, statut fundacji, rozdzielenie dzialalnosci
-- przez mapowanie kont, wolontariat, konflikty interesow, pozyczki
-- wspolnikow. Kwoty w groszach. Zrodla: docs/GOVERNANCE.md.
-- Zasada: zadnego fikcyjnego potwierdzenia — zlozenie do KRS/CRBR/
-- ministra oznacza uzytkownik z dowodem; SALDO przypomina i prowadzi.

create table governance_profiles (
  organization_id uuid primary key references organizations(id),
  -- Koniec roku obrotowego (miesiac/dzien); domyslnie kalendarzowy.
  fiscal_year_end_month integer not null default 12
    check (fiscal_year_end_month between 1 and 12),
  fiscal_year_end_day integer not null default 31
    check (fiscal_year_end_day between 1 and 31),
  share_capital_minor bigint check (share_capital_minor is null or share_capital_minor >= 0),
  -- Kworum/wiekszosc z umowy spolki/statutu; null = brak wymogu
  -- kworum w znanych danych (KSH nie narzuca kworum co do zasady).
  meeting_quorum_bps integer check (meeting_quorum_bps is null or meeting_quorum_bps between 1 and 10000),
  body_quorum_bps integer check (body_quorum_bps is null or body_quorum_bps between 1 and 10000),
  -- Wiekszosc glosow oddanych wymagana do uchwaly (bps); 5000 =
  -- bezwzgledna wiekszosc (>50%) wg art. 245 KSH, jesli umowa
  -- spolki/statut nie stanowi inaczej.
  majority_bps integer not null default 5000
    check (majority_bps between 1 and 10000),
  -- Fundacja: minister wlasciwy (nadzor) wg wpisu KRS, status OPP.
  supervising_minister text,
  opp_status text not null default 'unknown'
    check (opp_status in ('unknown', 'none', 'opp')),
  opp_since date,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table governance_bodies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in (
    'shareholders', 'board', 'supervisory_board',
    'foundation_board', 'foundation_council', 'audit_committee',
    'founder', 'other')),
  name text not null,
  term_years integer check (term_years is null or term_years > 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, kind, name)
);
create index governance_bodies_org_idx
  on governance_bodies (organization_id, kind);

create table governance_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  body_id uuid not null references governance_bodies(id),
  person_name text not null,
  role text not null default 'member',
  term_start date not null,
  term_end date,
  status text not null default 'active'
    check (status in ('active', 'ended')),
  source text not null default 'manual'
    check (source in ('manual', 'krs', 'resolution')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (term_end is null or term_end >= term_start)
);
create index governance_members_org_idx
  on governance_members (organization_id, status, term_end);
create index governance_members_body_idx
  on governance_members (body_id, status);

create table governance_shareholders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  shares_count integer not null check (shares_count > 0),
  share_value_minor bigint not null check (share_value_minor > 0),
  votes_per_share integer not null default 1 check (votes_per_share > 0),
  acquired_date date,
  status text not null default 'active'
    check (status in ('active', 'exited')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index governance_shareholders_org_idx
  on governance_shareholders (organization_id, status);

create table governance_meetings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  body_kind text not null check (body_kind in (
    'shareholders', 'board', 'supervisory_board',
    'foundation_board', 'foundation_council', 'audit_committee',
    'founder', 'other')),
  kind text not null default 'ordinary'
    check (kind in ('ordinary', 'extraordinary', 'regular')),
  title text not null,
  meeting_date date not null,
  agenda text,
  status text not null default 'planned'
    check (status in ('planned', 'held', 'cancelled')),
  protocol_document_id uuid references documents(id),
  protocol_text text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index governance_meetings_org_idx
  on governance_meetings (organization_id, status, meeting_date desc);

create table governance_resolutions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  meeting_id uuid references governance_meetings(id),
  body_kind text not null check (body_kind in (
    'shareholders', 'board', 'supervisory_board',
    'foundation_board', 'foundation_council', 'audit_committee',
    'founder', 'other')),
  number text not null,
  title text not null,
  subject_kind text not null default 'other' check (subject_kind in (
    'financial_statement', 'profit_distribution', 'discharge',
    'board_change', 'supervisory_change', 'statute_change',
    'capital_change', 'shareholder_loan', 'annual_report',
    'representation', 'other')),
  fiscal_year integer check (fiscal_year is null or fiscal_year between 1990 and 2100),
  adopted_date date,
  status text not null default 'draft'
    check (status in ('draft', 'adopted', 'rejected')),
  votes_for integer not null default 0 check (votes_for >= 0),
  votes_against integer not null default 0 check (votes_against >= 0),
  votes_abstain integer not null default 0 check (votes_abstain >= 0),
  -- Snapshot glosow uprawnionych w chwili glosowania (kworum).
  total_votes integer check (total_votes is null or total_votes > 0),
  quorum_met boolean,
  majority_met boolean,
  document_id uuid references documents(id),
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, number)
);
create index governance_resolutions_org_idx
  on governance_resolutions (organization_id, status, adopted_date desc);

-- Obowiazki governance z terminem typowanym: ustawowy nigdy nie
-- jest zgadywany; sprawozdanie fundacji do ministra nie ma terminu
-- ustawowego (art. 12 ustawy o fundacjach: corocznie), wiec termin
-- konca nastepnego roku jest 'official' (wskazanie ministerstw).
create table governance_obligations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in (
    'ordinary_meeting', 'financial_statement_prepare',
    'financial_statement_approve', 'financial_statement_file_krs',
    'krs_change', 'crbr_update', 'foundation_annual_report',
    'opp_report', 'term_expiry', 'other')),
  title text not null,
  due_date date not null,
  deadline_kind text not null default 'statutory'
    check (deadline_kind in ('statutory', 'official', 'contractual', 'internal')),
  legal_basis text,
  fiscal_year integer check (fiscal_year is null or fiscal_year between 1990 and 2100),
  status text not null default 'open'
    check (status in ('open', 'done', 'cancelled')),
  source_resolution_id uuid references governance_resolutions(id),
  evidence_document_id uuid references documents(id),
  completed_at timestamptz,
  completed_by uuid references users(id),
  completion_note text,
  dedupe_key text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, dedupe_key)
);
create index governance_obligations_org_idx
  on governance_obligations (organization_id, status, due_date);

create table governance_statute_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  version integer not null check (version > 0),
  effective_from date not null,
  document_id uuid references documents(id),
  goals text,
  activity_unpaid boolean not null default true,
  activity_paid boolean not null default false,
  activity_business boolean not null default false,
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, version)
);
create index governance_statute_org_idx
  on governance_statute_versions (organization_id, effective_from desc);

-- Rozdzielenie dzialalnosci fundacji: mapowanie kont ksiegowych na
-- rodzaj dzialalnosci; podsumowanie liczone z zaksięgowanych
-- zapisow (journal_lines), nie z osobnej ewidencji.
create table governance_activity_accounts (
  organization_id uuid not null references organizations(id),
  account_code text not null,
  activity_kind text not null
    check (activity_kind in ('unpaid', 'paid', 'business')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  primary key (organization_id, account_code)
);

create table governance_volunteers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  full_name text not null,
  scope text not null,
  start_date date not null,
  end_date date,
  written_agreement boolean not null default false,
  document_id uuid references documents(id),
  status text not null default 'active'
    check (status in ('active', 'ended')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date is null or end_date >= start_date)
);
create index governance_volunteers_org_idx
  on governance_volunteers (organization_id, status, end_date);

create table governance_conflicts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  person_name text not null,
  description text not null,
  related_resolution_id uuid references governance_resolutions(id),
  declared_date date not null,
  status text not null default 'open'
    check (status in ('open', 'managed', 'closed')),
  mitigation text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index governance_conflicts_org_idx
  on governance_conflicts (organization_id, status, declared_date desc);

create table governance_shareholder_loans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  shareholder_name text not null,
  direction text not null check (direction in ('to_company', 'from_company')),
  principal_minor bigint not null check (principal_minor > 0),
  balance_minor bigint not null check (balance_minor >= 0),
  interest_rate_bps integer check (interest_rate_bps is null or interest_rate_bps >= 0),
  start_date date not null,
  due_date date,
  resolution_id uuid references governance_resolutions(id),
  document_id uuid references documents(id),
  status text not null default 'active'
    check (status in ('active', 'repaid')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index governance_loans_org_idx
  on governance_shareholder_loans (organization_id, status, due_date);
