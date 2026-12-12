-- Migracja 0004: dokonczenie auth (P0-5) — enrollment MFA z kodami
-- odzyskiwania, weryfikacja email, reset hasla, zaproszenia i czlonkowie,
-- ustawienia bezpieczenstwa organizacji, metadane i bezczynnosc sesji.
-- Wszystkie tokeny jednorazowe i kody odzyskiwania sa w bazie wylacznie
-- jako hashe SHA-256; jawna wartosc istnieje tylko w linku email / odpowiedzi
-- pokazywanej uzytkownikowi jeden raz.

alter table users
  add column session_idle_timeout_minutes integer
    check (session_idle_timeout_minutes is null
      or session_idle_timeout_minutes between 15 and 10080),
  add column password_changed_at timestamptz;

alter table sessions
  add column user_agent text,
  add column ip_address text;

-- Enrollment jest dwufazowy: pending sekret nie zastepuje aktywnego, dopoki
-- uzytkownik nie potwierdzi go kodem TOTP. last_totp_counter blokuje replay
-- tego samego kodu w oknie tolerancji zegara.
alter table mfa_secrets
  add column pending_secret_encrypted text,
  add column pending_expires_at timestamptz,
  add column last_totp_counter bigint;

-- Wiersze sprzed enrollmentu UI: wlaczona flaga MFA oznacza aktywny sekret.
update mfa_secrets s
   set confirmed_at = coalesce(s.confirmed_at, s.created_at)
  from users u
 where u.id = s.user_id and u.mfa_enabled;

create unique index mfa_recovery_codes_user_hash_unique
  on mfa_recovery_codes (user_id, code_hash);

alter table memberships
  add column created_at timestamptz not null default now(),
  add column invited_by uuid references users(id);

create table auth_tokens (
  id uuid primary key default gen_random_uuid(),
  purpose text not null check (purpose in (
    'email_verification', 'password_reset', 'invitation'
  )),
  user_id uuid references users(id) on delete cascade,
  organization_id uuid references organizations(id) on delete cascade,
  email citext not null,
  token_hash char(64) not null unique,
  payload jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (
    (purpose = 'invitation' and organization_id is not null)
    or (purpose <> 'invitation' and user_id is not null)
  )
);
create index auth_tokens_lookup_idx
  on auth_tokens (purpose, email, created_at desc);
create index auth_tokens_organization_idx
  on auth_tokens (organization_id, purpose, expires_at)
  where organization_id is not null;
create index auth_tokens_user_idx
  on auth_tokens (user_id, purpose, created_at desc)
  where user_id is not null;

-- Ustawienia per organizacja. seat_limit null = brak limitu w mechanizmie;
-- wartosc limitu dla pakietu jest decyzja wlasciciela produktu, kod jej
-- nie wymysla ani nie wpisuje domyslnie.
create table organization_auth_settings (
  organization_id uuid primary key references organizations(id) on delete cascade,
  require_mfa_privileged boolean not null default false,
  mfa_required_since timestamptz,
  mfa_grace_days integer not null default 14
    check (mfa_grace_days between 0 and 90),
  require_verified_email_privileged boolean not null default false,
  seat_limit integer check (seat_limit is null or seat_limit > 0),
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into organization_auth_settings (organization_id)
select id from organizations
on conflict (organization_id) do nothing;

-- Audyt zdarzen konta (organizacyjny lancuch audytu wymaga organization_id,
-- a reset hasla czy uzycie kodu odzyskiwania organizacji nie maja).
-- details nigdy nie zawiera tokenow, kodow ani hasel.
create table auth_audit_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id) on delete set null,
  organization_id uuid references organizations(id) on delete set null,
  actor_user_id uuid references users(id) on delete set null,
  action text not null,
  subject text not null,
  details jsonb not null default '{}'::jsonb,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index auth_audit_events_user_idx
  on auth_audit_events (user_id, created_at desc);
create index auth_audit_events_organization_idx
  on auth_audit_events (organization_id, created_at desc)
  where organization_id is not null;
