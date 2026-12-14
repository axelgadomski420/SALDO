-- Rozbudowane połączenia bankowe i wzmocnione samouczenie.
-- See docs/BANKING_LEARNING.md.
--
-- Banking: second AIS provider (Kontomatik) next to Salt Edge, provider
-- choice per connection, consent lifecycle with expiry alerts, OPERATOR
-- sync schedule, provider webhooks, cross-source transaction dedupe,
-- balance provenance, foreign-currency accounts, explicit learned
-- categorisation rules (deletable, shadow-testable). BANKING becomes
-- the 15th agent of the collective. High-confidence match confirmation
-- becomes a mandate action (confirm-bank-match) — payments stay
-- outside SALDO without a licence.
--
-- Learning: six feedback loops (categorisation, matching, extraction,
-- forecast, collections, offers), rule proposals with an evidence
-- threshold and shadow comparison, human approval. Learning never
-- changes tax rules, permissions or code.

-- Connections: consent lifecycle + sync schedule.
alter table bank_connections
  add column consent_granted_at timestamptz,
  add column consent_expires_estimated boolean not null default false,
  add column sync_interval_hours int not null default 24
    check (sync_interval_hours between 6 and 168),
  add column next_sync_at timestamptz,
  add column sync_failures int not null default 0 check (sync_failures >= 0),
  add column last_sync_status text
    check (last_sync_status is null or last_sync_status in ('ok', 'error'));
alter table bank_connections drop constraint if exists bank_connections_status_check;
alter table bank_connections add constraint bank_connections_status_check
  check (status in ('pending', 'active', 'expired', 'error', 'revoked'));
create index bank_connections_due_sync_idx
  on bank_connections (status, next_sync_at)
  where status = 'active';

-- Accounts: balance provenance (value + date + source) and currency flag.
alter table bank_accounts
  add column balance_source text,
  add column is_foreign_currency boolean not null default false,
  add column last_transaction_at date;
update bank_accounts set is_foreign_currency = (currency <> 'PLN');

-- Explicit learned categorisation rules. A rule is data the owner can
-- list, shadow-test and delete — never model weights. Statutory
-- built-in categories (ZUS, tax office) always win over a rule.
create table bank_category_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  match_kind text not null
    check (match_kind in ('counterparty_name', 'title_contains',
                          'counterparty_account')),
  match_value text not null,
  display_value text not null,
  category text not null
    check (category in ('zus', 'tax_office', 'payroll', 'bank_fees',
                        'own_transfer', 'other')),
  status text not null default 'active'
    check (status in ('active', 'shadow', 'disabled')),
  origin text not null default 'user-correction'
    check (origin in ('user-correction', 'learning-proposal', 'manual')),
  evidence_count int not null default 1 check (evidence_count >= 0),
  hit_count int not null default 0 check (hit_count >= 0),
  shadow_hit_count int not null default 0 check (shadow_hit_count >= 0),
  shadow_agree_count int not null default 0 check (shadow_agree_count >= 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, match_kind, match_value, category)
);
create index bank_category_rules_org_idx
  on bank_category_rules (organization_id, status);

-- Every human category correction is evidence for learning.
create table bank_category_corrections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  transaction_id uuid not null references bank_transactions(id),
  counterparty_name text,
  title text not null default '',
  from_category text not null,
  to_category text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index bank_category_corrections_org_idx
  on bank_category_corrections (organization_id, created_at desc);

-- Transactions: categorisation provenance + cross-source dedupe.
alter table bank_transactions
  add column category_source text not null default 'builtin'
    check (category_source in ('builtin', 'learned-rule', 'user')),
  add column category_rule_id uuid references bank_category_rules(id)
    on delete set null,
  add column cross_source_hash char(64);
create unique index bank_transactions_account_cross_source_unique
  on bank_transactions (account_id, cross_source_hash)
  where cross_source_hash is not null;

-- Sync runs: every synchronisation attempt with trigger and outcome.
create table bank_sync_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  connection_id uuid not null references bank_connections(id),
  trigger text not null
    check (trigger in ('manual', 'operator', 'webhook', 'consent')),
  status text not null check (status in ('ok', 'error')),
  report jsonb not null default '{}'::jsonb,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index bank_sync_runs_connection_idx
  on bank_sync_runs (connection_id, started_at desc);

