-- SALDO HELP / PRIVACY / COOKIES: rejestr decyzji o ciasteczkach
-- uzytkownika zalogowanego (anonimowy wybor zyje tylko w przegladarce).
-- Kazdy wpis to zdarzenie: kategorie funkcjonalne/analityczne/
-- marketingowe + wersja polityki cookies, z ktora decyzje podjeto.
-- Ciasteczka niezbedne (sesja) nie wymagaja zgody i nie sa tu zapisywane
-- jako opcjonalne — rejestr dotyczy wylacznie kategorii opcjonalnych.

create table cookie_consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  policy_version text not null,
  functional boolean not null default false,
  analytics boolean not null default false,
  marketing boolean not null default false,
  source text not null default 'banner'
    check (source in ('banner', 'settings', 'footer')),
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index cookie_consent_records_user_idx
  on cookie_consent_records (user_id, created_at desc);
