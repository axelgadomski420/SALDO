-- Migracja 0039: naprawy P2 bezpieczenstwa i idempotencji z
-- MASTER_EXCELLENCE_AUDIT (SEC-02, DB-01 composite FK, SEC-05,
-- IDEM-01/02, BILL-02). RLS swiadomie NIE jest wlaczane w tej
-- migracji: aplikacja laczy sie jedna rola wlasciciela i nie ustawia
-- kontekstu organizacji per transakcja, wiec polityki RLS albo
-- zablokowalyby caly ruch, albo (przy roli wlasciciela) bylyby
-- pozorne. Druga linia obrony to composite FK ponizej; plan RLS
-- (osobna rola aplikacji + set local app.organization_id) jest
-- opisany w docs/SECURITY.md.

-- SEC-02 / DB-01: kazdy jednokolumnowy FK miedzy tabelami tenanta
-- (obie maja organization_id) zamieniamy na composite FK
-- (kolumna, organization_id) -> (id, organization_id). Powiazanie
-- rekordu innej organizacji staje sie niemozliwe na poziomie bazy,
-- takze przy bledzie w warstwie aplikacji. Istniejace dane
-- cross-tenant (jesli jakies istnieja) zatrzymaja migracje glosno
-- zamiast zostac po cichu zaakceptowane.
do $$
declare
  fk record;
  idx_name text;
begin
  for fk in
    select
      c.conname as constraint_name,
      child.relname as child_table,
      parent.relname as parent_table,
      child_col.attname as child_column,
      c.confdeltype as delete_action,
      c.confupdtype as update_action
    from pg_constraint c
    join pg_class child on child.oid = c.conrelid
    join pg_class parent on parent.oid = c.confrelid
    join pg_namespace ns on ns.oid = child.relnamespace
    join pg_attribute child_col
      on child_col.attrelid = c.conrelid
     and child_col.attnum = c.conkey[1]
    join pg_attribute parent_col
      on parent_col.attrelid = c.confrelid
     and parent_col.attnum = c.confkey[1]
    where c.contype = 'f'
      and ns.nspname = 'public'
      and array_length(c.conkey, 1) = 1
      and parent_col.attname = 'id'
      and child_col.attname <> 'organization_id'
      and exists (
        select 1 from pg_attribute a
        where a.attrelid = c.conrelid
          and a.attname = 'organization_id' and not a.attisdropped
      )
      and exists (
        select 1 from pg_attribute a
        where a.attrelid = c.confrelid
          and a.attname = 'organization_id' and not a.attisdropped
      )
  loop
    idx_name := left(fk.parent_table || '_id_org_unique', 63);
    execute format(
      'create unique index if not exists %I on %I (id, organization_id)',
      idx_name, fk.parent_table
    );
    execute format(
      'alter table %I drop constraint %I',
      fk.child_table, fk.constraint_name
    );
    execute format(
      'alter table %I add constraint %I foreign key (%I, organization_id) '
      || 'references %I (id, organization_id) on delete %s on update %s',
      fk.child_table,
      fk.constraint_name,
      fk.child_column,
      fk.parent_table,
      case fk.delete_action
        when 'c' then 'cascade'
        when 'n' then 'set null'
        when 'd' then 'set default'
        when 'r' then 'restrict'
        else 'no action'
      end,
      case fk.update_action
        when 'c' then 'cascade'
        when 'n' then 'set null'
        when 'd' then 'set default'
        when 'r' then 'restrict'
        else 'no action'
      end
    );
  end loop;
end $$;

-- SEC-05: rozproszony rate limiting oparty o baze (wspolny dla
-- wszystkich instancji aplikacji). Klucz jest hashem SHA-256, wiec
-- tabela nie przechowuje adresow IP ani e-maili wprost.
create table rate_limit_windows (
  key_hash char(64) primary key,
  window_start timestamptz not null,
  hit_count int not null default 0 check (hit_count >= 0),
  expires_at timestamptz not null
);
create index rate_limit_windows_expires_idx
  on rate_limit_windows (expires_at);

-- IDEM-01: claim-first idempotencja mutacji krytycznych warstwy
-- sesyjnej (faktury, szkice mailbox). Wiersz powstaje PRZED
-- wykonaniem; rownolegle powtorzenie widzi in_progress, powtorzenie
-- po zakonczeniu odtwarza zapisana odpowiedz, a inny payload pod
-- tym samym kluczem to konflikt 409.
create table mutation_idempotency (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid not null references users(id),
  scope text not null,
  idempotency_key text not null,
  request_hash char(64) not null,
  status text not null default 'in_progress'
    check (status in ('in_progress', 'completed')),
  response_status int,
  response_body jsonb,
  claimed_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (organization_id, user_id, scope, idempotency_key)
);
create index mutation_idempotency_claimed_idx
  on mutation_idempotency (claimed_at);

-- IDEM-01 (public API): te same claimy dla api_idempotency.
alter table api_idempotency
  add column status text not null default 'completed'
    check (status in ('in_progress', 'completed')),
  add column claimed_at timestamptz not null default now(),
  alter column response_status drop not null,
  alter column response_body drop not null;

-- IDEM-02: atomowy claim wysylki mailbox. Status 'sending' jest
-- zajmowany jednym UPDATE ... WHERE status in ('prepared','draft'),
-- wiec rownolegle dispatch nie wysle pisma drugi raz.
alter table mailbox_messages
  drop constraint if exists mailbox_messages_status_check;
alter table mailbox_messages
  add constraint mailbox_messages_status_check
  check (status in ('draft', 'prepared', 'sending', 'sent',
                    'delivered', 'received', 'failed', 'manual_sent')),
  add column claimed_at timestamptz;
alter table send_operations
  drop constraint if exists send_operations_status_check;
alter table send_operations
  add constraint send_operations_status_check
  check (status in ('prepared', 'sending', 'sent', 'delivered',
                    'failed', 'manual_confirmed',
                    'blocked_no_integration'));

-- IDEM-01 (SMS): claim wiersza SMS przed wywolaniem dostawcy.
alter table sms_messages
  add column idempotency_key text;
create unique index sms_messages_org_idempotency_unique
  on sms_messages (organization_id, idempotency_key)
  where idempotency_key is not null;

-- BILL-02: watermark zdarzen Stripe per obiekt. Starsze zdarzenie
-- dostarczone po nowszym (out-of-order) nie cofa stanu subskrypcji
-- ani faktury billingowej.
alter table subscriptions
  add column last_stripe_event_at timestamptz;
alter table billing_invoices
  add column last_stripe_event_at timestamptz;
