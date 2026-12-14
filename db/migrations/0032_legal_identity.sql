-- Migracja 0032: LEGAL INTELLIGENCE i IDENTITY (MASTER BUILD PROMPT 3.0).
-- Rejestr aktow z ELI API Sejmu i recznych zrodel (MF/ZUS/RCL) z etapem
-- legislacyjnym: projekt nigdy nie jest obowiazujacym prawem. Wplyw na
-- profil jest deterministyczny (reguly slow kluczowych z dowodami).
-- IDENTITY: profil osoby/organizacji, identyfikatory szyfrowane i
-- maskowane (PESEL nie jest dowodem tozsamosci), reprezentacja z KRS,
-- pelnomocnictwa z zakresem i waznoscia. Zrodla: docs/LEGAL_IDENTITY.md.

create table legal_acts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  dedupe_key text not null,
  eli text,
  address text,
  display_address text,
  title text not null,
  act_type text,
  status_text text,
  -- Etap legislacyjny; 'draft' (projekt) nigdy nie wchodzi w zycie sam
  -- z siebie i nie generuje alertow jak obowiazujace prawo.
  stage text not null check (stage in
    ('draft', 'published-not-in-force', 'in-force', 'repealed', 'unknown')),
  source text not null check (source in ('eli', 'manual')),
  source_name text not null,
  source_url text not null check (source_url like 'https://%'),
  promulgation_date date,
  announcement_date date,
  entry_into_force_date date,
  valid_from date,
  repeal_date date,
  keywords jsonb not null default '[]'::jsonb,
  description text,
  -- Przepisy przejsciowe potwierdza czlowiek; API ELI ich nie rozstrzyga.
  transitional_notes text,
  transitional_confirmed_by uuid references users(id),
  transitional_confirmed_at timestamptz,
  fetched_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index legal_acts_org_dedupe_unique
  on legal_acts (organization_id, dedupe_key);
create index legal_acts_org_entry_idx
  on legal_acts (organization_id, entry_into_force_date);

create table legal_act_impacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  act_id uuid not null references legal_acts(id) on delete cascade,
  profile text not null check (profile in
    ('PRIVATE', 'JDG', 'COMPANY', 'FOUNDATION')),
  matched_terms jsonb not null default '[]'::jsonb,
  rationale text not null,
  created_at timestamptz not null default now(),
  unique (act_id, profile)
);

create table legal_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  act_id uuid references legal_acts(id) on delete cascade,
  kind text not null check (kind in ('entry-into-force-alert', 'review')),
  threshold_days int,
  title text not null,
  due_date date not null,
  status text not null default 'open'
    check (status in ('open', 'done', 'dismissed')),
  dedupe_key text not null,
  completed_by uuid references users(id),
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index legal_tasks_org_dedupe_unique
  on legal_tasks (organization_id, dedupe_key);
create index legal_tasks_org_due_idx
  on legal_tasks (organization_id, status, due_date);

create table identity_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  subject_kind text not null check (subject_kind in ('person', 'organization')),
  full_name text not null,
  -- PESEL: tylko szyfrowany + maskowany + hash; nigdy jawny, nigdy klucz
  -- do danych ani dowod tozsamosci.
  pesel_encrypted text,
  pesel_masked text,
  pesel_hash text,
  nip text,
  regon text,
  krs text,
  addresses jsonb not null default '[]'::jsonb,
  source text not null default 'manual'
    check (source in ('manual', 'krs', 'ceidg', 'regon', 'document')),
  verification_method text,
  verified_at timestamptz,
  evidence_document_id uuid references documents(id),
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, subject_kind)
);

create table representation_snapshots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source text not null check (source in ('krs', 'manual')),
  krs_number text,
  register text check (register is null or register in ('P', 'S')),
  entity_name text,
  legal_form text,
  body_name text,
  representation_method text,
  members jsonb not null default '[]'::jsonb,
  prokurenci jsonb not null default '[]'::jsonb,
  extract_date date,
  fetched_at timestamptz not null default now(),
  evidence jsonb not null default '{}'::jsonb,
  created_by uuid references users(id)
);
create index representation_snapshots_org_idx
  on representation_snapshots (organization_id, fetched_at desc);

create table powers_of_attorney (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  grantor text not null,
  attorney_name text not null,
  scope text not null,
  scope_codes jsonb not null default '[]'::jsonb,
  valid_from date not null,
  valid_to date,
  status text not null default 'active'
    check (status in ('active', 'revoked')),
  revoked_at timestamptz,
  revoked_by uuid references users(id),
  document_id uuid references documents(id),
  evidence_id text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from)
);
create index powers_of_attorney_org_idx
  on powers_of_attorney (organization_id, status, valid_to);

-- Weryfikacja kontrahenta: CEIDG jako kolejne zrodlo dowodowe.
alter table counterparty_verifications
  drop constraint if exists counterparty_verifications_source_check;
alter table counterparty_verifications
  add constraint counterparty_verifications_source_check
  check (source in ('mf-white-list', 'vies', 'gus-bir', 'krs',
                    'nip-checksum', 'ceidg'));
