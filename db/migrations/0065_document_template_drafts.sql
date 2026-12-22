-- Migracja 0065: SZKICE Z OPISU w module wzorów dokumentów
-- (polecenie właściciela 2026-12-22: „stwórz z opisu").
--
-- Każdy dokument utworzony akcją „Stwórz z opisu" — zarówno
-- wypełniony z dopasowanego wzoru rejestru, jak i wygenerowany
-- przez model, gdy wzoru nie ma — zapisuje się WYŁĄCZNIE tutaj,
-- ze statusem `generated_draft` (szkic wygenerowany, do
-- weryfikacji). Tabela jest magazynem szkiców, NIE rejestrem
-- wzorów: rejestr wzorów żyje w kodzie
-- (src/domain/documentTemplates.ts) i żaden wiersz tej tabeli nie
-- może się w nim pojawić. Ewentualne „zapisz jako wzór" to osobna,
-- świadoma decyzja użytkownika — poza zakresem tego przyrostu.
--
-- Zasady danych: treść szkicu powstaje wyłącznie z opisu
-- użytkownika oraz danych organizacji/kontrahenta z SALDO; luki
-- zostają w treści jako [DO UZUPEŁNIENIA: …] i są dodatkowo
-- wypisane w kolumnie `placeholders`, żeby panel pokazał je bez
-- parsowania dokumentu po stronie klienta.

create table document_template_drafts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  created_by uuid references users(id),
  counterparty_id uuid references counterparties(id),
  source_description text not null,
  -- 'template' = dopasowano wzór z rejestru i wypełniono go danymi;
  -- 'core_generated' = brak wzoru, szkic wygenerował model z opisu.
  origin text not null check (origin in ('template', 'core_generated')),
  matched_template_id text,
  status text not null default 'generated_draft'
    check (status in ('generated_draft')),
  title text not null,
  body text not null,
  placeholders jsonb not null default '[]'::jsonb,
  generator_provider text,
  generator_model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (origin = 'template' and matched_template_id is not null)
    or origin = 'core_generated'
  )
);
create index document_template_drafts_org_idx
  on document_template_drafts (organization_id, created_at desc);
