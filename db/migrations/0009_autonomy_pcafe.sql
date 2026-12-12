-- Etap IV AUTONOMOUS: mandates + full PCAFE protocol.
--
-- Hard boundaries encoded in the schema:
--  * mandate actions are an allow-list of reversible/internal actions
--    plus KSeF sending; there is no 'execute-payment' action anywhere —
--    bank payments exist only as prepared packages for a human;
--  * autonomy is OFF by default per organization (kill switch);
--  * every PCAFE operation carries its plan, evidence package,
--    simulation, GUARDIAN verdict, approval record and a one-time
--    execution token hash bound to the package hash;
--  * mandate limit usage is reserved transactionally per operation, so
--    parallel operations cannot jointly exceed the monthly limit.

create table autonomy_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  paused_until timestamptz,
  pause_reason text,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table mandates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  actions text[] not null
    check (actions <@ array['post-proposal', 'send-invoice-ksef',
                             'send-receivable-reminder',
                             'prepare-payment-package']::text[]
           and cardinality(actions) >= 1),
  single_limit_minor bigint not null check (single_limit_minor > 0),
  monthly_limit_minor bigint not null
    check (monthly_limit_minor >= single_limit_minor),
  counterparty_allow jsonb not null default '[]'::jsonb,
  counterparty_deny jsonb not null default '[]'::jsonb,
  window_json jsonb not null default '{"fromHour":0,"toHour":24,"days":[]}'::jsonb,
  min_confidence double precision not null default 0.8
    check (min_confidence >= 0 and min_confidence <= 1),
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  status text not null default 'active'
    check (status in ('active', 'paused', 'revoked')),
  suspend_reason text,
  created_by uuid not null references users(id),
  created_with_mfa boolean not null default false,
  revoked_by uuid references users(id),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_to > valid_from)
);
create index mandates_organization_status_idx
  on mandates (organization_id, status, created_at desc);

create table pcafe_operations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  mandate_id uuid references mandates(id),
  action text not null
    check (action in ('post-proposal', 'send-invoice-ksef',
                      'send-receivable-reminder',
                      'prepare-payment-package')),
  status text not null default 'planned'
    check (status in ('planned', 'checked', 'awaiting_approval',
                      'approved', 'executing', 'evaluated', 'failed',
                      'blocked', 'rejected', 'needs_reconciliation',
                      'cancelled')),
  subject_type text not null,
  subject_id text not null,
  amount_minor bigint not null check (amount_minor > 0),
  counterparty_nip text,
  counterparty_label text,
  confidence double precision not null default 1
    check (confidence >= 0 and confidence <= 1),
  plan jsonb not null,
  evidence jsonb not null default '[]'::jsonb,
  simulation jsonb,
  guardian jsonb,
  approval jsonb,
  package_hash text,
  execution_token_hash text,
  token_expires_at timestamptz,
  token_used_at timestamptz,
  idempotency_key text not null,
  dedupe_key text not null,
  result jsonb,
  evaluation jsonb,
  error text,
  attempts int not null default 0 check (attempts >= 0),
  created_by_kind text not null default 'human'
    check (created_by_kind in ('human', 'agent')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, idempotency_key)
);
-- One active operation per subject: a second plan for the same proposal
-- or invoice cannot race the first into execution.
create unique index pcafe_operations_active_dedupe_unique
  on pcafe_operations (organization_id, dedupe_key)
  where status in ('planned', 'checked', 'awaiting_approval', 'approved',
                   'executing', 'needs_reconciliation');
create index pcafe_operations_organization_status_idx
  on pcafe_operations (organization_id, status, created_at desc);
create index pcafe_operations_mandate_idx
  on pcafe_operations (mandate_id, created_at desc);

create table mandate_usage (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  mandate_id uuid not null references mandates(id),
  operation_id uuid not null unique references pcafe_operations(id),
  period char(7) not null,
  amount_minor bigint not null check (amount_minor > 0),
  status text not null default 'reserved'
    check (status in ('reserved', 'consumed', 'released')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index mandate_usage_mandate_period_idx
  on mandate_usage (mandate_id, period, status);

-- A prepared transfer proposal for a human. There is deliberately no
-- executed state and no bank API reference: SALDO never moves money.
create table payment_packages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  operation_id uuid not null unique references pcafe_operations(id),
  recipient_name text not null,
  recipient_nip text,
  iban_encrypted text not null,
  iban_masked text not null,
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null default 'PLN' check (currency = 'PLN'),
  title text not null,
  due_date date,
  status text not null default 'prepared'
    check (status in ('prepared', 'accepted_by_human', 'rejected',
                      'expired')),
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payment_packages_organization_status_idx
  on payment_packages (organization_id, status, created_at desc);

-- OPERATOR executes approved PCAFE operations with a valid token; the
-- task kind joins the allow-list, mandate-only kinds stay rejected.
alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute'));
alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute'));

-- PCAFE outcomes feed collective learning like every verified outcome.
alter table agent_experiences drop constraint agent_experiences_kind_check;
alter table agent_experiences add constraint agent_experiences_kind_check
  check (kind in ('finding_outcome', 'forecast_outcome', 'match_outcome',
                  'extraction_correction', 'tax_outcome',
                  'posting_outcome', 'strategy_outcome',
                  'operator_outcome', 'learning_outcome',
                  'pcafe_outcome'));

-- A suspended mandate / failed evaluation is an alertable event.
alter table alert_events drop constraint alert_events_kind_check;
alter table alert_events add constraint alert_events_kind_check
  check (kind in ('job-failed', 'backup-stale', 'health-degraded',
                  'operator-dead-letter', 'test', 'autonomy-suspended'));
