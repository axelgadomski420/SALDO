-- P0-12 unified scheduler + P0-7 monitoring remainder.
-- job_runs is the slot idempotency record: (job_id, slot_at) unique, so
-- two dispatchers racing the same slot can never both execute it.
-- alert_events persists alert delivery for dedupe/cooldown and audit;
-- payloads carry identifiers and outcomes only, never client data.

create table job_runs (
  id uuid primary key default gen_random_uuid(),
  job_id text not null,
  slot_at timestamptz not null,
  status text not null
    check (status in ('running', 'done', 'failed', 'skipped')),
  -- How the slot was reached: on-time dispatch, late catch-up, manual
  -- admin trigger, or a skipped missed slot.
  trigger text not null default 'dispatch'
    check (trigger in ('dispatch', 'catch-up', 'manual', 'skipped')),
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms int check (duration_ms is null or duration_ms >= 0),
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  unique (job_id, slot_at)
);
create index job_runs_job_started_idx on job_runs (job_id, created_at desc);
create index job_runs_status_idx on job_runs (status, created_at desc);

create table alert_events (
  id uuid primary key default gen_random_uuid(),
  kind text not null
    check (kind in ('job-failed', 'backup-stale', 'health-degraded',
                    'operator-dead-letter', 'test')),
  dedupe_key text not null,
  severity text not null check (severity in ('warning', 'critical')),
  title text not null,
  detail text not null,
  -- Delivery outcome per channel: sent / failed / not_configured /
  -- suppressed (cooldown). Honest statuses, never pretend delivery.
  channels jsonb not null default '{}'::jsonb,
  suppressed boolean not null default false,
  created_at timestamptz not null default now()
);
create index alert_events_dedupe_idx
  on alert_events (dedupe_key, created_at desc);
create index alert_events_created_idx on alert_events (created_at desc);
