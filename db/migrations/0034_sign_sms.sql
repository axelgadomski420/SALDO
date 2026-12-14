-- Migracja 0034: Etap D czesc B — SALDO SIGN (AutoSignly) i SMS (JustSend).
-- Koperty podpisowe umow, zdarzenia webhookow z idempotencja, wiadomosci
-- SMS powiadomien i zgody SMS. Telefon tylko szyfrowany (secretBox) +
-- maska + hash; nigdy plaintext. Podpisana koperta wymaga dokumentu
-- dowodowego z Evidence ID. Zrodla: docs/SIGN_SMS.md.

create table sign_envelopes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  contract_id uuid not null references contracts(id),
  case_id uuid references cases(id),
  provider text not null default 'autosignly'
    check (provider in ('autosignly')),
  provider_document_id text unique,
  level text not null check (level in ('SES', 'SES_SMS', 'QES')),
  status text not null default 'prepared' check (status in
    ('prepared', 'sent', 'in_progress', 'signed', 'cancelled', 'error',
     'needs_attention', 'unknown')),
  signers jsonb not null default '[]'::jsonb,
  cost_minor bigint not null default 0 check (cost_minor >= 0),
  currency text not null default 'PLN' check (currency in ('PLN')),
  signed_document_id uuid references documents(id),
  evidence_id text,
  idempotency_key text not null,
  error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  -- Podpisana koperta bez podpisanego dokumentu dowodowego nie istnieje.
  check (status <> 'signed' or signed_document_id is not null)
);
create index sign_envelopes_org_contract_idx
  on sign_envelopes (organization_id, contract_id, created_at desc);
create index sign_envelopes_org_status_idx
  on sign_envelopes (organization_id, status, created_at desc);

create table sign_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('autosignly', 'justsend')),
  event_id text not null unique,
  organization_id uuid references organizations(id),
  envelope_id uuid references sign_envelopes(id),
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  created_at timestamptz not null default now()
);
create index sign_webhook_events_envelope_idx
  on sign_webhook_events (envelope_id, created_at desc);

create table sms_consents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  phone_encrypted text not null,
  phone_masked text not null,
  consented_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create table sms_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid references users(id),
  notification_id uuid references notifications(id),
  msisdn_masked text not null,
  msisdn_hash text not null,
  content text not null,
  variant text not null check (variant in ('BASIC', 'UNIQUE', 'DYNAMIC')),
  segments int not null default 1 check (segments >= 0),
  cost_minor bigint not null default 0 check (cost_minor >= 0),
  status text not null default 'queued' check (status in
    ('queued', 'sent', 'delivered', 'undelivered', 'expired', 'rejected',
     'failed', 'not_configured')),
  provider_message_id text unique,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sms_messages_org_created_idx
  on sms_messages (organization_id, created_at desc);
create index sms_messages_org_user_idx
  on sms_messages (organization_id, user_id, created_at desc);
