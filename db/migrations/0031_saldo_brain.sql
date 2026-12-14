-- Migracja 0031: Etap C MASTER BUILD PROMPT 3.0, SALDO BRAIN.
-- Kolektyw rosnie z 15 do 21 agentow (MEMORY, GOVERNMENT, DOCUMENT,
-- PAYMENT, SUPPLIER, GRANT). Kontrakty agentow sa wersjonowane w kodzie
-- (src/domain/brain.ts) i walidowane przy rejestracji przebiegu;
-- przebieg zapisuje wersje i hash kontraktu. Nabory grantowe sa
-- dodawane recznie z regulaminem; SALDO nie wymysla konkursow.

alter table agent_findings drop constraint if exists agent_findings_agent_id_check;
alter table agent_findings add constraint agent_findings_agent_id_check
  check (agent_id in ('ceo','cfo','future','guardian','tax','accountant','ngo',
    'strategist','red-team','scout','legal','operator','learning',
    'payroll','banking','memory','government','document','payment',
    'supplier','grant'));
alter table agent_runs drop constraint if exists agent_runs_agent_id_check;
alter table agent_runs add constraint agent_runs_agent_id_check
  check (agent_id in ('ceo','cfo','future','guardian','tax','accountant','ngo',
    'strategist','red-team','scout','legal','operator','learning',
    'payroll','banking','memory','government','document','payment',
    'supplier','grant'));
alter table agent_experiences drop constraint if exists agent_experiences_agent_id_check;
alter table agent_experiences add constraint agent_experiences_agent_id_check
  check (agent_id in ('ceo','cfo','future','guardian','tax','accountant','ngo',
    'strategist','red-team','scout','legal','operator','learning',
    'payroll','banking','memory','government','document','payment',
    'supplier','grant'));

alter table agent_runs
  add column if not exists contract_version int,
  add column if not exists contract_hash text;

create table grant_calls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  title text not null,
  grantor text not null,
  deadline date not null,
  status text not null default 'open'
    check (status in ('open', 'applied', 'closed', 'rejected')),
  eligibility_notes text,
  regulation_url text,
  regulation_document_id uuid references documents(id),
  max_amount_minor bigint check (max_amount_minor is null or max_amount_minor >= 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index grant_calls_org_deadline_idx
  on grant_calls (organization_id, status, deadline);

create index if not exists payment_packages_org_recipient_idx
  on payment_packages (organization_id, status, lower(recipient_name), amount_minor);
