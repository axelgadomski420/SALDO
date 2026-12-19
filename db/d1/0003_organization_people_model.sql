-- MODEL LUDZI W ORGANIZACJI — odpowiednik D1 migracji PG
-- db/migrations/0063_organization_people_model.sql, w dialekcie
-- SQLite/D1 wg konwencji generatora (scripts/gen-d1-schema.mjs):
-- uuid -> TEXT z domyślnym printf/randomblob, date/timestamptz -> TEXT,
-- bigint/integer -> INTEGER. Rejestry: beneficial_owners (CRBR),
-- organization_service_firms (podmioty obsługi), organization_people
-- (osoby współpracujące spoza organów).

CREATE TABLE "beneficial_owners" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "person_name" TEXT NOT NULL,
  "control_basis" TEXT NOT NULL,
  "share_bps" INTEGER,
  "voting_bps" INTEGER,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "valid_from" TEXT NOT NULL,
  "valid_to" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "crbr_status" TEXT DEFAULT 'unknown' NOT NULL,
  "crbr_filed_at" TEXT,
  "notes" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "beneficial_owners_pkey" PRIMARY KEY (id),
  CONSTRAINT "beneficial_owners_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "beneficial_owners_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "beneficial_owners_check" CHECK (((valid_to IS NULL) OR (valid_to >= valid_from))),
  CONSTRAINT "beneficial_owners_check_1" CHECK (((crbr_status <> 'filed') OR (crbr_filed_at IS NOT NULL))),
  CONSTRAINT "beneficial_owners_crbr_status_check" CHECK ((crbr_status IN ('unknown', 'pending', 'filed'))),
  CONSTRAINT "beneficial_owners_share_bps_check" CHECK (((share_bps IS NULL) OR ((share_bps >= 0) AND (share_bps <= 10000)))),
  CONSTRAINT "beneficial_owners_source_check" CHECK ((source IN ('manual', 'registry'))),
  CONSTRAINT "beneficial_owners_status_check" CHECK ((status IN ('active', 'ended'))),
  CONSTRAINT "beneficial_owners_voting_bps_check" CHECK (((voting_bps IS NULL) OR ((voting_bps >= 0) AND (voting_bps <= 10000))))
);
CREATE INDEX "beneficial_owners_org_idx" ON "beneficial_owners" (organization_id, status, valid_from);

CREATE TABLE "organization_service_firms" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "firm_name" TEXT NOT NULL,
  "firm_nip" TEXT,
  "contact_name" TEXT,
  "contact_email" TEXT,
  "contact_phone" TEXT,
  "scope" TEXT,
  "valid_from" TEXT,
  "valid_to" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "organization_service_firms_pkey" PRIMARY KEY (id),
  CONSTRAINT "organization_service_firms_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "organization_service_firms_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "organization_service_firms_check" CHECK (((valid_to IS NULL) OR (valid_from IS NULL) OR (valid_to >= valid_from))),
  CONSTRAINT "organization_service_firms_kind_check" CHECK ((kind IN ('tax_office', 'accounting_office', 'law_firm', 'other'))),
  CONSTRAINT "organization_service_firms_status_check" CHECK ((status IN ('active', 'ended')))
);
CREATE INDEX "organization_service_firms_org_idx" ON "organization_service_firms" (organization_id, status, kind);

CREATE TABLE "organization_people" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "person_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "access_level" TEXT DEFAULT 'none' NOT NULL,
  "valid_from" TEXT,
  "valid_to" TEXT,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "registry_ref" TEXT,
  "linked_user_id" TEXT,
  "notes" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "organization_people_pkey" PRIMARY KEY (id),
  CONSTRAINT "organization_people_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "organization_people_linked_user_id_fkey" FOREIGN KEY (linked_user_id) REFERENCES users(id),
  CONSTRAINT "organization_people_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "organization_people_access_level_check" CHECK ((access_level IN ('none', 'view', 'entry', 'approve'))),
  CONSTRAINT "organization_people_check" CHECK (((valid_to IS NULL) OR (valid_from IS NULL) OR (valid_to >= valid_from))),
  CONSTRAINT "organization_people_kind_check" CHECK ((kind IN ('prokurent', 'pelnomocnik', 'accountant', 'employee', 'contractor_b2b', 'other'))),
  CONSTRAINT "organization_people_source_check" CHECK ((source IN ('manual', 'registry'))),
  CONSTRAINT "organization_people_status_check" CHECK ((status IN ('active', 'ended')))
);
CREATE INDEX "organization_people_org_idx" ON "organization_people" (organization_id, status, kind);
CREATE INDEX "organization_people_linked_user_idx" ON "organization_people" (linked_user_id) WHERE linked_user_id IS NOT NULL;
