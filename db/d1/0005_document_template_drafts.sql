-- SZKICE Z OPISU — odpowiednik D1 migracji PG
-- db/migrations/0065_document_template_drafts.sql, w dialekcie
-- SQLite/D1 wg konwencji generatora (scripts/gen-d1-schema.mjs):
-- uuid -> TEXT z domyślnym printf/randomblob, timestamptz -> TEXT,
-- jsonb -> TEXT. Magazyn szkiców „Stwórz z opisu" obok rejestru
-- wzorów (rejestr żyje w kodzie i ta tabela go nie zasila).

CREATE TABLE "document_template_drafts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) PRIMARY KEY,
  "organization_id" TEXT NOT NULL,
  "created_by" TEXT,
  "counterparty_id" TEXT,
  "source_description" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "matched_template_id" TEXT,
  "status" TEXT DEFAULT 'generated_draft' NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "placeholders" TEXT DEFAULT '[]' NOT NULL,
  "generator_provider" TEXT,
  "generator_model" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "document_template_drafts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "document_template_drafts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "document_template_drafts_counterparty_id_fkey" FOREIGN KEY (counterparty_id) REFERENCES counterparties(id),
  CONSTRAINT "document_template_drafts_origin_check" CHECK ((origin IN ('template', 'core_generated'))),
  CONSTRAINT "document_template_drafts_status_check" CHECK ((status IN ('generated_draft'))),
  CONSTRAINT "document_template_drafts_matched_check" CHECK (((origin = 'template' AND matched_template_id IS NOT NULL) OR origin = 'core_generated'))
);

CREATE INDEX "document_template_drafts_org_idx" ON "document_template_drafts" ("organization_id", "created_at");
