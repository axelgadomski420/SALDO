-- SALDO RODO: rejestr żądań osoby, której dane dotyczą (art. 12 RODO).
-- Każde prawo (dostęp, sprostowanie, usunięcie, ograniczenie,
-- przenoszenie, sprzeciw, wycofanie zgody) ma składalne żądanie ze
-- statusem i terminem odpowiedzi 30 dni od wpływu (due_at liczony w
-- domenie, tu zapisywany jako fakt). Wcześniej ograniczenie, sprzeciw
-- i wycofanie zgody istniały wyłącznie jako opis w centrum prywatności.

create table privacy_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  organization_id uuid references organizations(id) on delete cascade,
  type text not null
    check (type in ('access', 'rectification', 'erasure', 'restriction',
                    'portability', 'objection', 'consent_withdrawal')),
  status text not null default 'submitted'
    check (status in ('submitted', 'in_progress', 'completed', 'rejected')),
  note text,
  resolution_note text,
  due_at timestamptz not null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index privacy_requests_user_idx
  on privacy_requests (user_id, created_at desc);
create index privacy_requests_status_idx
  on privacy_requests (status, due_at);
