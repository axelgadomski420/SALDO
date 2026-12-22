-- SALDO MAGAZYN TREŚCI — etap E1: magazyn kawałków w trybie cienia
-- (plan: MAGAZYN-w-SALDO-plan.md rozdz. 2 i 5; projekt: MAGAZYN-TRESCI-projekt.md).
--
-- Zasady tego przyrostu, wymuszone kształtem tabel:
--  1) Magazyn jest DOKŁADKĄ obok tabeli `documents` — żaden istniejący
--     byt nie zmienia kontraktu; `documents` zostaje jedynym źródłem
--     prawdy o dokumencie, magazyn trzyma warstwę treści (kawałki,
--     wersje, dziennik) i w E1 nikt z niego nie czyta produkcyjnie.
--  2) Deduplikacja wyłącznie wewnątrz organizacji: klucz główny
--     kawałka to (organization_id, sha256), a fizyczny klucz obiektu
--     zawiera prefiks organizacji (chunks/<org_id>/...) — współdzielenie
--     kawałka między organizacjami jest niemożliwe konstrukcyjnie.
--  3) Pola pod klucze i szyfrowanie (key_id, enc_alg, wrapped_key) są
--     ZAPROJEKTOWANE już w tej migracji, ale w E1 pozostają puste:
--     szyfrowanie strefy organizacji, kontener .axd i crypto-shredding
--     to etapy E3/E4 planu i świadomie NIE wchodzą w ten przyrost.
--  4) Hash kawałka liczony jest na treści kanonicznej PRZED kompresją,
--     więc późniejsze włączenie kompresji (kolumny compression /
--     dict_version) nie zmienia adresów ani nie wymaga migracji danych.

-- Klucze organizacji (na razie wyłącznie projekt pola pod E3/E4):
-- klucz organizacji owinięty kluczem głównym operatora; w E1 tabela
-- jest pusta i żaden kod jej nie czyta ani nie pisze.
create table doc_store_org_keys (
  organization_id uuid primary key references organizations(id),
  key_id uuid not null,
  wrapped_key text,
  enc_alg text,
  created_at timestamptz not null default now(),
  rotated_at timestamptz
);

-- Kawałki treści: jeden wiersz na unikalny (organizacja, treść).
-- refcount liczy odwołania z wersji dokumentów TEJ organizacji;
-- sprzątanie kawałków o refcount = 0 to osobny, późniejszy job (E4).
create table doc_store_chunks (
  organization_id uuid not null references organizations(id),
  sha256 text not null,
  size_raw integer not null check (size_raw > 0),
  size_stored integer not null check (size_stored > 0),
  storage_key text not null,
  refcount integer not null default 0 check (refcount >= 0),
  compression text not null default 'none'
    check (compression in ('none', 'zstd')),
  dict_version text,
  -- Pola pod szyfrowanie (E3/E4): w E1 zawsze NULL.
  enc_alg text,
  key_id uuid,
  created_at timestamptz not null default now(),
  primary key (organization_id, sha256)
);

-- Wersje treści dokumentów: wersja powstaje w cieniu przy zapisie
-- dokumentu; numeracja per dokument. Statystyki (chunk_count,
-- new_chunk_count, new_bytes) są miernikami pilota z bramki CORE nr 2:
-- dedup i koszt delty na prawdziwych dokumentach liczy się wprost
-- z tych kolumn, bez dodatkowej instrumentacji.
create table doc_store_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  document_id uuid not null references documents(id),
  version_no integer not null check (version_no > 0),
  status text not null
    check (status in ('shadow_ok', 'brak_tresci', 'error')),
  canonical_sha256 text,
  canonical_size bigint check (canonical_size is null or canonical_size > 0),
  chunk_count integer not null default 0 check (chunk_count >= 0),
  new_chunk_count integer not null default 0 check (new_chunk_count >= 0),
  new_bytes integer not null default 0 check (new_bytes >= 0),
  merkle_root text,
  manifest jsonb not null default '{}'::jsonb,
  -- Pole pod klucz dokumentu (strefa osobista, E3/E4): w E1 zawsze NULL.
  key_id uuid,
  created_at timestamptz not null default now(),
  unique (document_id, version_no)
);
-- Ponowny zapis tej samej treści tego samego dokumentu nie tworzy
-- drugiej wersji (idempotencja cienia przy duplikatach przyjęcia).
create unique index doc_store_versions_canonical_unique
  on doc_store_versions (document_id, canonical_sha256)
  where canonical_sha256 is not null;
create index doc_store_versions_document_idx
  on doc_store_versions (document_id, version_no);

-- Odwołania wersji do kawałków: pełna lista w kolejności dokumentu.
-- Odtworzenie wersji = złożenie kawałków po ordinal + weryfikacja hashy.
create table doc_store_chunk_refs (
  version_id uuid not null references doc_store_versions(id),
  ordinal integer not null check (ordinal >= 0),
  sha256 text not null,
  size_bytes bigint not null check (size_bytes > 0),
  primary key (version_id, ordinal)
);
create index doc_store_chunk_refs_sha_idx
  on doc_store_chunk_refs (sha256);

-- Dziennik magazynu: append-only, łańcuch hashy per organizacja
-- (ten sam wzorzec co audit_events: sequence + previous_hash + hash).
-- W E1 zapisywane są zdarzenia cienia (wersja zapisana, brak treści,
-- błąd cienia); kotwica dobowa i eksporty dowodowe to etap E3.
create table doc_store_journal (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  sequence bigint not null check (sequence > 0),
  event text not null,
  document_id uuid references documents(id),
  version_id uuid references doc_store_versions(id),
  details jsonb not null default '{}'::jsonb,
  previous_hash text not null,
  hash text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, sequence)
);
create index doc_store_journal_org_idx
  on doc_store_journal (organization_id, sequence);
