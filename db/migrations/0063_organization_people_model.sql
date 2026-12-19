-- SALDO MODEL LUDZI W ORGANIZACJI (pomysł właściciela 2026-12-18,
-- domknięcie governance dla profili COMPANY i FOUNDATION).
-- Trzy rejestry obok organów/wspólników z migracji 0038:
--  1) beneficial_owners — beneficjenci rzeczywiści (CRBR); zapis lub
--     aktualizacja odświeża obowiązek governance 'crbr_update'
--     (termin ustawowy 14 dni od zdarzenia, art. 60 ustawy AML);
--     SALDO nie zgłasza do CRBR — zgłoszenie wykonuje wyłącznie
--     osoba uprawniona do reprezentacji, SALDO prowadzi termin.
--  2) organization_service_firms — podmioty obsługi: kancelaria
--     podatkowa, biuro rachunkowe, kancelaria prawna, inne.
--  3) organization_people — osoby współpracujące spoza organów:
--     prokurent, pełnomocnik, księgowa-osoba, pracownik bez konta,
--     współpracownik B2B; z poziomem dostępu opisanym słownie
--     (brak / podgląd / wprowadzanie / akceptacja) — poziom jest
--     informacją domenową, NIE uprawnieniem systemowym; dostęp do
--     systemu nadaje wyłącznie membership z rolą.
-- Kwoty/udziały beneficjentów w punktach bazowych (bps, 10000 = 100%).

create table beneficial_owners (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  person_name text not null,
  -- Podstawa/natura kontroli, np. 'udziały', 'prawo głosu',
  -- 'kontrola przez inne środki', 'funkcja w organie'.
  control_basis text not null,
  share_bps integer check (share_bps is null or share_bps between 0 and 10000),
  voting_bps integer check (voting_bps is null or voting_bps between 0 and 10000),
  source text not null default 'manual'
    check (source in ('manual', 'registry')),
  valid_from date not null,
  valid_to date,
  status text not null default 'active'
    check (status in ('active', 'ended')),
  crbr_status text not null default 'unknown'
    check (crbr_status in ('unknown', 'pending', 'filed')),
  crbr_filed_at timestamptz,
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from),
  check (crbr_status <> 'filed' or crbr_filed_at is not null)
);
create index beneficial_owners_org_idx
  on beneficial_owners (organization_id, status, valid_from);

create table organization_service_firms (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in (
    'tax_office', 'accounting_office', 'law_firm', 'other')),
  firm_name text not null,
  firm_nip text,
  contact_name text,
  contact_email text,
  contact_phone text,
  scope text,
  valid_from date,
  valid_to date,
  status text not null default 'active'
    check (status in ('active', 'ended')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);
create index organization_service_firms_org_idx
  on organization_service_firms (organization_id, status, kind);

create table organization_people (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  person_name text not null,
  kind text not null check (kind in (
    'prokurent', 'pelnomocnik', 'accountant', 'employee',
    'contractor_b2b', 'other')),
  -- Poziom dostępu opisowy (warstwa domenowa): none = brak dostępu,
  -- view = podgląd, entry = wprowadzanie, approve = akceptacja.
  access_level text not null default 'none'
    check (access_level in ('none', 'view', 'entry', 'approve')),
  valid_from date,
  valid_to date,
  source text not null default 'manual'
    check (source in ('manual', 'registry')),
  -- Odniesienie do rejestru źródłowego, np. numer KRS odpisu.
  registry_ref text,
  -- Opcjonalne powiązanie z kontem systemowym (users); samo powiązanie
  -- NIE nadaje uprawnień — te wynikają wyłącznie z memberships.
  linked_user_id uuid references users(id),
  notes text,
  status text not null default 'active'
    check (status in ('active', 'ended')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);
create index organization_people_org_idx
  on organization_people (organization_id, status, kind);
create index organization_people_linked_user_idx
  on organization_people (linked_user_id)
  where linked_user_id is not null;