-- Provider webhook receipts: idempotent by payload hash, signature
-- verification outcome recorded; unverified payloads are never acted on.
create table bank_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  external_connection_id text,
  organization_id uuid references organizations(id),
  event_type text not null,
  payload_hash char(64) not null,
  signature_valid boolean not null default false,
  status text not null
    check (status in ('processed', 'ignored', 'rejected', 'error')),
  detail text,
  received_at timestamptz not null default now(),
  unique (provider, payload_hash)
);

-- Learning rule proposals: evidence threshold + shadow comparison,
-- human approval; approving a categorisation proposal creates the
-- explicit rule, other loops record an advisory decision only.
create table learning_rule_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  loop text not null
    check (loop in ('categorization', 'matching', 'extraction',
                    'forecast', 'collections', 'offers')),
  dedupe_key text not null,
  title text not null,
  rationale text not null,
  evidence jsonb not null default '{}'::jsonb,
  evidence_count int not null default 0 check (evidence_count >= 0),
  shadow jsonb not null default '{}'::jsonb,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'rejected')),
  category_rule_id uuid references bank_category_rules(id) on delete set null,
  decided_by uuid references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index learning_rule_proposals_open_unique
  on learning_rule_proposals (organization_id, dedupe_key)
  where status = 'proposed';
create index learning_rule_proposals_org_idx
  on learning_rule_proposals (organization_id, status, created_at desc);

-- Fifteenth agent: BANKING. (Also adds the missing 'payroll' to the
-- experiences agent check, a pre-existing omission.)
alter table agent_findings drop constraint if exists agent_findings_agent_id_check;
alter table agent_findings add constraint agent_findings_agent_id_check
  check (agent_id in ('ceo','cfo','future','guardian','tax','accountant','ngo',
    'strategist','red-team','scout','legal','operator','learning','payroll',
    'banking'));
alter table agent_runs drop constraint if exists agent_runs_agent_id_check;
alter table agent_runs add constraint agent_runs_agent_id_check
  check (agent_id in ('ceo','cfo','future','guardian','tax','accountant','ngo',
    'strategist','red-team','scout','legal','operator','learning','payroll',
    'banking'));
alter table agent_experiences drop constraint if exists agent_experiences_agent_id_check;
alter table agent_experiences add constraint agent_experiences_agent_id_check
  check (agent_id in ('cfo', 'future', 'guardian', 'tax', 'accountant', 'ngo',
    'ceo', 'strategist', 'red-team', 'scout', 'legal', 'operator', 'learning',
    'payroll', 'banking'));
alter table agent_experiences drop constraint if exists agent_experiences_kind_check;
alter table agent_experiences add constraint agent_experiences_kind_check
  check (kind in ('finding_outcome', 'forecast_outcome', 'match_outcome',
                  'extraction_correction', 'tax_outcome',
                  'posting_outcome', 'strategy_outcome',
                  'operator_outcome', 'learning_outcome',
                  'pcafe_outcome', 'category_correction',
                  'collection_outcome', 'offer_outcome'));

-- Mandate action: confirm a high-confidence bank match. Reversible,
-- moves no money; payments remain forbidden.
alter table mandates drop constraint if exists mandates_actions_check;
alter table mandates add constraint mandates_actions_check
  check (actions <@ array['post-proposal', 'send-invoice-ksef',
    'send-correction-ksef', 'send-receivable-reminder',
    'prepare-payment-package', 'confirm-bank-match']::text[]
    and cardinality(actions) >= 1);
alter table pcafe_operations drop constraint if exists pcafe_operations_action_check;
alter table pcafe_operations add constraint pcafe_operations_action_check
  check (action in ('post-proposal', 'send-invoice-ksef',
    'send-correction-ksef', 'send-receivable-reminder',
    'prepare-payment-package', 'confirm-bank-match'));

-- OPERATOR: banking-sync (read-only AIS synchronisation schedule).
alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run',
    'banking-sync'));
alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted',
    'pcafe-execute', 'depreciation-monthly',
    'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run',
    'banking-sync'));
