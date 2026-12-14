-- Migracja 0048: podtypy profilu FOUNDATION (bez nowego profilu ani
-- ceny) — fundacja zwykla, fundacja rodzinna, stowarzyszenie
-- rejestrowe, stowarzyszenie zwykle, OPP jako cecha (governance
-- profiles opp_status). Fundacja rodzinna: beneficjenci z grupa
-- podatkowa i proporcja mienia, spis mienia z wycena i pokryciem
-- funduszu zalozycielskiego, swiadczenia z deterministycznym
-- wyliczeniem CIT (art. 24q ustawy o CIT) i PIT beneficjenta
-- (art. 21 ust. 1 pkt 157 i art. 30 ust. 1 pkt 17 ustawy o PIT).
-- Stowarzyszenia: skladki czlonkowskie. Governance: organ
-- zgromadzenia beneficjentow fundacji rodzinnej.

create table ngo_profiles (
  organization_id uuid primary key references organizations(id),
  subtype text not null default 'foundation'
    check (subtype in ('foundation', 'family_foundation',
      'association_registered', 'association_ordinary')),
  registration_date date,
  statutory_audit_required boolean not null default false,
  last_audit_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table family_beneficiaries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  full_name text not null,
  tax_group text not null
    check (tax_group in ('founder', 'zero', 'one', 'two', 'other')),
  relationship text,
  proportion_bps integer not null default 0
    check (proportion_bps between 0 and 10000),
  share_bps integer check (share_bps is null or share_bps between 0 and 10000),
  status text not null default 'active'
    check (status in ('active', 'removed')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index family_beneficiaries_org_idx
  on family_beneficiaries (organization_id, status);
create unique index family_beneficiaries_id_org_unique
  on family_beneficiaries (id, organization_id);

-- Spis mienia (art. 27 ustawy o fundacji rodzinnej): kazdy skladnik
-- z wycena, wnoszacym i data; covers_founding_fund oznacza mienie
-- wniesione na pokrycie funduszu zalozycielskiego (min. 100 000 zl,
-- art. 17 ustawy o fundacji rodzinnej).
create table family_assets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  kind text not null
    check (kind in ('cash', 'real_estate', 'shares', 'securities', 'other')),
  value_minor bigint not null check (value_minor > 0),
  contributed_by text not null,
  contribution_date date not null,
  covers_founding_fund boolean not null default false,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index family_assets_org_idx
  on family_assets (organization_id, contribution_date);

-- Swiadczenia z zapisanym, wersjonowanym wyliczeniem podatku:
-- snapshot stawek i czesci skladowych, zeby historyczne swiadczenie
-- bylo odtwarzalne co do grosza niezaleznie od pozniejszych zmian regu.
create table family_benefits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  beneficiary_id uuid not null,
  kind text not null default 'benefit'
    check (kind in ('benefit', 'dissolution', 'hidden_profit')),
  benefit_date date not null,
  amount_minor bigint not null check (amount_minor > 0),
  tax_group_snapshot text not null,
  proportion_bps_snapshot integer not null,
  cit_rate_bps integer not null,
  cit_minor bigint not null,
  pit_preferred_minor bigint not null,
  pit_preferred_rate_bps integer not null,
  pit_standard_minor bigint not null,
  pit_minor bigint not null,
  tax_due_date date not null,
  rules_version text not null,
  legal_basis text not null,
  status text not null default 'planned'
    check (status in ('planned', 'paid')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  foreign key (beneficiary_id, organization_id)
    references family_beneficiaries (id, organization_id)
);
create index family_benefits_org_idx
  on family_benefits (organization_id, benefit_date desc);

-- Skladki czlonkowskie stowarzyszen (ewidencja wplat i zaleglosci).
create table ngo_dues (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  member_name text not null,
  period_year integer not null check (period_year between 1990 and 2100),
  amount_minor bigint not null check (amount_minor > 0),
  paid_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index ngo_dues_org_idx
  on ngo_dues (organization_id, period_year, member_name);

-- Governance: zgromadzenie beneficjentow jako organ fundacji rodzinnej
-- oraz przedmioty uchwal o swiadczeniach i audycie.
alter table governance_bodies drop constraint governance_bodies_kind_check;
alter table governance_bodies add constraint governance_bodies_kind_check
  check (kind in (
    'shareholders', 'board', 'supervisory_board',
    'foundation_board', 'foundation_council', 'audit_committee',
    'founder', 'beneficiaries_assembly', 'other'));
alter table governance_meetings drop constraint governance_meetings_body_kind_check;
alter table governance_meetings add constraint governance_meetings_body_kind_check
  check (body_kind in (
    'shareholders', 'board', 'supervisory_board',
    'foundation_board', 'foundation_council', 'audit_committee',
    'founder', 'beneficiaries_assembly', 'other'));
alter table governance_resolutions drop constraint governance_resolutions_body_kind_check;
alter table governance_resolutions add constraint governance_resolutions_body_kind_check
  check (body_kind in (
    'shareholders', 'board', 'supervisory_board',
    'foundation_board', 'foundation_council', 'audit_committee',
    'founder', 'beneficiaries_assembly', 'other'));
alter table governance_resolutions drop constraint governance_resolutions_subject_kind_check;
alter table governance_resolutions add constraint governance_resolutions_subject_kind_check
  check (subject_kind in (
    'financial_statement', 'profit_distribution', 'discharge',
    'board_change', 'supervisory_change', 'statute_change',
    'capital_change', 'shareholder_loan', 'annual_report',
    'representation', 'benefit_decision', 'family_audit', 'other'));
alter table governance_obligations drop constraint governance_obligations_kind_check;
alter table governance_obligations add constraint governance_obligations_kind_check
  check (kind in (
    'ordinary_meeting', 'financial_statement_prepare',
    'financial_statement_approve', 'financial_statement_file_krs',
    'krs_change', 'crbr_update', 'foundation_annual_report',
    'opp_report', 'term_expiry', 'family_foundation_audit',
    'family_benefit_tax', 'other'));
