-- Migracja 0050: PFRON / SODiR etap 1.
-- Rejestr orzeczeń o niepełnosprawności przy pracowniku (dane
-- zdrowotne = szczególna kategoria RODO, art. 9): symbol przyczyny
-- i numer orzeczenia wyłącznie jako szyfrogram AES-256-GCM (klucz HR,
-- jak PESEL/IBAN), odczyty audytowane, dostęp tylko hr:read/payroll:run.
-- Kalkulator dofinansowań Wn-D (art. 26a ustawy o rehabilitacji),
-- refundacja Wn-U-G (art. 25a) i pakiety Wn-D + INF-D-P jako DANE
-- PRZYGOTOWAWCZE: SALDO niczego nie wysyła do SODiR (brak
-- zweryfikowanego API) — złożenie rejestruje człowiek jako sprawę
-- z dowodem. Etap 2 (kalkulator wpłat DEK) poza zakresem.

create table employee_disability_certificates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  employee_id uuid not null references employees(id),
  degree text not null check (degree in ('significant', 'moderate', 'mild')),
  special_condition boolean not null default false,
  cause_symbol_encrypted text,
  certificate_number_encrypted text,
  valid_from date not null,
  valid_to date,
  issuing_authority text,
  status text not null default 'active'
    check (status in ('active', 'superseded', 'revoked')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from)
);
create index disability_certificates_org_idx
  on employee_disability_certificates (organization_id, status, valid_to);
create index disability_certificates_employee_idx
  on employee_disability_certificates (employee_id, status);
create unique index disability_certificates_id_org_unique
  on employee_disability_certificates (id, organization_id);

-- Wyliczenia dofinansowania per pracownik i miesiąc (snapshot wejść
-- i wyniku z wersją reguły — przeliczenie nigdy nie nadpisuje historii).
create table pfron_subsidy_calculations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  employee_id uuid not null references employees(id),
  certificate_id uuid references employee_disability_certificates(id),
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  payroll_item_id uuid references payroll_items(id),
  inputs jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  subsidy_minor bigint not null default 0 check (subsidy_minor >= 0),
  rule_version text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, employee_id, period)
);
create index pfron_subsidy_calc_org_idx
  on pfron_subsidy_calculations (organization_id, period);

-- Pakiet Wn-D + INF-D-P (dane przygotowawcze). Korekta = nowa wersja
-- pakietu dla tego samego okresu; poprzednie wersje zostają.
create table pfron_packages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  version integer not null default 1 check (version >= 1),
  status text not null default 'prepared'
    check (status in ('prepared', 'submitted_manually', 'paid_confirmed')),
  total_subsidy_minor bigint not null default 0 check (total_subsidy_minor >= 0),
  wn_d jsonb not null default '{}'::jsonb,
  inf_d_p jsonb not null default '{}'::jsonb,
  case_id uuid references cases(id),
  submitted_at timestamptz,
  submission_evidence text,
  confirmed_paid_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, period, version)
);
create index pfron_packages_org_idx
  on pfron_packages (organization_id, period, status);

-- Wn-U-G: refundacja składek osoby niepełnosprawnej prowadzącej
-- działalność (art. 25a) jako dane przygotowawcze per miesiąc.
create table pfron_wnug_calculations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  degree text not null check (degree in ('significant', 'moderate', 'mild')),
  pension_contributions_minor bigint not null default 0
    check (pension_contributions_minor >= 0),
  refund_minor bigint not null default 0 check (refund_minor >= 0),
  result jsonb not null default '{}'::jsonb,
  rule_version text not null,
  status text not null default 'prepared'
    check (status in ('prepared', 'submitted_manually', 'paid_confirmed')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (organization_id, period)
);

-- Termin Wn-D w kalendarzu obowiązków podatkowych.
alter table tax_obligations drop constraint if exists tax_obligations_kind_check;
alter table tax_obligations add constraint tax_obligations_kind_check
  check (kind in ('vat-jpk', 'vat-jpk-evidence', 'pit-advance', 'cit-advance',
                  'zus', 'pit-annual', 'cit-annual', 'zus-health-annual',
                  'pit-payer-advance', 'pit-4r', 'pit-11', 'pfron-wn-d'));

-- F-11C: wyjątek jedynaka z niepełnosprawnością (art. 27f ust. 2e
-- ustawy o PIT) — flaga przy uldze na dzieci, zasilana z rejestru
-- orzeczeń albo oświadczenia podatnika.
alter table personal_reliefs
  add column if not exists only_child_disabled boolean not null default false;
