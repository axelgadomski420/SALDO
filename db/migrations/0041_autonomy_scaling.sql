-- SALDO AUTONOMY SCALING (wykrywanie sygnalow, delegowane wykonanie
-- w ramach mandatu, priorytety kolejki OPERATORA, indeksy pod skale).
-- Kwoty w groszach (integer minor units). Ceny bez zmian.
--
-- Composite FK tenanta (jak w 0039/0040): nowa tabela detection_events
-- ma FK tylko do organizations, wiec deklaruje wprost
-- unique (id, organization_id), zeby przyszle tabele mogly odwolywac
-- sie do niej composite FK (kolumna, organization_id) ->
-- (id, organization_id) bez kolejnej migracji porzadkujacej.
--
-- Delegowane wykonanie (auto_execute) dotyczy wylacznie akcji z listy
-- SAFE_DELEGATED_ACTIONS w src/domain/autonomy-scaling.ts
-- (post-proposal, confirm-bank-match, prepare-payment-package);
-- domyslne false oznacza, ze istniejace mandaty zachowuja dotychczasowe
-- zachowanie (akceptacja czlowieka przy kazdej operacji).

-- Limity dzienne mandatu: kwotowy i liczby wykonan delegowanych.
-- Null = brak limitu dziennego (obowiazuja single/monthly jak dotad).
alter table mandates
  add column daily_limit_minor bigint
    constraint mandates_daily_limit_positive_check
    check (daily_limit_minor is null or daily_limit_minor > 0),
  add column daily_execution_limit integer
    constraint mandates_daily_execution_limit_check
    check (daily_execution_limit is null
           or daily_execution_limit between 1 and 1000),
  add column auto_execute boolean not null default false,
  add constraint mandates_daily_limit_gte_single_check
    check (daily_limit_minor is null
           or daily_limit_minor >= single_limit_minor);

-- Priorytet kolejki OPERATORA 0-100 (wyzszy = wczesniej); mapowanie
-- rodzajow jak priorityForOperatorKind w domenie. Istniejace zadania
-- dostaja priorytet wg kind, nieznane rodzaje 10.
alter table operator_tasks
  add column priority integer not null default 0
    constraint operator_tasks_priority_check
    check (priority between 0 and 100);

update operator_tasks
set priority = case kind
  when 'pcafe-execute' then 90
  when 'case-alerts' then 80
  when 'collections-run' then 70
  when 'refresh-findings' then 60
  when 'internal-reminders' then 60
  when 'banking-sync' then 50
  when 'ksef-sync' then 50
  when 'generate-briefing' then 40
  when 'generate-posting-proposals' then 30
  when 'depreciation-monthly' then 30
  when 'ecommerce-sync' then 30
  when 'ecommerce-stock-sync' then 30
  when 'backup-database' then 30
  when 'monthly-report' then 20
  when 'evaluate-forecasts' then 20
  when 'ceo-cycle' then 20
  when 'learning-review' then 20
  when 'verify-storage' then 20
  when 'export-data' then 20
  when 'refresh-fx' then 10
  when 'purge-deleted' then 10
  else 10
end;

-- Zdarzenia wykrywania: jeden wiersz na (organizacja, dedupe_key), zeby
-- ten sam sygnal (termin, umowa, kadencja, luka, anomalia) nie generowal
-- powtarzalnych powiadomien. Status suppressed wymaga powodu w warstwie
-- aplikacji (suppressed_reason), resolved zamyka sygnal po ustapieniu
-- przyczyny; notifications_created liczy utworzone powiadomienia.
create table detection_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in (
    'deadline', 'contract-expiry', 'term-expiry', 'anomaly',
    'liquidity-gap', 'approval', 'finding')),
  dedupe_key text not null,
  priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high', 'critical')),
  title text not null,
  body text not null default '',
  href text not null default '',
  evidence jsonb not null default '[]'::jsonb,
  status text not null default 'detected'
    check (status in ('detected', 'notified', 'suppressed', 'resolved')),
  suppressed_reason text,
  notifications_created integer not null default 0
    check (notifications_created >= 0),
  detected_at timestamptz not null default now(),
  notified_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, dedupe_key),
  unique (id, organization_id)
);
create index detection_events_org_idx
  on detection_events (organization_id, status, detected_at desc);

-- Indeksy pod skale: kolejka wg priorytetu, ustalenia wg wagi,
-- wygasanie umow i kadencji, operacje PCAFE wg mandatu.
-- Uwaga: contracts_org_status_idx (0033) i governance_members_org_idx
-- (0038) pokrywaja te same kolumny co contracts_expiry_idx i
-- governance_members_term_idx; "if not exists" chroni przed kolizja
-- nazw, a integrator moze pominac duplikaty kolumnowe.
create index if not exists operator_tasks_priority_idx
  on operator_tasks (status, priority desc, scheduled_for)
  where status = 'queued';
create index if not exists agent_findings_org_sev_idx
  on agent_findings (organization_id, status, severity, created_at desc);
create index if not exists contracts_expiry_idx
  on contracts (organization_id, status, end_date);
create index if not exists governance_members_term_idx
  on governance_members (organization_id, status, term_end);
create index if not exists pcafe_operations_mandate_status_idx
  on pcafe_operations (mandate_id, status, created_at desc);
-- notifications: indeks dedupe istnieje z 0030 jako
-- notifications_dedupe_idx (organization_id, user_id, dedupe_key,
-- created_at desc) — celowo nie duplikujemy.

-- case-alerts istnieje w domenie OPERATORA od spraw obywatela, ale nie
-- bylo w constraintach kind; bez tego insert zadania alertow terminow
-- padal na check. Domykamy liste do OPERATOR_TASK_KINDS.
alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run',
    'banking-sync', 'case-alerts'));
alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run',
    'banking-sync', 'case-alerts'));
