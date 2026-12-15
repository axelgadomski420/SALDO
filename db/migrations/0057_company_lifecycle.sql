-- Migracja 0057: CYKL ŻYCIA FIRMY — zawieszenie i wznowienie JDG,
-- zamknięcie JDG, likwidacja spółki z o.o., rozwiązanie fundacji
-- i fundacji rodzinnej (docs/COMPANY_LIFECYCLE.md).
--
-- Zasady twarde:
--  - SALDO prowadzi sprawę i PRZYGOTOWUJE dokumenty/dane; wnioski do
--    CEIDG/KRS składa człowiek (CEIDG i S24 nie mają API składania,
--    KRS ma wyłącznie odczyt). Złożenie istnieje w systemie wyłącznie
--    jako 'submitted_confirmed' z dowodem ręcznego złożenia (data +
--    sygnatura/UPO) — nigdy jako symulowana wysyłka;
--  - etapy mają bramki: etap wymagający dokumentu/złożenia nie da się
--    ukończyć bez artefaktu albo potwierdzonego złożenia (silnik
--    src/domain/lifecycle.ts, LIFECYCLE-2026.1);
--  - terminy spraw są typowane (ustawowy/urzędowy/umowny/wewnętrzny)
--    i trafiają do case_deadlines sprawy; żaden termin nie jest
--    „przewidywany przez AI";
--  - ukończenie procesu zamknięcia/likwidacji/rozwiązania ustawia
--    organizations.lifecycle_state='closed' z datą retencji;
--    strażnik API zamraża wtedy zapisy (jak karencja usunięcia),
--    odczyty, eksport (privacy) i billing pozostają otwarte.

alter table organizations
  add column lifecycle_state text not null default 'active'
    check (lifecycle_state in ('active', 'suspended', 'closed')),
  add column lifecycle_closed_at timestamptz,
  add column lifecycle_retention_until date;

-- Proces cyklu życia = sprawa (cases) + silnik etapów poniżej.
create table lifecycle_processes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  kind text not null
    check (kind in ('jdg_suspension', 'jdg_closure',
                    'company_liquidation', 'foundation_dissolution')),
  subtype text
    check (subtype is null or subtype in ('foundation', 'family_foundation')),
  status text not null default 'active'
    check (status in ('active', 'completed', 'cancelled')),
  -- Parametry podane przez użytkownika (daty, liczby pracowników,
  -- dane uchwały, zgłoszone wierzytelności, udziały podziału) —
  -- SALDO niczego nie dopowiada; dokumenty generują się z tych danych
  -- i z rzeczywistych sald (magazyn, księga).
  params jsonb not null default '{}'::jsonb,
  rules_version text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index lifecycle_processes_org_idx
  on lifecycle_processes (organization_id, status, created_at desc);
create unique index lifecycle_processes_active_kind_idx
  on lifecycle_processes (organization_id, kind)
  where status = 'active';

-- Etapy procesu z bramkami dokumentów/złożeń.
create table lifecycle_stages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  process_id uuid not null references lifecycle_processes(id),
  stage_key text not null,
  title text not null,
  sort_order int not null default 0,
  status text not null default 'pending'
    check (status in ('pending', 'done', 'skipped')),
  blocked_reason text,
  completed_by uuid references users(id),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (process_id, stage_key)
);
create index lifecycle_stages_process_idx
  on lifecycle_stages (process_id, sort_order);

-- Dokumenty i dane generowane z danych sprawy (artefakty etapów):
-- remanent z sald magazynu, wykaz składników, rozliczenie VAT,
-- treść ogłoszenia MSiG, dane wyrejestrowania ZUS, rejestr
-- wierzytelności, plan podziału, plan archiwizacji. Treść jest
-- deterministyczna (szablon + dane), bez LLM.
create table lifecycle_artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  process_id uuid not null references lifecycle_processes(id),
  stage_key text not null,
  artifact_kind text not null,
  title text not null,
  content text not null,
  data jsonb not null default '{}'::jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index lifecycle_artifacts_process_idx
  on lifecycle_artifacts (process_id, artifact_kind, created_at desc);

-- Złożenia do instytucji: przygotowane przez SALDO, składane ręcznie
-- przez człowieka. 'submitted_confirmed' wyłącznie z dowodem:
-- data złożenia + sygnatura/UPO/numer wniosku (wymuszone w serwisie).
create table lifecycle_filings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  process_id uuid not null references lifecycle_processes(id),
  filing_kind text not null,
  channel text not null
    check (channel in ('ceidg', 'krs-prs', 'msig', 'zus-pue',
                       'tax-office', 'manual')),
  status text not null default 'prepared'
    check (status in ('prepared', 'submitted_confirmed')),
  submitted_on date,
  reference text,
  note text,
  evidence_document_id uuid references documents(id),
  created_by uuid references users(id),
  confirmed_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (process_id, filing_kind)
);
create index lifecycle_filings_process_idx
  on lifecycle_filings (process_id, status);
