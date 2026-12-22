-- MAGAZYN TREŚCI (doc_store) — odpowiednik D1 migracji PG
-- db/migrations/0064_doc_store.sql, w dialekcie SQLite/D1 wg
-- konwencji generatora (scripts/gen-d1-schema.mjs): uuid -> TEXT
-- z domyślnym printf/randomblob, timestamptz -> TEXT, bigint ->
-- INTEGER, jsonb -> TEXT. Pięć tabel magazynu kawałków obok
-- `documents`: klucze organizacji, kawałki (dedup po sha256
-- w organizacji), wersje dokumentów (manifest + merkle root),
-- referencje kawałków i dziennik zdarzeń z łańcuchem haszy.
-- Przyrost E1 (program „DUMA", bramka 1 CORE domknięta na
-- prawdziwym PostgreSQL): na produkcji flaga DOC_STORE_SHADOW
-- zostaje WYŁĄCZONA — tabele są gotowe, zapis w cieniu nieaktywny
-- do decyzji pilota (bramki 2–3 CORE).

CREATE TABLE "doc_store_org_keys" (
  "organization_id" TEXT NOT NULL,
  "key_id" TEXT NOT NULL,
  "wrapped_key" TEXT,
  "enc_alg" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "rotated_at" TEXT,
  CONSTRAINT "doc_store_org_keys_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "doc_store_org_keys_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "doc_store_chunks" (
  "organization_id" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "size_raw" INTEGER NOT NULL,
  "size_stored" INTEGER NOT NULL,
  "storage_key" TEXT NOT NULL,
  "refcount" INTEGER DEFAULT 0 NOT NULL,
  "compression" TEXT DEFAULT 'none' NOT NULL,
  "dict_version" TEXT,
  "enc_alg" TEXT,
  "key_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "doc_store_chunks_pkey" PRIMARY KEY (organization_id, sha256),
  CONSTRAINT "doc_store_chunks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "doc_store_chunks_size_raw_check" CHECK ((size_raw > 0)),
  CONSTRAINT "doc_store_chunks_size_stored_check" CHECK ((size_stored > 0)),
  CONSTRAINT "doc_store_chunks_refcount_check" CHECK ((refcount >= 0)),
  CONSTRAINT "doc_store_chunks_compression_check" CHECK ((compression IN ('none', 'zstd')))
);

CREATE TABLE "doc_store_versions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "document_id" TEXT NOT NULL,
  "version_no" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "canonical_sha256" TEXT,
  "canonical_size" INTEGER,
  "chunk_count" INTEGER DEFAULT 0 NOT NULL,
  "new_chunk_count" INTEGER DEFAULT 0 NOT NULL,
  "new_bytes" INTEGER DEFAULT 0 NOT NULL,
  "merkle_root" TEXT,
  "manifest" TEXT DEFAULT '{}' NOT NULL,
  "key_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "doc_store_versions_pkey" PRIMARY KEY (id),
  CONSTRAINT "doc_store_versions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "doc_store_versions_document_id_fkey" FOREIGN KEY (document_id) REFERENCES documents(id),
  CONSTRAINT "doc_store_versions_document_version_unique" UNIQUE (document_id, version_no),
  CONSTRAINT "doc_store_versions_version_no_check" CHECK ((version_no > 0)),
  CONSTRAINT "doc_store_versions_status_check" CHECK ((status IN ('shadow_ok', 'brak_tresci', 'error'))),
  CONSTRAINT "doc_store_versions_canonical_size_check" CHECK (((canonical_size IS NULL) OR (canonical_size > 0))),
  CONSTRAINT "doc_store_versions_chunk_count_check" CHECK ((chunk_count >= 0)),
  CONSTRAINT "doc_store_versions_new_chunk_count_check" CHECK ((new_chunk_count >= 0)),
  CONSTRAINT "doc_store_versions_new_bytes_check" CHECK ((new_bytes >= 0))
);
CREATE UNIQUE INDEX "doc_store_versions_canonical_unique" ON "doc_store_versions" (document_id, canonical_sha256) WHERE canonical_sha256 IS NOT NULL;
CREATE INDEX "doc_store_versions_document_idx" ON "doc_store_versions" (document_id, version_no);

CREATE TABLE "doc_store_chunk_refs" (
  "version_id" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  CONSTRAINT "doc_store_chunk_refs_pkey" PRIMARY KEY (version_id, ordinal),
  CONSTRAINT "doc_store_chunk_refs_version_id_fkey" FOREIGN KEY (version_id) REFERENCES doc_store_versions(id),
  CONSTRAINT "doc_store_chunk_refs_ordinal_check" CHECK ((ordinal >= 0)),
  CONSTRAINT "doc_store_chunk_refs_size_bytes_check" CHECK ((size_bytes > 0))
);
CREATE INDEX "doc_store_chunk_refs_sha_idx" ON "doc_store_chunk_refs" (sha256);

CREATE TABLE "doc_store_journal" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "event" TEXT NOT NULL,
  "document_id" TEXT,
  "version_id" TEXT,
  "details" TEXT DEFAULT '{}' NOT NULL,
  "previous_hash" TEXT NOT NULL,
  "hash" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "doc_store_journal_pkey" PRIMARY KEY (id),
  CONSTRAINT "doc_store_journal_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "doc_store_journal_document_id_fkey" FOREIGN KEY (document_id) REFERENCES documents(id),
  CONSTRAINT "doc_store_journal_version_id_fkey" FOREIGN KEY (version_id) REFERENCES doc_store_versions(id),
  CONSTRAINT "doc_store_journal_org_sequence_unique" UNIQUE (organization_id, sequence),
  CONSTRAINT "doc_store_journal_sequence_check" CHECK ((sequence > 0))
);
CREATE INDEX "doc_store_journal_org_idx" ON "doc_store_journal" (organization_id, sequence);
