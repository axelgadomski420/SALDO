-- Migracja 0046: pobieranie danych po NIP z GUS REGON (BIR 1.1) oraz
-- weryfikacja laczona kontrahenta (REGON + biala lista VAT + VIES + KRS
-- + CEIDG). Historia pobran jest dowodem zrodla danych: kazde pobranie
-- zapisuje srodowisko (production/test), typ raportu i pelny profil,
-- a zapis na karcie kontrahenta nastepuje dopiero po akceptacji
-- podgladu roznic przez uzytkownika (gus-apply).

alter table counterparties
  add column if not exists pkd_code text,
  add column if not exists pkd_name text,
  add column if not exists registration_date date,
  add column if not exists activity_status text
    check (activity_status is null or activity_status in
      ('active', 'suspended', 'ended', 'unknown')),
  add column if not exists activity_end_date date,
  add column if not exists registry_source text,
  add column if not exists registry_fetched_at timestamptz;

alter table organizations
  add column if not exists regon text;

-- Historia pobran GUS BIR: append-only, z profilem pobranym z rejestru
-- (zrodlo i data przy danych) oraz znacznikiem zastosowania.
-- Cel composite FK (jak 0039/0040): indeks unikalny (id, organization_id).
create unique index if not exists counterparties_id_org_unique
  on counterparties (id, organization_id);

create table counterparty_registry_fetches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  counterparty_id uuid,
  nip text not null check (nip ~ '^[0-9]{10}$'),
  environment text not null check (environment in ('production', 'test')),
  status text not null
    check (status in ('found', 'not_found', 'not_configured', 'error')),
  report_type text,
  profile jsonb,
  error text,
  fetched_by uuid references users(id),
  applied_at timestamptz,
  applied_counterparty_id uuid,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (counterparty_id, organization_id)
    references counterparties (id, organization_id),
  foreign key (applied_counterparty_id, organization_id)
    references counterparties (id, organization_id)
);
create index counterparty_registry_fetches_idx
  on counterparty_registry_fetches (organization_id, nip, created_at desc);
create index counterparty_registry_fetches_cp_idx
  on counterparty_registry_fetches (organization_id, counterparty_id, created_at desc)
  where counterparty_id is not null;

-- Weryfikacja laczona jako kolejne zrodlo dowodowe na karcie.
alter table counterparty_verifications
  drop constraint if exists counterparty_verifications_source_check;
alter table counterparty_verifications
  add constraint counterparty_verifications_source_check
  check (source in ('mf-white-list', 'vies', 'gus-bir', 'krs',
                    'nip-checksum', 'ceidg', 'combined'));
