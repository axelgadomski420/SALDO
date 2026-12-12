-- Migracja 0006: RODO (P0-9) — eksport danych, usuwanie z karencja,
-- legal hold, zgody wersjonowane, rejestr podprocesorow, szablony prawne.
-- Dokumenty prawne sa SZKICAMI do weryfikacji prawnika (docs/legal/),
-- mechanizm w kodzie nie udaje porady prawnej. Token pobrania eksportu
-- istnieje w bazie wylacznie jako hash SHA-256 i jest jednorazowy.

alter table organizations
  add column deletion_requested_at timestamptz,
  add column deletion_scheduled_for timestamptz,
  add column deleted_at timestamptz,
  add column anonymized_at timestamptz;

alter table users
  add column deletion_requested_at timestamptz,
  add column deletion_scheduled_for timestamptz,
  add column deleted_at timestamptz,
  add column anonymized_at timestamptz;

-- Wersje dokumentow prawnych. is_current wskazuje wersje wymagana do
-- akceptacji; zmiana wersji w tej tabeli (deploy) wymusza ponowna
-- akceptacje przy logowaniu / pierwszym uzyciu organizacji.
create table legal_documents (
  kind text not null check (kind in ('terms', 'privacy', 'dpa', 'cookies')),
  version text not null,
  title text not null,
  effective_at timestamptz not null default now(),
  is_current boolean not null default false,
  draft boolean not null default true,
  primary key (kind, version)
);
create unique index legal_documents_current_unique
  on legal_documents (kind) where is_current;

insert into legal_documents (kind, version, title, is_current, draft) values
  ('terms', '2026-12-12-draft.1', 'Regulamin SALDO', true, true),
  ('privacy', '2026-12-12-draft.1', 'Polityka prywatności SALDO', true, true),
  ('dpa', '2026-12-12-draft.1', 'Umowa powierzenia przetwarzania danych (DPA)', true, true),
  ('cookies', '2026-12-12-draft.1', 'Polityka cookies SALDO', true, true)
on conflict (kind, version) do nothing;

-- Zgody: regulamin i prywatnosc (wymagane), marketing (osobna, odwolywalna).
-- Kazdy wpis to zdarzenie z wersja dokumentu; biezacy stan to najnowszy wpis.
create table consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  organization_id uuid references organizations(id) on delete set null,
  document_kind text not null check (document_kind in ('terms', 'privacy', 'marketing')),
  document_version text not null,
  granted boolean not null,
  source text not null default 'settings'
    check (source in ('registration', 'invitation', 'login', 'settings')),
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index consent_records_user_idx
  on consent_records (user_id, document_kind, created_at desc);

