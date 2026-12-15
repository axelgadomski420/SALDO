-- Migracja 0056: CORE JAKO MÓZG APLIKACJI (dyrektywa właściciela
-- 2026-12-15: „weź CORE umieść w sobie jako mózg całej aplikacji”).
--
-- SALDO łączy się z CORE (edycja Cloudflare, Brain API kontrakt
-- „radar-brain/1”) własnym kluczem aplikacji (env SALDO_CORE_URL +
-- SALDO_CORE_API_KEY). Integracja jest WARSTWĄ, nie zależnością
-- krytyczną: bez konfiguracji SALDO działa w pełni samodzielnie, a
-- panel pokazuje jawny status core_not_configured.
--
-- Granice (docs/CORE_BRAIN_INTEGRATION.md):
--  - organizacja SALDO = osobna organizacja w CORE; mapowanie trzyma
--    wyłącznie nieprzezroczysty identyfikator z provenance koperty
--    Brain API (potwierdzany przy pierwszym udanym wywołaniu) — bez
--    danych osobowych w identyfikatorach;
--  - do mózgu wychodzą tylko dane, których wymaga zadanie (kategoria
--    sprawy, rodzaj instytucji, numer sprawy); PESEL/NIP/e-mail osób
--    są deterministycznie usuwane z tekstu celu przed wysyłką
--    (src/domain/coreBrain.ts: scrubBrainText);
--  - wynik zadania mózgu wraca WYŁĄCZNIE jako propozycja do kolejki
--    akceptacji (core_brain_proposals → Centrum dowodzenia) — mózg
--    niczego w SALDO nie wykonuje; decyzję podejmuje człowiek, a jej
--    wynik wraca do CORE jako feedback (uczenie na błędach mózgu);
--  - każde wywołanie Brain API jest rozliczane w core_brain_calls
--    (operacja, status HTTP, kod błędu, czas) — bez treści żądań,
--    bez klucza, bez danych wrażliwych;
--  - kill switch: core_brain_links.enabled=false odcina wysyłkę
--    zadań bez wpływu na resztę SALDO.

create table core_brain_links (
  organization_id uuid primary key references organizations(id),
  core_organization_id text,
  enabled boolean not null default true,
  linked_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table core_brain_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid references cases(id),
  core_task_id text not null,
  template_key text not null,
  goal text not null,
  status text not null default 'submitted'
    check (status in ('submitted', 'running', 'blocked', 'completed', 'failed')),
  mission_status text,
  verification_status text,
  findings jsonb not null default '[]'::jsonb,
  forecast jsonb,
  error text,
  idempotency_key text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, core_task_id),
  unique (organization_id, idempotency_key)
);
create index core_brain_tasks_org_idx
  on core_brain_tasks (organization_id, status, created_at desc);
create index core_brain_tasks_case_idx
  on core_brain_tasks (case_id) where case_id is not null;

create table core_brain_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  brain_task_id uuid not null references core_brain_tasks(id),
  title text not null,
  detail text not null,
  findings jsonb not null default '[]'::jsonb,
  status text not null default 'awaiting_approval'
    check (status in ('awaiting_approval', 'confirmed', 'rejected')),
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_task_id uuid references command_tasks(id),
  feedback_status text not null default 'pending'
    check (feedback_status in ('pending', 'sent', 'failed')),
  feedback_outcome text
    check (feedback_outcome is null or feedback_outcome in ('success', 'partial', 'failure')),
  feedback_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brain_task_id)
);
create index core_brain_proposals_org_idx
  on core_brain_proposals (organization_id, status, created_at desc);

create table core_brain_calls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id),
  operation text not null,
  http_status int,
  error_code text,
  latency_ms int not null default 0,
  created_at timestamptz not null default now()
);
create index core_brain_calls_org_idx
  on core_brain_calls (organization_id, created_at desc);
