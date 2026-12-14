-- Migracja 0030: Etap B MASTER BUILD PROMPT 3.0.
-- COMMAND CENTER: propozycje spraw/zadan z polecenia tekstowego lub
-- dokumentu (deterministyczne rozpoznanie intencji z dowodami; nic nie
-- wykonuje sie bez zatwierdzenia czlowieka), zadania, centrum
-- powiadomien z deduplikacja/cooldown/cisza nocna, preferencje kanalow
-- (SMS jawnie nieskonfigurowany do adaptera JustSend w Etapie D),
-- aktywny profil uzytkownika z izolacja danych oraz poziomy autonomii
-- LEVEL 0-5 (kill switch w autonomy_settings.enabled nadal nadrzedny).

alter table autonomy_settings
  add column autonomy_level int not null default 2
    check (autonomy_level between 0 and 5);

create table command_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  created_by uuid not null references users(id),
  kind text not null default 'case' check (kind in ('case', 'task')),
  input_text text not null,
  document_id uuid references documents(id),
  intent text not null,
  category text not null,
  institution text,
  institution_kind text,
  confidence int not null check (confidence between 0 and 100),
  evidence jsonb not null default '[]'::jsonb,
  detected_dates jsonb not null default '[]'::jsonb,
  suggested_title text not null,
  status text not null default 'awaiting_approval'
    check (status in ('suggested', 'awaiting_approval', 'confirmed',
                      'rejected')),
  created_case_id uuid references cases(id),
  created_task_id uuid,
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index command_proposals_org_idx
  on command_proposals (organization_id, status, created_at desc);

create table command_tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  title text not null,
  detail text,
  due_date date,
  status text not null default 'pending'
    check (status in ('pending', 'in_progress', 'done', 'blocked',
                      'skipped')),
  source text not null default 'command-center',
  case_id uuid references cases(id),
  created_by uuid references users(id),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index command_tasks_org_idx
  on command_tasks (organization_id, status, due_date);

alter table command_proposals
  add constraint command_proposals_task_fk
  foreign key (created_task_id) references command_tasks(id);

create table notification_preferences (
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  in_app boolean not null default true,
  email boolean not null default false,
  push boolean not null default false,
  sms boolean not null default false,
  quiet_from_hour int not null default 22
    check (quiet_from_hour between 0 and 23),
  quiet_to_hour int not null default 7
    check (quiet_to_hour between 0 and 23),
  cooldown_minutes int not null default 60
    check (cooldown_minutes between 0 and 10080),
  min_priority text not null default 'normal'
    check (min_priority in ('low', 'normal', 'high', 'critical')),
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  dedupe_key text not null,
  priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high', 'critical')),
  title text not null,
  body text not null default '',
  href text,
  status text not null default 'unread'
    check (status in ('unread', 'read', 'suppressed')),
  suppressed_reason text,
  channels jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user_idx
  on notifications (organization_id, user_id, status, created_at desc);
create index notifications_dedupe_idx
  on notifications (organization_id, user_id, dedupe_key, created_at desc);

create table user_active_organization (
  user_id uuid primary key references users(id),
  organization_id uuid not null references organizations(id),
  updated_at timestamptz not null default now()
);