-- Rejestr podprocesorow. Seed to faktyczne KATEGORIE integracji SALDO
-- oznaczone do uzupelnienia przez wlasciciela (konkretny dostawca, kraj,
-- status DPA) — rejestr nie wymysla umow, ktorych nie ma.
create table subprocessors (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text not null,
  purpose text not null,
  country text not null default 'do uzupełnienia',
  dpa_status text not null default 'to_complete'
    check (dpa_status in ('signed', 'pending', 'to_complete', 'not_applicable')),
  data_categories text not null default '',
  optional boolean not null default false,
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into subprocessors (name, category, purpose, data_categories, optional, notes) values
  ('Hosting aplikacji i bazy danych (dostawca do uzupełnienia)', 'hosting',
   'Utrzymanie aplikacji SALDO i bazy PostgreSQL w UE',
   'wszystkie dane konta i organizacji', false,
   'Właściciel uzupełnia konkretnego dostawcę, region i status DPA przed produkcją.'),
  ('Magazyn obiektowy S3-compatible (dostawca do uzupełnienia)', 'storage',
   'Przechowywanie dokumentów źródłowych i pakietów eksportu',
   'dokumenty organizacji, pakiety eksportu', false,
   'Właściciel uzupełnia dostawcę, region, wersjonowanie i status DPA.'),
  ('Stripe', 'payments',
   'Płatności i subskrypcje PRO (Checkout, portal klienta, faktury abonamentowe)',
   'dane płatnika organizacji, kwoty abonamentu; dane karty wyłącznie u Stripe', false,
   'Status DPA i region przetwarzania do potwierdzenia na koncie Stripe właściciela.'),
  ('Usługa SMTP transakcyjnego (dostawca do uzupełnienia)', 'email',
   'Wysyłka emaili transakcyjnych (weryfikacja, reset hasła, zaproszenia, briefing)',
   'adres email, treść powiadomień', false,
   'Właściciel uzupełnia dostawcę, SPF/DKIM/DMARC i status DPA.'),
  ('Dostawcy AI z AI Routera (opcjonalnie, po zatwierdzeniu DPA)', 'ai',
   'Opcjonalne wyjaśnienia i ekstrakcja wyłącznie dla dostawców zatwierdzonych polityką danych',
   'agregaty wewnętrzne; dane poufne finansowe tylko do dostawców zatwierdzonych', true,
   'Domyślnie żaden dostawca nie jest zatwierdzony dla danych poufnych finansowych.'),
  ('Salt Edge (Open Banking AIS, opcjonalnie)', 'banking',
   'Odczyt rachunków i transakcji po zgodzie w banku',
   'rachunki i transakcje bankowe organizacji', true,
   'Aktywny dopiero po podłączeniu konta partnerskiego i DPA.'),
  ('Krajowy System e-Faktur (Ministerstwo Finansów)', 'statutory',
   'Wysyłka i odbiór faktur ustrukturyzowanych — odbiorca ustawowy, nie podprocesor',
   'faktury sprzedaży i zakupu', false,
   'Przetwarzanie na podstawie przepisów prawa; DPA nie dotyczy.')
on conflict (name) do nothing;

-- Zadania eksportu danych. Pakiet ZIP lezy w magazynie dokumentow pod
-- kluczem privacy-exports/...; link pobrania jest jednorazowy (hash
-- tokenu), wazny 24 h od gotowosci.
create table data_export_jobs (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('organization', 'user')),
  organization_id uuid references organizations(id) on delete set null,
  user_id uuid references users(id) on delete set null,
  requested_by uuid references users(id) on delete set null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'ready', 'failed', 'expired', 'downloaded')),
  storage_key text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  sha256 char(64),
  download_token_hash char(64) unique,
  manifest jsonb not null default '{}'::jsonb,
  error text,
  expires_at timestamptz,
  downloaded_at timestamptz,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  check ((scope = 'organization' and organization_id is not null)
      or (scope = 'user' and user_id is not null))
);
create index data_export_jobs_organization_idx
  on data_export_jobs (organization_id, created_at desc)
  where organization_id is not null;
create index data_export_jobs_user_idx
  on data_export_jobs (user_id, created_at desc)
  where user_id is not null;
create index data_export_jobs_status_idx
  on data_export_jobs (status, created_at);

-- Zadania usuniecia z karencja (domyslnie 14 dni) i raportem purge.
create table deletion_requests (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('organization', 'user')),
  organization_id uuid references organizations(id) on delete set null,
  user_id uuid references users(id) on delete set null,
  requested_by uuid references users(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'cancelled', 'processing', 'completed',
                      'completed_with_legal_hold', 'failed')),
  scheduled_for timestamptz not null,
  cancelled_at timestamptz,
  completed_at timestamptz,
  report jsonb not null default '{}'::jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((scope = 'organization' and organization_id is not null)
      or (scope = 'user' and user_id is not null))
);
create unique index deletion_requests_pending_organization_unique
  on deletion_requests (organization_id)
  where scope = 'organization' and status in ('pending', 'processing');
create unique index deletion_requests_pending_user_unique
  on deletion_requests (user_id)
  where scope = 'user' and status in ('pending', 'processing');
create index deletion_requests_due_idx
  on deletion_requests (status, scheduled_for);

-- Legal hold: kategorie objete obowiazkiem przechowywania (ksiegowosc /
-- podatki, orientacyjnie 5 lat) nie sa kasowane w purge do retain_until.
-- Podstawa i data konca sa jawne; wartosci potwierdza prawnik.
create table legal_holds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  category text not null check (category in ('accounting-tax', 'billing', 'audit')),
  legal_basis text not null,
  retain_until date not null,
  status text not null default 'active' check (status in ('active', 'released')),
  notes text,
  created_by uuid references users(id) on delete set null,
  released_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index legal_holds_active_unique
  on legal_holds (organization_id, category) where status = 'active';
create index legal_holds_organization_idx
  on legal_holds (organization_id, status, retain_until);

-- OPERATOR: eksport danych i purge po karencji jako bezpieczne zadania
-- wewnetrzne (decyzje o eksporcie/usunieciu podejmuje czlowiek w API).
alter table operator_tasks drop constraint operator_tasks_kind_check;
alter table operator_tasks add constraint operator_tasks_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted'));
alter table operator_schedules drop constraint operator_schedules_kind_check;
alter table operator_schedules add constraint operator_schedules_kind_check
  check (kind in (
    'refresh-findings', 'generate-posting-proposals', 'generate-briefing',
    'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync',
    'internal-reminders', 'learning-review', 'ceo-cycle',
    'backup-database', 'verify-storage', 'export-data', 'purge-deleted'));
