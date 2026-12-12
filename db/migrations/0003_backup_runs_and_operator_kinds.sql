-- P0-3/P0-4: backup runs registry + OPERATOR kinds for database backup
-- and storage integrity verification. backup_runs is global (one
-- database), not tenant-scoped; the briefing reads it for the freshness
-- alert. Operator kinds stay an allow-list of safe internal work:
-- backup-database copies the database to the backup target (no client
-- data leaves the operator's own infrastructure), verify-storage is a
-- read-only integrity sample.

create table backup_runs (
  id uuid primary key,
  status text not null default 'running'
    check (status in ('running', 'done', 'failed')),
  trigger text not null,
  target_kind text not null check (target_kind in ('s3', 'local')),
  dump_key text,
  manifest_key text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  sha256 char(64),
  migration_version int,
  encrypted boolean not null default false,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index backup_runs_started_idx on backup_runs (started_at desc);
create index backup_runs_status_finished_idx
  on backup_runs (status, finished_at desc);

alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage'));

alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage'));
