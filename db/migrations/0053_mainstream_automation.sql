-- Migracja 0053: pakiet automatyzacji klasy mainstream
-- (docs/MAINSTREAM_AUTOMATION.md).
--
-- Zasada pakietu: automatyzacja PRZYGOTOWUJE i PROPONUJE, człowiek
-- akceptuje skutki prawne i finansowe (PCAFE). SALDO nie składa
-- wniosków do S24 ani urzędów (S24 nie ma API do składania wniosków),
-- nie tworzy organizacji z powietrza (propozycja przejęcia powstaje
-- wyłącznie z odpowiedzi prawdziwych rejestrów: otwarte API KRS MS,
-- GUS BIR, biała lista VAT MF, CEIDG za tokenem) i nie zgaduje zmian
-- u kontrahentów (alert tylko z diffu dwóch prawdziwych odpisów).

-- 1. Przejęcie firmy jednym numerem: propozycja PRZED powstaniem
-- organizacji (dlatego klucz to użytkownik, nie organizacja).
create table automation_takeovers (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references users(id),
  lookup_kind text not null check (lookup_kind in ('nip', 'krs')),
  lookup_value text not null,
  status text not null default 'draft'
    check (status in ('draft', 'accepted', 'rejected', 'failed')),
  error text,
  -- Proponowane dane organizacji zbudowane wyłącznie z rejestrów.
  proposed jsonb not null default '{}'::jsonb,
  -- Wynik każdego źródła: status, requestId/dowód, data pobrania.
  sources jsonb not null default '[]'::jsonb,
  accepted_organization_id uuid references organizations(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index automation_takeovers_user_idx
  on automation_takeovers (created_by, created_at desc);

-- 2. Salda otwarcia: zestaw linii Wn/Ma zapisywany jako bilans
-- otwarcia dopiero po walidacji sum (co do grosza) i akceptacji;
-- zaksięgowanie tworzy wpis dziennika z dowodem (Evidence ID).
create table opening_balance_sets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  as_of_date date not null,
  period char(7) not null,
  status text not null default 'draft'
    check (status in ('draft', 'posted')),
  evidence_document_id uuid references documents(id),
  journal_entry_id uuid references journal_entries(id),
  total_debit_minor bigint not null default 0,
  total_credit_minor bigint not null default 0,
  created_by uuid references users(id),
  posted_by uuid references users(id),
  posted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index opening_balance_sets_org_idx
  on opening_balance_sets (organization_id, created_at desc);

create table opening_balance_lines (
  id uuid primary key default gen_random_uuid(),
  set_id uuid not null references opening_balance_sets(id) on delete cascade,
  organization_id uuid not null,
  account_code text not null,
  side text not null check (side in ('debit', 'credit')),
  amount_minor bigint not null check (amount_minor > 0),
  label text,
  foreign key (organization_id, account_code)
    references accounts (organization_id, code)
);
create index opening_balance_lines_set_idx
  on opening_balance_lines (set_id);

-- 3. Kreator nowej spółki „S24-ready”: dane pod wzorzec, projekt umowy
-- jako dokument przygotowawczy i checklista złożenia. Status
-- 'filed_manually' ustawia wyłącznie człowiek po faktycznym złożeniu
-- w S24 — SALDO niczego nie składa.
create table company_formations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid references cases(id),
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'filed_manually', 'abandoned')),
  data jsonb not null default '{}'::jsonb,
  articles_draft text,
  checklist jsonb not null default '[]'::jsonb,
  filed_note text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index company_formations_org_idx
  on company_formations (organization_id, created_at desc);

-- 4. Monitoring zmian KRS kontrahentów: snapshot z prawdziwego odpisu
-- i alert wyłącznie z diffu kolejnego odpisu.
create table counterparty_watches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid not null references counterparties(id),
  krs text not null,
  snapshot jsonb not null default '{}'::jsonb,
  last_checked_at timestamptz,
  last_error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, counterparty_id)
);
create index counterparty_watches_org_idx
  on counterparty_watches (organization_id);

create table counterparty_change_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  watch_id uuid not null references counterparty_watches(id),
  counterparty_id uuid not null references counterparties(id),
  changes jsonb not null default '[]'::jsonb,
  source text not null default 'krs',
  status text not null default 'open'
    check (status in ('open', 'acknowledged')),
  created_at timestamptz not null default now()
);
create index counterparty_change_alerts_org_idx
  on counterparty_change_alerts (organization_id, status, created_at desc);

-- 5. Cykliczna re-weryfikacja rejestrów (biała lista / CEIDG / VIES):
-- przebieg miesięczny z wynikami per kontrahent i liczbą alertów.
create table reverification_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period char(7) not null,
  trigger text not null default 'manual'
    check (trigger in ('manual', 'scheduler')),
  results jsonb not null default '[]'::jsonb,
  alerts_count int not null default 0,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index reverification_runs_org_idx
  on reverification_runs (organization_id, period desc);

-- 6. Ściganie dokumentów od klientów biura: wiersz per organizacja
-- klienta, okres i rodzaj brakującego dokumentu. Przypomnienie ma
-- jawny status kanału: 'sent' tylko po prawdziwej wysyłce, inaczej
-- 'draft' (szkic do ręcznej wysyłki) albo 'failed'.
create table office_document_requests (
  id uuid primary key default gen_random_uuid(),
  client_organization_id uuid not null references organizations(id),
  requested_by uuid not null references users(id),
  period char(7) not null,
  item_kind text not null
    check (item_kind in ('bank-statement', 'purchase-invoices',
                         'sales-invoices', 'documents')),
  status text not null default 'missing'
    check (status in ('missing', 'requested', 'received', 'waived')),
  reminder_count int not null default 0,
  last_reminder_at timestamptz,
  last_reminder_channel text,
  last_reminder_status text,
  escalation_level int not null default 0,
  draft_text text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_organization_id, period, item_kind)
);
create index office_document_requests_user_idx
  on office_document_requests (requested_by, status, period);

-- 7. Zamykanie miesiąca w tle: paczka przygotowana automatycznie,
-- miesiąc zamyka dopiero zatwierdzenie paczki przez człowieka
-- (istniejący silnik closePeriod). Bez zatwierdzenia miesiąc
-- pozostaje otwarty.
create table month_close_packages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period char(7) not null,
  status text not null default 'prepared'
    check (status in ('prepared', 'approved', 'rejected')),
  payload jsonb not null default '{}'::jsonb,
  prepared_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, period)
);
create index month_close_packages_org_idx
  on month_close_packages (organization_id, period desc);

-- 8. Onboarding/offboarding pracownika jednym obiegiem: sprawa
-- (cases) z szablonem kroków i terminami typowanymi + powiązanie
-- z pracownikiem. Zgłoszenia ZUS pozostają ręczne przez PUE.
create table hr_lifecycle_flows (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  employee_id uuid references employees(id),
  employee_name text not null,
  kind text not null check (kind in ('onboarding', 'offboarding')),
  start_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index hr_lifecycle_flows_org_idx
  on hr_lifecycle_flows (organization_id, created_at desc);
