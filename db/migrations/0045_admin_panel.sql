-- Migracja 0045: panel administratora platformy (kokpit operacyjny).
-- Tabele platformowe: swiadomie BEZ organization_id i bez composite FK
-- (nie sa danymi najemcy; dostep wylacznie dla PLATFORM_ADMIN_EMAILS).
-- platform_settings: globalne przelaczniki platformy (m.in. globalny
-- kill switch autonomii). platform_announcements: komunikaty widoczne
-- dla zalogowanych uzytkownikow. platform_audit_log: append-only rejestr
-- kazdego podgladu kokpitu i kazdej akcji administratora (kto, co, dlaczego).

create table platform_settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table platform_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  level text not null default 'info'
    check (level in ('info', 'warning', 'critical')),
  active boolean not null default true,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index platform_announcements_active_idx
  on platform_announcements (active, starts_at desc)
  where active;

create table platform_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null references users(id),
  admin_email text not null,
  action text not null,
  target_type text,
  target_id text,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index platform_audit_log_created_idx
  on platform_audit_log (created_at desc);
create index platform_audit_log_target_idx
  on platform_audit_log (target_type, target_id, created_at desc);
