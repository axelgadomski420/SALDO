-- SALDO public API: API keys with scopes, outgoing webhooks with signed
-- deliveries, and idempotency records for v1 writes. Key secrets and
-- webhook signing secrets are never stored in plain text (SHA-256 hash /
-- AES-256-GCM ciphertext). Sensitive scopes (payroll/billing/autonomy)
-- are rejected in the domain layer and by the check below.

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  prefix text not null unique,
  secret_hash char(64) not null,
  scopes text[] not null,
  ip_allowlist text[] not null default '{}',
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (cardinality(scopes) > 0),
  check (not (scopes && array[
    'payroll:read','payroll:run','hr:read','hr:manage',
    'billing:read','billing:manage','autonomy:read','autonomy:manage',
    'privacy:read','privacy:manage','members:manage','organization:manage'
  ]::text[]))
);
create index api_keys_org_idx on api_keys (organization_id, created_at desc);

create table webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  url text not null,
  secret_encrypted text not null,
  events text[] not null,
  enabled boolean not null default true,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (cardinality(events) > 0)
);
create index webhook_endpoints_org_idx
  on webhook_endpoints (organization_id, enabled);

create table webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  endpoint_id uuid not null references webhook_endpoints(id) on delete cascade,
  event_id uuid not null,
  event_type text not null,
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'delivered', 'failed', 'dead')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_status_code integer,
  last_error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  unique (endpoint_id, event_id)
);
create index webhook_deliveries_due_idx
  on webhook_deliveries (status, next_attempt_at);
create index webhook_deliveries_org_idx
  on webhook_deliveries (organization_id, created_at desc);

create table api_idempotency (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  api_key_id uuid not null references api_keys(id) on delete cascade,
  idempotency_key text not null,
  method text not null,
  path text not null,
  request_hash char(64) not null,
  response_status integer not null,
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  unique (organization_id, api_key_id, idempotency_key, method, path)
);
create index api_idempotency_created_idx on api_idempotency (created_at);
