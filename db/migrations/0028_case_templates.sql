-- Migracja 0028: C4 szablony spraw i pism.
-- Rejestr procedur jest wersjonowany w kodzie (src/domain/case-templates.ts)
-- z podstawa prawna, zrodlem i data weryfikacji; baza przechowuje
-- powiazanie sprawy z procedura, dane kreatora, checkliste zalacznikow
-- oraz wlasne szablony pism uzytkownika z wersjonowaniem. Pisma nie sa
-- porada prawna ani reprezentacja; wysylka tylko rzeczywistymi kanalami
-- MAILBOX, bez atrap.

alter table cases
  add column procedure_id text,
  add column procedure_version int,
  add column template_data jsonb not null default '{}'::jsonb;

create index cases_procedure_idx on cases (organization_id, procedure_id);

-- Checklista zalacznikow sprawy z procedury.
create table case_checklist_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  case_id uuid not null references cases(id),
  title text not null,
  required boolean not null default true,
  status text not null default 'missing'
    check (status in ('missing', 'attached', 'not_applicable')),
  document_id uuid references documents(id),
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index case_checklist_case_idx
  on case_checklist_items (case_id, sort_order);

-- Wlasne szablony pism uzytkownika ze zmiennymi {{klucz}}.
create table user_letter_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  body text not null,
  variables jsonb not null default '[]'::jsonb,
  version int not null default 1,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, name)
);
create index user_letter_templates_org_idx
  on user_letter_templates (organization_id, updated_at desc);

-- Historia wersji szablonu (snapshot przed kazda edycja).
create table user_letter_template_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  template_id uuid not null references user_letter_templates(id),
  version int not null,
  name text not null,
  body text not null,
  variables jsonb not null default '[]'::jsonb,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (template_id, version)
);
