-- Migracja 0058: LUMEN+ / FUNKCJE / POKAZ AGENTÓW (docs/LUMEN_PLUS.md).
--
-- Zasady twarde:
--  - kategorie powiadomień są jawne i deterministyczne (z sygnału, nie
--    z LLM); kategorie krytyczne dla ciszy (bezpieczeństwo, termin
--    ustawowy) przebijają godziny ciszy tylko na kanałach, które
--    użytkownik włączył — preferencje kanałów pozostają nadrzędne;
--  - podsumowanie dzienne (digest) jest opcją użytkownika: budowane
--    wyłącznie z istniejących powiadomień tej organizacji i tego
--    użytkownika, jedno na dzień, idempotentnie (unique org+user+date);
--  - szablony szybkich odpowiedzi należą do użytkownika biura
--    (requested_by w office_document_requests); treść szablonu jest
--    tekstem biura — SALDO podstawia wyłącznie pola z danych sprawy;
--  - eskalacja głosowa NIGDY nie udaje połączenia: zdarzenie zapisuje
--    prawdziwy status kanału głosowego (nieskonfigurowany / mostek
--    niedostępny) i prawdziwy wynik fallbacku push/SMS; połączenie
--    głosowe nie istnieje w systemie do czasu mostka CORE CF-14;
--  - link pokazu zespołu jest tylko do odczytu, w obrębie jednej
--    organizacji, z terminem ważności i odwołaniem; w bazie trzymamy
--    wyłącznie skrót SHA-256 tokenu, nigdy token wprost.

alter table notifications
  add column category text not null default 'general'
    check (category in ('statutory_deadline', 'approval', 'security',
                        'finding', 'digest', 'general'));

alter table notification_preferences
  add column digest_enabled boolean not null default false,
  add column digest_hour int not null default 8
    check (digest_hour between 0 and 23),
  add column break_quiet_categories text[] not null
    default array['security', 'statutory_deadline']::text[];

create table notification_digests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  digest_date date not null,
  item_count int not null default 0 check (item_count >= 0),
  items jsonb not null default '[]'::jsonb,
  channels jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (organization_id, user_id, digest_date)
);
create index notification_digests_user_idx
  on notification_digests (organization_id, user_id, digest_date desc);

create table chase_reply_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  name text not null check (length(trim(name)) > 0),
  language text not null default 'pl' check (language in ('pl', 'en')),
  subject text not null default '',
  body text not null check (length(trim(body)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chase_reply_templates_user_idx
  on chase_reply_templates (user_id, created_at desc);

create table escalation_policies (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default true,
  statutory_hours int not null default 24
    check (statutory_hours between 1 and 168),
  pcafe_wait_hours int not null default 8
    check (pcafe_wait_hours between 1 and 720),
  security_enabled boolean not null default true,
  max_attempts int not null default 3
    check (max_attempts between 1 and 10),
  call_quiet_from_hour int not null default 22
    check (call_quiet_from_hour between 0 and 23),
  call_quiet_to_hour int not null default 7
    check (call_quiet_to_hour between 0 and 23),
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table escalation_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  trigger_kind text not null
    check (trigger_kind in ('statutory_deadline', 'pcafe_wait', 'security')),
  subject_ref text not null,
  dedupe_key text not null,
  status text not null default 'detected'
    check (status in ('detected', 'voice_not_configured', 'fallback_sent',
                      'suppressed_quiet', 'attempts_exhausted', 'resolved')),
  voice_status text not null default 'not_evaluated',
  detail jsonb not null default '{}'::jsonb,
  attempts int not null default 0 check (attempts >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index escalation_events_org_idx
  on escalation_events (organization_id, created_at desc);
create index escalation_events_dedupe_idx
  on escalation_events (organization_id, dedupe_key, created_at desc);

create table team_show_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  token_hash text not null unique,
  created_by uuid not null references users(id),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index team_show_links_org_idx
  on team_show_links (organization_id, created_at desc);
