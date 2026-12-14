-- PWA: Web Push subscriptions and the offline queue receipts.
-- See docs/PWA_ACCESSIBILITY.md.
--
-- A push subscription endpoint is a capability URL issued by the
-- browser's push service; together with p256dh/auth it lets SALDO send
-- encrypted notifications to exactly that device. It is stored only
-- with the user's explicit browser consent, deleted on unsubscribe,
-- on 404/410 from the push service, and with the account (cascade).
-- It is never exported in the GDPR package (secret material).
--
-- Offline queue items are the only writes SALDO accepts from an
-- offline device: a note or a document draft title, created in the
-- browser queue and synced later. (user_id, client_mutation_id) is
-- the idempotency key; a replay with different content is a conflict
-- reported to the user, never a silent overwrite. No financial data
-- is ever queued or cached offline.

create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index push_subscriptions_user_idx on push_subscriptions (user_id);

create table offline_queue_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  client_mutation_id text not null,
  kind text not null check (kind in ('note', 'document-draft')),
  body text not null check (char_length(body) between 1 and 2000),
  client_created_at timestamptz not null,
  synced_at timestamptz not null default now(),
  unique (user_id, client_mutation_id)
);
create index offline_queue_items_user_idx
  on offline_queue_items (user_id, synced_at desc);
