-- Migracja 0025: MASTER AUDIT & TRANSFORMATION, fundament Etapu C.
-- Osoba prywatna jako rodzaj konta, cennik brutto 2026-12-14
-- (osoba 149 zl brutto, spolka z o.o. 499 zl brutto; JDG/NGO bez
-- zmiany do decyzji wlasciciela), system spraw (cases) z terminami
-- typowanymi, SALDO MAILBOX z rejestrem operacji wysylki oraz
-- ALERT ENGINE terminow spraw. Zasada: zadnych fikcyjnych
-- potwierdzen — status wysylki/doreczenia tylko z rzeczywistego
-- zdarzenia (SMTP messageId, reczne potwierdzenie uzytkownika z
-- dowodem, przyszla integracja z umowa). Termin przewidywany przez
-- system nigdy nie jest terminem ustawowym.

-- Nowy rodzaj konta i reżim podatkowy osoby prywatnej. ALTER TYPE
-- ADD VALUE nie moze byc uzyte w tej samej transakcji co uzycie
-- nowej wartosci; migracja tylko dodaje wartosci i tabele tekstowe.
alter type organization_kind add value if not exists 'personal';
alter type tax_regime add value if not exists 'none';

-- Subskrypcje: plan osoby prywatnej, podstawa ceny i wersja cennika.
-- Historyczne snapshoty cen zostaja nietkniete.
alter table subscriptions drop constraint if exists subscriptions_plan_kind_check;
alter table subscriptions add constraint subscriptions_plan_kind_check
  check (plan_kind in ('personal', 'jdg', 'company', 'ngo'));
alter table subscriptions drop constraint if exists subscriptions_plan_id_check;
alter table subscriptions add constraint subscriptions_plan_id_check
  check (plan_id in ('personal-pro', 'jdg-pro', 'spolka-pro', 'ngo-pro'));
alter table subscriptions
  add column price_basis text not null default 'net'
    check (price_basis in ('gross', 'net')),
  add column price_version text not null default 'legacy-net';

-- Sprawy: jedna sprawa = jeden cel uzytkownika prowadzony do konca.
create table cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  number text not null,
  title text not null,
  category text not null
    check (category in ('taxes', 'zus', 'administration', 'consumer',
                        'housing', 'family', 'company', 'other')),
  institution text,
  institution_kind text
    check (institution_kind is null or institution_kind in
      ('tax-office', 'zus', 'municipality', 'court', 'bank',
       'insurer', 'telecom', 'energy', 'employer', 'other')),
  status text not null default 'new'
    check (status in ('new', 'in_progress', 'waiting_user',
                      'waiting_institution', 'completed', 'rejected',
                      'escalated', 'paused')),
  priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high', 'critical')),
  summary text,
  -- Klasyfikacja dokumentu zrodlowego (deterministyczna) z dowodami.
  classification jsonb not null default '{}'::jsonb,
  source_document_id uuid references documents(id),
  automation_paused boolean not null default false,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (organization_id, number)
);
create index cases_org_status_idx on cases (organization_id, status, updated_at desc);

-- Terminy spraw z jawnym typem. 'predicted' to szacunek systemu i
-- wymaga potwierdzenia; nigdy nie jest prezentowany jako ustawowy.
create table case_deadlines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  title text not null,
  due_date date not null,
  kind text not null
    check (kind in ('statutory', 'official', 'contractual', 'internal',
                    'predicted')),
  confirmed boolean not null default false,
  source text,
  status text not null default 'open'
    check (status in ('open', 'done', 'missed', 'cancelled')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index case_deadlines_org_due_idx
  on case_deadlines (organization_id, status, due_date);
create index case_deadlines_case_idx on case_deadlines (case_id, due_date);

-- Plan dzialan sprawy: kroki/zadania prowadzace do zakonczenia.
create table case_steps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  title text not null,
  detail text,
  status text not null default 'pending'
    check (status in ('pending', 'in_progress', 'done', 'blocked',
                      'skipped')),
  sort_order int not null default 0,
  due_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index case_steps_case_idx on case_steps (case_id, sort_order, created_at);

-- Historia decyzji i zdarzen sprawy (append-only w aplikacji).
create table case_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  actor text not null,
  kind text not null
    check (kind in ('created', 'classified', 'status', 'decision',
                    'deadline', 'step', 'document', 'message',
                    'escalation', 'automation', 'note')),
  title text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index case_events_case_idx on case_events (case_id, created_at);

create table case_documents (
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  document_id uuid not null references documents(id),
  role text not null default 'attachment'
    check (role in ('source', 'attachment', 'draft', 'evidence')),
  created_at timestamptz not null default now(),
  primary key (case_id, document_id, role)
);
create index case_documents_org_idx on case_documents (organization_id, case_id);

-- SALDO MAILBOX: centralna skrzynka korespondencji. Kanaly
-- e-doreczen i poczty istnieja jako uczciwe statusy przygotowania;
-- wysylka tymi kanalami wymaga umowy/integracji (docs/MASTER_AUDIT.md)
-- i do tego czasu konczy sie przygotowanym dokumentem oraz oficjalna
-- sciezka reczna, nigdy udawanym nadaniem.
create table mailbox_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid references cases(id),
  direction text not null check (direction in ('in', 'out')),
  channel text not null
    check (channel in ('email', 'e-delivery', 'post', 'manual')),
  sender text,
  recipient text,
  subject text not null,
  body text not null default '',
  status text not null default 'draft'
    check (status in ('draft', 'prepared', 'sent', 'delivered',
                      'received', 'failed', 'manual_sent')),
  external_id text,
  document_id uuid references documents(id),
  document_hash char(64),
  evidence_note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  received_at timestamptz
);
create index mailbox_org_idx
  on mailbox_messages (organization_id, created_at desc);
create index mailbox_case_idx on mailbox_messages (case_id, created_at);

-- Rejestr operacji wysylki (master prompt): kazda wysylka ma id,
-- uzytkownika, organizacje, adresata, hash dokumentu, date, kanal,
-- status, identyfikator zewnetrzny i potwierdzenie, jesli zwrocone.
create table send_operations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid references users(id),
  mailbox_message_id uuid references mailbox_messages(id),
  case_id uuid references cases(id),
  recipient text not null,
  document_hash char(64),
  channel text not null
    check (channel in ('email', 'e-delivery', 'post', 'manual')),
  status text not null default 'prepared'
    check (status in ('prepared', 'sent', 'delivered', 'failed',
                      'manual_confirmed', 'blocked_no_integration')),
  external_id text,
  confirmation text,
  error text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index send_operations_org_idx
  on send_operations (organization_id, created_at desc);

-- ALERT ENGINE: alerty terminow spraw istniejacymi kanalami
-- (in-app zawsze, email SMTP i push PWA gdy skonfigurowane).
-- Brak konfiguracji kanalu to jawny status, nie udana dostawa.
create table case_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  deadline_id uuid not null references case_deadlines(id),
  channel text not null check (channel in ('in_app', 'email', 'push')),
  level text not null
    check (level in ('reminder', 'due_soon', 'overdue', 'escalation')),
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'failed',
                      'skipped_not_configured')),
  detail text,
  scheduled_for date not null,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (deadline_id, channel, level, scheduled_for)
);
create index case_alerts_org_idx
  on case_alerts (organization_id, status, scheduled_for);
