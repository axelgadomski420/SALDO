-- Migracja 0029: Etap A MASTER BUILD PROMPT 3.0.
-- EXPERIENCE & MEMORY ENGINE: pamiec typowana z pochodzeniem,
-- pewnoscia, weryfikacja i waznoscia; decyzje zastapione zostaja
-- czytelne (superseded_by), historia nie jest kasowana. Sekrety sa
-- odrzucane skanerem w warstwie serwisu przed zapisem. Wyszukiwanie
-- dokladne i pelnotekstowe (simple); semantyczne jawnie przyszle bez
-- providera embeddingow.
-- Continuous Learning: propozycje usprawnien w cyklu
-- PROPOSE->REVIEW->TEST->APPROVE->DEPLOY->MONITOR->ROLLBACK;
-- zakresy zakazane (zabezpieczenia/uprawnienia/podatki/ceny) blokuja
-- approve/deploy w serwisie.

create table memory_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  memory_type text not null check (memory_type in
    ('user','project','decision','experience','knowledge','task',
     'feedback','operational')),
  classification text not null check (classification in
    ('EXPLICIT_DECISION','APPROVED_PROPOSAL','REQUIREMENT','PREFERENCE',
     'REJECTED_IDEA','CORRECTION','OPEN_QUESTION','ASSUMPTION',
     'TECHNICAL_FACT','EXTERNAL_FACT','HISTORICAL_INFORMATION')),
  topic text not null,
  content text not null,
  source_type text not null,
  source_reference text not null,
  confidence int not null check (confidence between 0 and 100),
  verification_status text not null default 'unverified'
    check (verification_status in ('verified','unverified','stale','rejected')),
  importance int not null default 3 check (importance between 1 and 5),
  valid_from date,
  valid_until date,
  status text not null default 'active'
    check (status in ('active','superseded','expired','archived')),
  superseded_by uuid references memory_records(id),
  dedupe_hash text not null,
  seed_key text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_until is null or valid_from is null
         or valid_until >= valid_from)
);
create unique index memory_records_seed_idx
  on memory_records (organization_id, seed_key)
  where seed_key is not null;
create unique index memory_records_dedupe_idx
  on memory_records (organization_id, dedupe_hash)
  where status = 'active';
create index memory_records_org_idx
  on memory_records (organization_id, status, importance desc, created_at desc);
create index memory_records_topic_idx
  on memory_records (organization_id, lower(topic), status);
create index memory_records_fts_idx
  on memory_records using gin
  (to_tsvector('simple', topic || ' ' || content));

create table learning_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  title text not null,
  problem text not null,
  cause text not null default '',
  proposal text not null,
  scope text not null default 'process',
  stage text not null default 'propose'
    check (stage in ('propose','review','test','approve','deploy',
                     'monitor','rollback','rejected','done')),
  cycle_step text not null default 'OBSERVE'
    check (cycle_step in ('OBSERVE','CAPTURE','CLASSIFY','ANALYZE',
      'VERIFY','GENERALIZE','PROPOSE','TEST','APPROVE','DEPLOY',
      'EVALUATE','REMEMBER')),
  evidence text not null default '',
  test_result text not null default '',
  metrics jsonb not null default '{}'::jsonb,
  created_by uuid references users(id),
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index learning_proposals_org_idx
  on learning_proposals (organization_id, stage, created_at desc);
