-- Migracja 0059: PROGRAM PRODUKCYJNY (etap kodowy) + STEROWANIE
-- PRZEZ CZAT/CORE (docs/PRODUCTION_PROGRAM.md).
--
-- Zasady twarde:
--  - rejestr sporów Stripe (chargebacków) jest rejestrem PLATFORMY:
--    spór dotyczy obciążenia subskrypcji SALDO, więc właścicielem
--    procedury jest operator SALDO (panel admina), nie klient;
--    organization_id jest wypełniane tylko, gdy da się je ustalić
--    z danych zdarzenia — nigdy zgadywane;
--  - termin dowodowy sporu pochodzi ze Stripe (evidence_details.due_by)
--    i jest typowany rodzajem 'official' (termin urzędowy wyznaczony
--    przez Stripe/bank) — nigdy 'statutory' ani 'predicted';
--  - transfer własności organizacji wymaga akceptacji OBU stron:
--    właściciel inicjuje, wskazana osoba akceptuje własnym kontem;
--    w bazie trzymamy wyłącznie skrót SHA-256 tokenu akceptacji;
--    zamiana ról jest atomowa i zawsze zostawia dokładnie jednego
--    właściciela (dotychczasowy właściciel przechodzi na admina);
--  - rozmowa czatu jest zapisywana per użytkownik i organizacja;
--    polecenie czatu NIGDY nie wykonuje akcji: wynikiem jest co
--    najwyżej propozycja w kolejce akceptacji albo odpowiedź
--    informacyjna z danych SALDO (kind wiadomości to rozróżnia).

create table billing_disputes (
  id uuid primary key default gen_random_uuid(),
  stripe_dispute_id text not null unique,
  stripe_charge_id text,
  stripe_payment_intent_id text,
  organization_id uuid references organizations(id),
  amount_minor bigint,
  currency text not null default 'pln',
  reason text,
  stripe_status text not null,
  evidence_due_by timestamptz,
  evidence_due_date date,
  deadline_kind text not null default 'official'
    check (deadline_kind in ('statutory', 'official', 'contractual',
                             'internal', 'predicted')),
  internal_status text not null default 'new'
    check (internal_status in ('new', 'in_preparation',
                               'evidence_submitted', 'closed')),
  outcome text check (outcome in ('won', 'lost')),
  note text,
  last_event_type text,
  last_event_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index billing_disputes_status_idx
  on billing_disputes (internal_status, evidence_due_date);

create table billing_dispute_steps (
  id uuid primary key default gen_random_uuid(),
  dispute_id uuid not null references billing_disputes(id) on delete cascade,
  step_key text not null,
  title text not null,
  sort_order int not null,
  done boolean not null default false,
  done_by uuid references users(id),
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (dispute_id, step_key)
);
create index billing_dispute_steps_dispute_idx
  on billing_dispute_steps (dispute_id, sort_order);

create table organization_ownership_transfers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  from_user_id uuid not null references users(id),
  to_user_id uuid references users(id),
  to_email text not null,
  token_hash text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected',
                      'cancelled', 'expired')),
  expires_at timestamptz not null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ownership_transfers_org_idx
  on organization_ownership_transfers (organization_id, status, created_at desc);
create index ownership_transfers_email_idx
  on organization_ownership_transfers (to_email, status);

create table chat_conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  title text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chat_conversations_user_idx
  on chat_conversations (organization_id, user_id, updated_at desc);

create table chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references chat_conversations(id) on delete cascade,
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  role text not null check (role in ('user', 'assistant')),
  kind text not null default 'text'
    check (kind in ('text', 'answer', 'proposal', 'status', 'clarification')),
  body text not null,
  payload jsonb not null default '{}'::jsonb,
  brain_task_id uuid references core_brain_tasks(id),
  created_at timestamptz not null default now()
);
create index chat_messages_conversation_idx
  on chat_messages (conversation_id, created_at asc);
