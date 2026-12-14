-- 0047: Uzupełnienie braków kodowych z audytu produkcyjnego
-- (docs/PRODUCTION_GAPS_AUDIT.md): rezerwacje budżetu AI (F-03),
-- status skanowania AV dokumentów (SEC-06), przebiegi retencji,
-- rejestr naruszeń RODO (72 h), raporty wartości tygodniowej.

-- F-03: rezerwacja kosztu AI PRZED wywołaniem dostawcy. Rezerwacja
-- zajmuje budżet na czas wywołania (TTL), potem jest rozliczana
-- faktycznym kosztem albo zwalniana; wygasłe rezerwacje nie blokują
-- budżetu. Dzięki temu równoległe wywołania nie przekroczą limitu.
create table ai_budget_reservations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  estimated_cost_micro_usd bigint not null check (estimated_cost_micro_usd >= 0),
  actual_cost_micro_usd bigint,
  status text not null default 'reserved'
    check (status in ('reserved', 'settled', 'released', 'expired')),
  expires_at timestamptz not null,
  settled_at timestamptz,
  created_at timestamptz not null default now()
);
create index ai_budget_reservations_active_idx
  on ai_budget_reservations (organization_id, status, expires_at);

-- SEC-06: wynik skanowania antywirusowego dokumentu. Brak
-- skonfigurowanego skanera = status 'not_configured' (jawny, nigdy
-- 'clean'); zainfekowany plik dostaje status dokumentu 'rejected'
-- (kwarantanna: bajty nie trafiają do dalszego przetwarzania).
alter table documents
  add column av_scan_status text not null default 'not_configured'
    check (av_scan_status in
      ('not_configured', 'pending', 'clean', 'infected', 'error', 'accepted_unscanned')),
  add column av_scanned_at timestamptz,
  add column av_engine text,
  add column av_detail text;

-- Retencja w praktyce: przebieg joba czyszczącego (dry-run albo
-- wykonanie) z podsumowaniem per kategoria. Kategorie objęte aktywnym
-- legal hold nigdy nie są czyszczone — hold wygrywa zawsze.
create table retention_runs (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('dry_run', 'execute')),
  initiated_by uuid references users(id) on delete set null,
  trigger text not null default 'manual'
    check (trigger in ('manual', 'scheduler')),
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Rejestr naruszeń ochrony danych (RODO art. 33): incydent ze statusem
-- oceny ryzyka i terminem 72 h od wykrycia. SALDO liczy termin
-- i oznacza przekroczenia; zgłoszenie do UODO pozostaje decyzją
-- i działaniem właściciela/administratora (brak wysyłki z systemu).
create table gdpr_breach_incidents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  title text not null,
  description text not null default '',
  detected_at timestamptz not null default now(),
  deadline_at timestamptz not null,
  status text not null default 'detected'
    check (status in ('detected', 'assessing', 'notified', 'no_notification_needed', 'closed')),
  risk_level text not null default 'unknown'
    check (risk_level in ('unknown', 'low', 'high')),
  data_categories text not null default '',
  subjects_count integer,
  reported_by uuid references users(id) on delete set null,
  resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index gdpr_breach_incidents_org_idx
  on gdpr_breach_incidents (organization_id, detected_at desc);

-- Tygodniowy raport wartości SALDO dla właściciela organizacji:
-- jeden raport na organizację i tydzień ISO, generowany z prawdziwych
-- danych (zadania, ustalenia, dokumenty, terminy), kanał: powiadomienie
-- + ten rekord jako dowód wygenerowania.
create table weekly_value_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  week_start date not null,
  summary jsonb not null,
  created_at timestamptz not null default now(),
  unique (organization_id, week_start)
);
