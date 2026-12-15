-- SALDO — schemat bazowy Cloudflare D1 (SQLite), wygenerowany z
-- PostgreSQL po migracjach 0001–0061 skryptem scripts/gen-d1-schema.mjs.
-- NIE edytuj ręcznie: regeneruj ze zmigrowanej bazy PG.
-- Konwencje typów: docs/D1_PORT.md.

PRAGMA foreign_keys = ON;

CREATE TABLE "accounting_periods" (
  "organization_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "closed_at" TEXT,
  "closed_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "accounting_periods_pkey" PRIMARY KEY (organization_id, period),
  CONSTRAINT "accounting_periods_closed_by_fkey" FOREIGN KEY (closed_by) REFERENCES users(id),
  CONSTRAINT "accounting_periods_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "accounts" (
  "organization_id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'settlement' NOT NULL,
  "is_system" INTEGER DEFAULT 0 NOT NULL,
  "is_active" INTEGER DEFAULT 1 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "accounts_pkey" PRIMARY KEY (organization_id, code),
  CONSTRAINT "accounts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "accounts_kind_check" CHECK ((kind IN ('asset', 'liability', 'equity', 'revenue', 'expense', 'settlement')))
);

CREATE TABLE "agent_experiences" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "subject_key" TEXT NOT NULL,
  "problem" TEXT NOT NULL,
  "assumptions" TEXT DEFAULT '{}' NOT NULL,
  "action" TEXT NOT NULL,
  "predicted" TEXT DEFAULT '{}' NOT NULL,
  "actual" TEXT,
  "outcome" TEXT DEFAULT 'pending' NOT NULL,
  "effectiveness" REAL,
  "cost_micro_usd" INTEGER DEFAULT 0 NOT NULL,
  "source_refs" TEXT DEFAULT '[]' NOT NULL,
  "reliability" REAL NOT NULL,
  "verification_status" TEXT DEFAULT 'unverified' NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "verified_at" TEXT,
  CONSTRAINT "agent_experiences_organization_id_kind_subject_key_key" UNIQUE (organization_id, kind, subject_key),
  CONSTRAINT "agent_experiences_pkey" PRIMARY KEY (id),
  CONSTRAINT "agent_experiences_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "agent_experiences_agent_id_check" CHECK ((agent_id IN ('ceo', 'cfo', 'future', 'guardian', 'tax', 'accountant', 'ngo', 'strategist', 'red-team', 'scout', 'legal', 'operator', 'learning', 'payroll', 'banking', 'memory', 'government', 'document', 'payment', 'supplier', 'grant'))),
  CONSTRAINT "agent_experiences_cost_micro_usd_check" CHECK ((cost_micro_usd >= 0)),
  CONSTRAINT "agent_experiences_effectiveness_check" CHECK (((effectiveness IS NULL) OR ((effectiveness >= (0)) AND (effectiveness <= (1))))),
  CONSTRAINT "agent_experiences_kind_check" CHECK ((kind IN ('finding_outcome', 'forecast_outcome', 'match_outcome', 'extraction_correction', 'tax_outcome', 'posting_outcome', 'strategy_outcome', 'operator_outcome', 'learning_outcome', 'pcafe_outcome', 'category_correction', 'collection_outcome', 'offer_outcome'))),
  CONSTRAINT "agent_experiences_outcome_check" CHECK ((outcome IN ('pending', 'confirmed', 'refuted', 'partial'))),
  CONSTRAINT "agent_experiences_reliability_check" CHECK (((reliability >= (0)) AND (reliability <= (1)))),
  CONSTRAINT "agent_experiences_verification_status_check" CHECK ((verification_status IN ('unverified', 'verified')))
);

CREATE TABLE "agent_findings" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "run_id" TEXT,
  "agent_id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "evidence" TEXT DEFAULT '[]' NOT NULL,
  "recommendation" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "ai_explanation" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "priority" INTEGER DEFAULT 30 NOT NULL,
  "priority_note" TEXT,
  "experience_refs" TEXT DEFAULT '[]' NOT NULL,
  CONSTRAINT "agent_findings_pkey" PRIMARY KEY (id),
  CONSTRAINT "agent_findings_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "agent_findings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "agent_findings_run_id_fkey" FOREIGN KEY (run_id, organization_id) REFERENCES agent_runs(id, organization_id),
  CONSTRAINT "agent_findings_agent_id_check" CHECK ((agent_id IN ('ceo', 'cfo', 'future', 'guardian', 'tax', 'accountant', 'ngo', 'strategist', 'red-team', 'scout', 'legal', 'operator', 'learning', 'payroll', 'banking', 'memory', 'government', 'document', 'payment', 'supplier', 'grant'))),
  CONSTRAINT "agent_findings_severity_check" CHECK ((severity IN ('info', 'warning', 'critical'))),
  CONSTRAINT "agent_findings_status_check" CHECK ((status IN ('open', 'acknowledged', 'dismissed')))
);

CREATE TABLE "agent_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "trigger" TEXT DEFAULT 'manual' NOT NULL,
  "status" TEXT DEFAULT 'running' NOT NULL,
  "findings_count" INTEGER DEFAULT 0 NOT NULL,
  "new_findings_count" INTEGER DEFAULT 0 NOT NULL,
  "cost_micro_usd" INTEGER DEFAULT 0 NOT NULL,
  "error" TEXT,
  "started_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "finished_at" TEXT,
  "created_by" TEXT,
  "contract_version" INTEGER,
  "contract_hash" TEXT,
  CONSTRAINT "agent_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "agent_runs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "agent_runs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "agent_runs_agent_id_check" CHECK ((agent_id IN ('ceo', 'cfo', 'future', 'guardian', 'tax', 'accountant', 'ngo', 'strategist', 'red-team', 'scout', 'legal', 'operator', 'learning', 'payroll', 'banking', 'memory', 'government', 'document', 'payment', 'supplier', 'grant'))),
  CONSTRAINT "agent_runs_status_check" CHECK ((status IN ('running', 'completed', 'failed'))),
  CONSTRAINT "agent_runs_trigger_check" CHECK ((trigger IN ('manual', 'schedule')))
);

CREATE TABLE "ai_budget_reservations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "estimated_cost_micro_usd" INTEGER NOT NULL,
  "actual_cost_micro_usd" INTEGER,
  "status" TEXT DEFAULT 'reserved' NOT NULL,
  "expires_at" TEXT NOT NULL,
  "settled_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ai_budget_reservations_pkey" PRIMARY KEY (id),
  CONSTRAINT "ai_budget_reservations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT "ai_budget_reservations_estimated_cost_micro_usd_check" CHECK ((estimated_cost_micro_usd >= 0)),
  CONSTRAINT "ai_budget_reservations_status_check" CHECK ((status IN ('reserved', 'settled', 'released', 'expired')))
);

CREATE TABLE "ai_budgets" (
  "organization_id" TEXT NOT NULL,
  "monthly_limit_micro_usd" INTEGER,
  "per_task_limit_micro_usd" INTEGER,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ai_budgets_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "ai_budgets_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "ai_budgets_monthly_limit_micro_usd_check" CHECK (((monthly_limit_micro_usd IS NULL) OR (monthly_limit_micro_usd >= 0))),
  CONSTRAINT "ai_budgets_per_task_limit_micro_usd_check" CHECK (((per_task_limit_micro_usd IS NULL) OR (per_task_limit_micro_usd >= 0)))
);

CREATE TABLE "ai_model_policy_approvals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "provider" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "sensitivity" TEXT NOT NULL,
  "dpa_reference" TEXT NOT NULL,
  "zero_data_retention" INTEGER DEFAULT 0 NOT NULL,
  "approved_by" TEXT,
  "approved_by_label" TEXT NOT NULL,
  "approved_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "revoked_at" TEXT,
  "revoked_by_label" TEXT,
  CONSTRAINT "ai_model_policy_approvals_pkey" PRIMARY KEY (id),
  CONSTRAINT "ai_model_policy_approvals_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "ai_model_policy_approvals_check" CHECK (((revoked_at IS NULL) OR (revoked_at >= approved_at))),
  CONSTRAINT "ai_model_policy_approvals_dpa_reference_check" CHECK ((length(trim(dpa_reference)) > 0)),
  CONSTRAINT "ai_model_policy_approvals_model_id_check" CHECK ((length(trim(model_id)) > 0)),
  CONSTRAINT "ai_model_policy_approvals_provider_check" CHECK ((provider IN ('openrouter', 'gemini', 'groq', 'mistral', 'cerebras', 'cloudflare'))),
  CONSTRAINT "ai_model_policy_approvals_sensitivity_check" CHECK ((sensitivity IN ('public', 'internal', 'confidential-financial')))
);

CREATE TABLE "ai_models" (
  "provider" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "context_tokens" INTEGER NOT NULL,
  "input_modalities" TEXT DEFAULT '["text"]' NOT NULL,
  "output_modalities" TEXT DEFAULT '["text"]' NOT NULL,
  "prompt_micro_usd_per_million" INTEGER,
  "completion_micro_usd_per_million" INTEGER,
  "is_free" INTEGER DEFAULT 0 NOT NULL,
  "data_policy_approved" INTEGER DEFAULT 0 NOT NULL,
  "source" TEXT NOT NULL,
  "fetched_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ai_models_pkey" PRIMARY KEY (provider, model_id),
  CONSTRAINT "ai_models_completion_micro_usd_per_million_check" CHECK (((completion_micro_usd_per_million IS NULL) OR (completion_micro_usd_per_million >= 0))),
  CONSTRAINT "ai_models_context_tokens_check" CHECK ((context_tokens > 0)),
  CONSTRAINT "ai_models_prompt_micro_usd_per_million_check" CHECK (((prompt_micro_usd_per_million IS NULL) OR (prompt_micro_usd_per_million >= 0))),
  CONSTRAINT "ai_models_source_check" CHECK ((source IN ('catalog', 'configured')))
);

CREATE TABLE "ai_response_cache" (
  "organization_id" TEXT NOT NULL,
  "cache_hash" TEXT NOT NULL,
  "task_class" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "response_text" TEXT NOT NULL,
  "expires_at" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ai_response_cache_pkey" PRIMARY KEY (organization_id, cache_hash),
  CONSTRAINT "ai_response_cache_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "ai_usage" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "actor_user_id" TEXT,
  "task_class" TEXT NOT NULL,
  "sensitivity" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model_id" TEXT NOT NULL,
  "prompt_tokens" INTEGER,
  "completion_tokens" INTEGER,
  "cost_micro_usd" INTEGER,
  "status" TEXT NOT NULL,
  "latency_ms" INTEGER,
  "error" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ai_usage_pkey" PRIMARY KEY (id),
  CONSTRAINT "ai_usage_actor_user_id_fkey" FOREIGN KEY (actor_user_id) REFERENCES users(id),
  CONSTRAINT "ai_usage_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "ai_usage_sensitivity_check" CHECK ((sensitivity IN ('public', 'internal', 'confidential-financial'))),
  CONSTRAINT "ai_usage_status_check" CHECK ((status IN ('success', 'error', 'cache_hit', 'blocked'))),
  CONSTRAINT "ai_usage_task_class_check" CHECK ((task_class IN ('classification', 'extraction', 'reasoning', 'document-vision', 'legal-research', 'high-risk-verification')))
);

CREATE TABLE "alert_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "kind" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "channels" TEXT DEFAULT '{}' NOT NULL,
  "suppressed" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "alert_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "alert_events_kind_check" CHECK ((kind IN ('job-failed', 'backup-stale', 'health-degraded', 'operator-dead-letter', 'test', 'autonomy-suspended'))),
  CONSTRAINT "alert_events_severity_check" CHECK ((severity IN ('warning', 'critical')))
);

CREATE TABLE "annual_tax_adjustments" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "form" TEXT NOT NULL,
  "tax_year" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "justification" TEXT NOT NULL,
  "evidence_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "annual_tax_adjustments_pkey" PRIMARY KEY (id),
  CONSTRAINT "annual_tax_adjustments_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "annual_tax_adjustments_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "annual_tax_adjustments_amount_minor_check" CHECK ((amount_minor >= 0)),
  CONSTRAINT "annual_tax_adjustments_form_check" CHECK ((form IN ('cit-8', 'pit-36', 'pit-36l', 'pit-28'))),
  CONSTRAINT "annual_tax_adjustments_justification_check" CHECK ((length(trim(justification)) >= 3)),
  CONSTRAINT "annual_tax_adjustments_kind_check" CHECK ((kind IN ('nkup', 'exempt-income', 'other-deduction', 'capital-revenue', 'capital-cost', 'zus-social', 'zus-health', 'relief', 'advance-paid', 'revenue-rate'))),
  CONSTRAINT "annual_tax_adjustments_tax_year_check" CHECK (((tax_year >= 2000) AND (tax_year <= 2100)))
);

CREATE TABLE "annual_tax_returns" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "form" TEXT NOT NULL,
  "tax_year" INTEGER NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "parent_id" TEXT,
  "correction_reason" TEXT,
  "payload" TEXT NOT NULL,
  "prepared_by" TEXT,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "filed_at" TEXT,
  "upo_document_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "annual_tax_returns_organization_id_form_tax_year_version_key" UNIQUE (organization_id, form, tax_year, version),
  CONSTRAINT "annual_tax_returns_pkey" PRIMARY KEY (id),
  CONSTRAINT "annual_tax_returns_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "annual_tax_returns_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "annual_tax_returns_parent_id_fkey" FOREIGN KEY (parent_id, organization_id) REFERENCES annual_tax_returns(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "annual_tax_returns_prepared_by_fkey" FOREIGN KEY (prepared_by) REFERENCES users(id),
  CONSTRAINT "annual_tax_returns_upo_document_id_fkey" FOREIGN KEY (upo_document_id, organization_id) REFERENCES documents(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "annual_tax_returns_form_check" CHECK ((form IN ('cit-8', 'pit-36', 'pit-36l', 'pit-28'))),
  CONSTRAINT "annual_tax_returns_status_check" CHECK ((status IN ('draft', 'approved', 'filed'))),
  CONSTRAINT "annual_tax_returns_tax_year_check" CHECK (((tax_year >= 2000) AND (tax_year <= 2100))),
  CONSTRAINT "annual_tax_returns_version_check" CHECK ((version >= 1))
);

CREATE TABLE "api_idempotency" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "api_key_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "request_hash" TEXT NOT NULL,
  "response_status" INTEGER,
  "response_body" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "status" TEXT DEFAULT 'completed' NOT NULL,
  "claimed_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "api_idempotency_organization_id_api_key_id_idempotency_key__key" UNIQUE (organization_id, api_key_id, idempotency_key, method, path),
  CONSTRAINT "api_idempotency_pkey" PRIMARY KEY (id),
  CONSTRAINT "api_idempotency_api_key_id_fkey" FOREIGN KEY (api_key_id, organization_id) REFERENCES api_keys(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "api_idempotency_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "api_idempotency_status_check" CHECK ((status IN ('in_progress', 'completed')))
);

CREATE TABLE "api_keys" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "scopes" TEXT NOT NULL,
  "ip_allowlist" TEXT DEFAULT '{}' NOT NULL,
  "expires_at" TEXT,
  "revoked_at" TEXT,
  "last_used_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "api_keys_prefix_key" UNIQUE (prefix),
  CONSTRAINT "api_keys_pkey" PRIMARY KEY (id),
  CONSTRAINT "api_keys_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "api_keys_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "api_keys_scopes_check" CHECK ((json_array_length(scopes) > 0))
);

CREATE TABLE "audit_events" (
  "organization_id" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "details" TEXT DEFAULT '{}' NOT NULL,
  "previous_hash" TEXT NOT NULL,
  "hash" TEXT NOT NULL,
  "occurred_at" TEXT NOT NULL,
  CONSTRAINT "audit_events_pkey" PRIMARY KEY (organization_id, sequence),
  CONSTRAINT "audit_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "auth_audit_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT,
  "organization_id" TEXT,
  "actor_user_id" TEXT,
  "action" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "details" TEXT DEFAULT '{}' NOT NULL,
  "ip_address" TEXT,
  "user_agent" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "auth_audit_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "auth_audit_events_actor_user_id_fkey" FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "auth_audit_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
  CONSTRAINT "auth_audit_events_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE "auth_tokens" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "purpose" TEXT NOT NULL,
  "user_id" TEXT,
  "organization_id" TEXT,
  "email" TEXT COLLATE NOCASE NOT NULL,
  "token_hash" TEXT NOT NULL,
  "payload" TEXT DEFAULT '{}' NOT NULL,
  "expires_at" TEXT NOT NULL,
  "consumed_at" TEXT,
  "revoked_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "auth_tokens_token_hash_key" UNIQUE (token_hash),
  CONSTRAINT "auth_tokens_pkey" PRIMARY KEY (id),
  CONSTRAINT "auth_tokens_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "auth_tokens_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT "auth_tokens_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT "auth_tokens_check" CHECK ((((purpose = 'invitation') AND (organization_id IS NOT NULL)) OR ((purpose <> 'invitation') AND (user_id IS NOT NULL)))),
  CONSTRAINT "auth_tokens_purpose_check" CHECK ((purpose IN ('email_verification', 'password_reset', 'invitation')))
);

CREATE TABLE "automation_takeovers" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "created_by" TEXT NOT NULL,
  "lookup_kind" TEXT NOT NULL,
  "lookup_value" TEXT NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "error" TEXT,
  "proposed" TEXT DEFAULT '{}' NOT NULL,
  "sources" TEXT DEFAULT '[]' NOT NULL,
  "accepted_organization_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "automation_takeovers_pkey" PRIMARY KEY (id),
  CONSTRAINT "automation_takeovers_accepted_organization_id_fkey" FOREIGN KEY (accepted_organization_id) REFERENCES organizations(id),
  CONSTRAINT "automation_takeovers_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "automation_takeovers_lookup_kind_check" CHECK ((lookup_kind IN ('nip', 'krs'))),
  CONSTRAINT "automation_takeovers_status_check" CHECK ((status IN ('draft', 'accepted', 'rejected', 'failed')))
);

CREATE TABLE "autonomy_settings" (
  "organization_id" TEXT NOT NULL,
  "enabled" INTEGER DEFAULT 0 NOT NULL,
  "paused_until" TEXT,
  "pause_reason" TEXT,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "autonomy_level" INTEGER DEFAULT 2 NOT NULL,
  CONSTRAINT "autonomy_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "autonomy_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "autonomy_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "autonomy_settings_autonomy_level_check" CHECK (((autonomy_level >= 0) AND (autonomy_level <= 5)))
);

CREATE TABLE "backup_runs" (
  "id" TEXT NOT NULL,
  "status" TEXT DEFAULT 'running' NOT NULL,
  "trigger" TEXT NOT NULL,
  "target_kind" TEXT NOT NULL,
  "dump_key" TEXT,
  "manifest_key" TEXT,
  "size_bytes" INTEGER,
  "sha256" TEXT,
  "migration_version" INTEGER,
  "encrypted" INTEGER DEFAULT 0 NOT NULL,
  "error" TEXT,
  "started_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "finished_at" TEXT,
  CONSTRAINT "backup_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "backup_runs_size_bytes_check" CHECK (((size_bytes IS NULL) OR (size_bytes >= 0))),
  CONSTRAINT "backup_runs_status_check" CHECK ((status IN ('running', 'done', 'failed'))),
  CONSTRAINT "backup_runs_target_kind_check" CHECK ((target_kind IN ('s3', 'local')))
);

CREATE TABLE "bank_accounts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT,
  "external_account_id" TEXT,
  "iban_masked" TEXT,
  "iban_hash" TEXT,
  "name" TEXT,
  "nature" TEXT,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "balance_minor" INTEGER,
  "available_balance_minor" INTEGER,
  "balance_updated_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "balance_source" TEXT,
  "is_foreign_currency" INTEGER DEFAULT 0 NOT NULL,
  "last_transaction_at" TEXT,
  CONSTRAINT "bank_accounts_connection_id_external_account_id_key" UNIQUE (connection_id, external_account_id),
  CONSTRAINT "bank_accounts_pkey" PRIMARY KEY (id),
  CONSTRAINT "bank_accounts_connection_id_fkey" FOREIGN KEY (connection_id, organization_id) REFERENCES bank_connections(id, organization_id),
  CONSTRAINT "bank_accounts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "bank_category_corrections" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "transaction_id" TEXT NOT NULL,
  "counterparty_name" TEXT,
  "title" TEXT DEFAULT '' NOT NULL,
  "from_category" TEXT NOT NULL,
  "to_category" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "bank_category_corrections_pkey" PRIMARY KEY (id),
  CONSTRAINT "bank_category_corrections_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "bank_category_corrections_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "bank_category_corrections_transaction_id_fkey" FOREIGN KEY (transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id)
);

CREATE TABLE "bank_category_rules" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "match_kind" TEXT NOT NULL,
  "match_value" TEXT NOT NULL,
  "display_value" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "origin" TEXT DEFAULT 'user-correction' NOT NULL,
  "evidence_count" INTEGER DEFAULT 1 NOT NULL,
  "hit_count" INTEGER DEFAULT 0 NOT NULL,
  "shadow_hit_count" INTEGER DEFAULT 0 NOT NULL,
  "shadow_agree_count" INTEGER DEFAULT 0 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "bank_category_rules_organization_id_match_kind_match_value__key" UNIQUE (organization_id, match_kind, match_value, category),
  CONSTRAINT "bank_category_rules_pkey" PRIMARY KEY (id),
  CONSTRAINT "bank_category_rules_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "bank_category_rules_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "bank_category_rules_category_check" CHECK ((category IN ('zus', 'tax_office', 'payroll', 'bank_fees', 'own_transfer', 'other'))),
  CONSTRAINT "bank_category_rules_evidence_count_check" CHECK ((evidence_count >= 0)),
  CONSTRAINT "bank_category_rules_hit_count_check" CHECK ((hit_count >= 0)),
  CONSTRAINT "bank_category_rules_match_kind_check" CHECK ((match_kind IN ('counterparty_name', 'title_contains', 'counterparty_account'))),
  CONSTRAINT "bank_category_rules_origin_check" CHECK ((origin IN ('user-correction', 'learning-proposal', 'manual'))),
  CONSTRAINT "bank_category_rules_shadow_agree_count_check" CHECK ((shadow_agree_count >= 0)),
  CONSTRAINT "bank_category_rules_shadow_hit_count_check" CHECK ((shadow_hit_count >= 0)),
  CONSTRAINT "bank_category_rules_status_check" CHECK ((status IN ('active', 'shadow', 'disabled')))
);

CREATE TABLE "bank_connections" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "provider_customer_id" TEXT,
  "external_connection_id" TEXT,
  "provider_name" TEXT,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "consent_expires_at" TEXT,
  "last_sync_at" TEXT,
  "last_error" TEXT,
  "encrypted_provider_secret" TEXT,
  "consent_state_hash" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "consent_granted_at" TEXT,
  "consent_expires_estimated" INTEGER DEFAULT 0 NOT NULL,
  "sync_interval_hours" INTEGER DEFAULT 24 NOT NULL,
  "next_sync_at" TEXT,
  "sync_failures" INTEGER DEFAULT 0 NOT NULL,
  "last_sync_status" TEXT,
  CONSTRAINT "bank_connections_provider_external_connection_id_key" UNIQUE (provider, external_connection_id),
  CONSTRAINT "bank_connections_pkey" PRIMARY KEY (id),
  CONSTRAINT "bank_connections_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "bank_connections_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "bank_connections_last_sync_status_check" CHECK (((last_sync_status IS NULL) OR (last_sync_status IN ('ok', 'error')))),
  CONSTRAINT "bank_connections_status_check" CHECK ((status IN ('pending', 'active', 'expired', 'error', 'revoked'))),
  CONSTRAINT "bank_connections_sync_failures_check" CHECK ((sync_failures >= 0)),
  CONSTRAINT "bank_connections_sync_interval_hours_check" CHECK (((sync_interval_hours >= 6) AND (sync_interval_hours <= 168)))
);

CREATE TABLE "bank_sync_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "report" TEXT DEFAULT '{}' NOT NULL,
  "error" TEXT,
  "started_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "finished_at" TEXT,
  CONSTRAINT "bank_sync_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "bank_sync_runs_connection_id_fkey" FOREIGN KEY (connection_id, organization_id) REFERENCES bank_connections(id, organization_id),
  CONSTRAINT "bank_sync_runs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "bank_sync_runs_status_check" CHECK ((status IN ('ok', 'error'))),
  CONSTRAINT "bank_sync_runs_trigger_check" CHECK ((trigger IN ('manual', 'operator', 'webhook', 'consent')))
);

CREATE TABLE "bank_transactions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "external_id" TEXT,
  "dedupe_hash" TEXT NOT NULL,
  "booking_date" TEXT NOT NULL,
  "value_date" TEXT,
  "amount_minor" INTEGER NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "counterparty_name" TEXT,
  "counterparty_account_masked" TEXT,
  "title" TEXT DEFAULT '' NOT NULL,
  "category" TEXT DEFAULT 'other' NOT NULL,
  "match_status" TEXT DEFAULT 'unmatched' NOT NULL,
  "source" TEXT NOT NULL,
  "source_document_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "category_source" TEXT DEFAULT 'builtin' NOT NULL,
  "category_rule_id" TEXT,
  "cross_source_hash" TEXT,
  CONSTRAINT "bank_transactions_account_id_external_id_key" UNIQUE (account_id, external_id),
  CONSTRAINT "bank_transactions_pkey" PRIMARY KEY (id),
  CONSTRAINT "bank_transactions_account_id_fkey" FOREIGN KEY (account_id, organization_id) REFERENCES bank_accounts(id, organization_id),
  CONSTRAINT "bank_transactions_category_rule_id_fkey" FOREIGN KEY (category_rule_id, organization_id) REFERENCES bank_category_rules(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "bank_transactions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "bank_transactions_source_document_id_fkey" FOREIGN KEY (source_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "bank_transactions_amount_minor_check" CHECK ((amount_minor <> 0)),
  CONSTRAINT "bank_transactions_category_check" CHECK ((category IN ('zus', 'tax_office', 'payroll', 'bank_fees', 'own_transfer', 'other'))),
  CONSTRAINT "bank_transactions_category_source_check" CHECK ((category_source IN ('builtin', 'learned-rule', 'user'))),
  CONSTRAINT "bank_transactions_match_status_check" CHECK ((match_status IN ('unmatched', 'proposed', 'confirmed', 'rejected')))
);

CREATE TABLE "bank_webhook_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "provider" TEXT NOT NULL,
  "external_connection_id" TEXT,
  "organization_id" TEXT,
  "event_type" TEXT NOT NULL,
  "payload_hash" TEXT NOT NULL,
  "signature_valid" INTEGER DEFAULT 0 NOT NULL,
  "status" TEXT NOT NULL,
  "detail" TEXT,
  "received_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "bank_webhook_events_provider_payload_hash_key" UNIQUE (provider, payload_hash),
  CONSTRAINT "bank_webhook_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "bank_webhook_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "bank_webhook_events_status_check" CHECK ((status IN ('processed', 'ignored', 'rejected', 'error')))
);

CREATE TABLE "base_connections" (
  "organization_id" TEXT NOT NULL,
  "token_encrypted" TEXT,
  "inventory_id" INTEGER,
  "stock_source" TEXT DEFAULT 'manual' NOT NULL,
  "status" TEXT DEFAULT 'not_configured' NOT NULL,
  "last_error" TEXT,
  "last_sync_at" TEXT,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "base_connections_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "base_connections_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "base_connections_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "base_connections_status_check" CHECK ((status IN ('not_configured', 'connected', 'error'))),
  CONSTRAINT "base_connections_stock_source_check" CHECK ((stock_source IN ('saldo', 'base', 'manual')))
);

CREATE TABLE "base_external_records" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "external_type" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  "saldo_invoice_id" TEXT,
  "payload_hash" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "base_external_records_organization_id_external_type_externa_key" UNIQUE (organization_id, external_type, external_id),
  CONSTRAINT "base_external_records_pkey" PRIMARY KEY (id),
  CONSTRAINT "base_external_records_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "base_external_records_saldo_invoice_id_fkey" FOREIGN KEY (saldo_invoice_id) REFERENCES sales_invoices(id),
  CONSTRAINT "base_external_records_external_type_check" CHECK ((external_type IN ('order', 'invoice')))
);

CREATE TABLE "base_stock_conflicts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "saldo_quantity_milli" INTEGER NOT NULL,
  "base_quantity_milli" INTEGER NOT NULL,
  "resolution" TEXT,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "resolved_at" TEXT,
  "resolved_by" TEXT,
  CONSTRAINT "base_stock_conflicts_pkey" PRIMARY KEY (id),
  CONSTRAINT "base_stock_conflicts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "base_stock_conflicts_resolved_by_fkey" FOREIGN KEY (resolved_by) REFERENCES users(id),
  CONSTRAINT "base_stock_conflicts_resolution_check" CHECK ((resolution IN ('saldo', 'base'))),
  CONSTRAINT "base_stock_conflicts_status_check" CHECK ((status IN ('open', 'resolved')))
);

CREATE TABLE "base_sync_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "fetched" INTEGER DEFAULT 0 NOT NULL,
  "created_count" INTEGER DEFAULT 0 NOT NULL,
  "duplicates" INTEGER DEFAULT 0 NOT NULL,
  "conflicts" INTEGER DEFAULT 0 NOT NULL,
  "detail" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "base_sync_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "base_sync_runs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "base_sync_runs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "base_sync_runs_kind_check" CHECK ((kind IN ('orders', 'invoices', 'stock', 'full'))),
  CONSTRAINT "base_sync_runs_status_check" CHECK ((status IN ('ok', 'error', 'not_configured')))
);

CREATE TABLE "billing_customers" (
  "organization_id" TEXT NOT NULL,
  "stripe_customer_id" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "billing_customers_stripe_customer_id_key" UNIQUE (stripe_customer_id),
  CONSTRAINT "billing_customers_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "billing_customers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE TABLE "billing_dispute_steps" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "dispute_id" TEXT NOT NULL,
  "step_key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "sort_order" INTEGER NOT NULL,
  "done" INTEGER DEFAULT 0 NOT NULL,
  "done_by" TEXT,
  "done_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "billing_dispute_steps_dispute_id_step_key_key" UNIQUE (dispute_id, step_key),
  CONSTRAINT "billing_dispute_steps_pkey" PRIMARY KEY (id),
  CONSTRAINT "billing_dispute_steps_dispute_id_fkey" FOREIGN KEY (dispute_id) REFERENCES billing_disputes(id) ON DELETE CASCADE,
  CONSTRAINT "billing_dispute_steps_done_by_fkey" FOREIGN KEY (done_by) REFERENCES users(id)
);

CREATE TABLE "billing_disputes" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "stripe_dispute_id" TEXT NOT NULL,
  "stripe_charge_id" TEXT,
  "stripe_payment_intent_id" TEXT,
  "organization_id" TEXT,
  "amount_minor" INTEGER,
  "currency" TEXT DEFAULT 'pln' NOT NULL,
  "reason" TEXT,
  "stripe_status" TEXT NOT NULL,
  "evidence_due_by" TEXT,
  "evidence_due_date" TEXT,
  "deadline_kind" TEXT DEFAULT 'official' NOT NULL,
  "internal_status" TEXT DEFAULT 'new' NOT NULL,
  "outcome" TEXT,
  "note" TEXT,
  "last_event_type" TEXT,
  "last_event_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "billing_disputes_stripe_dispute_id_key" UNIQUE (stripe_dispute_id),
  CONSTRAINT "billing_disputes_pkey" PRIMARY KEY (id),
  CONSTRAINT "billing_disputes_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "billing_disputes_deadline_kind_check" CHECK ((deadline_kind IN ('statutory', 'official', 'contractual', 'internal', 'predicted'))),
  CONSTRAINT "billing_disputes_internal_status_check" CHECK ((internal_status IN ('new', 'in_preparation', 'evidence_submitted', 'closed'))),
  CONSTRAINT "billing_disputes_outcome_check" CHECK ((outcome IN ('won', 'lost')))
);

CREATE TABLE "billing_events" (
  "stripe_event_id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "organization_id" TEXT,
  "payload" TEXT NOT NULL,
  "processed_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "billing_events_pkey" PRIMARY KEY (stripe_event_id),
  CONSTRAINT "billing_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL
);

CREATE TABLE "billing_invoices" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "stripe_invoice_id" TEXT NOT NULL,
  "stripe_subscription_id" TEXT,
  "number" TEXT,
  "status" TEXT NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "net_minor" INTEGER,
  "vat_minor" INTEGER,
  "gross_minor" INTEGER,
  "amount_paid_minor" INTEGER,
  "hosted_invoice_url" TEXT,
  "invoice_pdf_url" TEXT,
  "period_start" TEXT,
  "period_end" TEXT,
  "issued_at" TEXT,
  "paid_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "last_stripe_event_at" TEXT,
  CONSTRAINT "billing_invoices_stripe_invoice_id_key" UNIQUE (stripe_invoice_id),
  CONSTRAINT "billing_invoices_pkey" PRIMARY KEY (id),
  CONSTRAINT "billing_invoices_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE TABLE "briefing_settings" (
  "organization_id" TEXT NOT NULL,
  "enabled" INTEGER DEFAULT 1 NOT NULL,
  "local_time" TEXT DEFAULT '07:00' NOT NULL,
  "timezone" TEXT DEFAULT 'Europe/Warsaw' NOT NULL,
  "channels" TEXT DEFAULT '["in_app"]' NOT NULL,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "briefing_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "briefing_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "briefing_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "briefing_settings_local_time_check" CHECK (((local_time GLOB '[01][0-9]:[0-5][0-9]' OR local_time GLOB '2[0-3]:[0-5][0-9]')))
);

CREATE TABLE "briefings" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "briefing_date" TEXT NOT NULL,
  "timezone" TEXT NOT NULL,
  "status" TEXT DEFAULT 'generated' NOT NULL,
  "headline" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "markdown" TEXT NOT NULL,
  "delivery_channel" TEXT DEFAULT 'in_app' NOT NULL,
  "delivery_error" TEXT,
  "generated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "delivered_at" TEXT,
  CONSTRAINT "briefings_organization_id_briefing_date_key" UNIQUE (organization_id, briefing_date),
  CONSTRAINT "briefings_pkey" PRIMARY KEY (id),
  CONSTRAINT "briefings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "briefings_delivery_channel_check" CHECK ((delivery_channel IN ('in_app', 'email'))),
  CONSTRAINT "briefings_status_check" CHECK ((status IN ('generated', 'delivered', 'failed')))
);

CREATE TABLE "budget_account_mappings" (
  "organization_id" TEXT NOT NULL,
  "account_code" TEXT NOT NULL,
  "cost_center_id" TEXT,
  "category" TEXT NOT NULL,
  "cost_behavior" TEXT DEFAULT 'na' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "budget_account_mappings_pkey" PRIMARY KEY (organization_id, account_code),
  CONSTRAINT "budget_account_mappings_cost_center_id_organization_id_fkey" FOREIGN KEY (cost_center_id, organization_id) REFERENCES cost_centers(id, organization_id),
  CONSTRAINT "budget_account_mappings_organization_id_account_code_fkey" FOREIGN KEY (organization_id, account_code) REFERENCES accounts(organization_id, code),
  CONSTRAINT "budget_account_mappings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "budget_account_mappings_category_check" CHECK ((category IN ('revenue', 'operating_cost', 'capex', 'other_income', 'other_cost'))),
  CONSTRAINT "budget_account_mappings_cost_behavior_check" CHECK ((cost_behavior IN ('fixed', 'variable', 'na')))
);

CREATE TABLE "budget_actual_entries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "cost_center_id" TEXT,
  "category" TEXT NOT NULL,
  "account_code" TEXT,
  "entry_date" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "document_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "budget_actual_entries_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "budget_actual_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "budget_actual_entries_cost_center_id_organization_id_fkey" FOREIGN KEY (cost_center_id, organization_id) REFERENCES cost_centers(id, organization_id),
  CONSTRAINT "budget_actual_entries_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "budget_actual_entries_document_id_organization_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "budget_actual_entries_organization_id_account_code_fkey" FOREIGN KEY (organization_id, account_code) REFERENCES accounts(organization_id, code),
  CONSTRAINT "budget_actual_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "budget_actual_entries_category_check" CHECK ((category IN ('revenue', 'operating_cost', 'capex', 'other_income', 'other_cost'))),
  CONSTRAINT "budget_actual_entries_check" CHECK (((source <> 'document') OR (document_id IS NOT NULL))),
  CONSTRAINT "budget_actual_entries_source_check" CHECK ((source IN ('manual', 'document')))
);

CREATE TABLE "budget_expense_checks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "budget_id" TEXT NOT NULL,
  "cost_center_id" TEXT,
  "category" TEXT NOT NULL,
  "month" INTEGER NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "planned_ytd_minor" INTEGER NOT NULL,
  "actual_ytd_minor" INTEGER NOT NULL,
  "remaining_minor" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "justification" TEXT,
  "requested_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "budget_expense_checks_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "budget_expense_checks_pkey" PRIMARY KEY (id),
  CONSTRAINT "budget_expense_checks_budget_id_organization_id_fkey" FOREIGN KEY (budget_id, organization_id) REFERENCES budgets(id, organization_id),
  CONSTRAINT "budget_expense_checks_cost_center_id_organization_id_fkey" FOREIGN KEY (cost_center_id, organization_id) REFERENCES cost_centers(id, organization_id),
  CONSTRAINT "budget_expense_checks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "budget_expense_checks_requested_by_fkey" FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT "budget_expense_checks_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "budget_expense_checks_category_check" CHECK ((category IN ('revenue', 'operating_cost', 'capex', 'other_income', 'other_cost'))),
  CONSTRAINT "budget_expense_checks_check" CHECK (((status <> 'soft_block_justified') OR ((justification IS NOT NULL) AND (length(trim(justification)) >= 10)))),
  CONSTRAINT "budget_expense_checks_month_check" CHECK (((month >= 1) AND (month <= 12))),
  CONSTRAINT "budget_expense_checks_planned_ytd_minor_check" CHECK ((planned_ytd_minor >= 0)),
  CONSTRAINT "budget_expense_checks_status_check" CHECK ((status IN ('within_budget', 'soft_block_justified')))
);

CREATE TABLE "budget_lines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "budget_id" TEXT NOT NULL,
  "cost_center_id" TEXT,
  "category" TEXT NOT NULL,
  "account_code" TEXT,
  "month" INTEGER NOT NULL,
  "planned_minor" INTEGER NOT NULL,
  "cost_behavior" TEXT DEFAULT 'na' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "budget_lines_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "budget_lines_pkey" PRIMARY KEY (id),
  CONSTRAINT "budget_lines_budget_id_organization_id_fkey" FOREIGN KEY (budget_id, organization_id) REFERENCES budgets(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "budget_lines_cost_center_id_organization_id_fkey" FOREIGN KEY (cost_center_id, organization_id) REFERENCES cost_centers(id, organization_id),
  CONSTRAINT "budget_lines_organization_id_account_code_fkey" FOREIGN KEY (organization_id, account_code) REFERENCES accounts(organization_id, code),
  CONSTRAINT "budget_lines_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "budget_lines_category_check" CHECK ((category IN ('revenue', 'operating_cost', 'capex', 'other_income', 'other_cost'))),
  CONSTRAINT "budget_lines_cost_behavior_check" CHECK ((cost_behavior IN ('fixed', 'variable', 'na'))),
  CONSTRAINT "budget_lines_month_check" CHECK (((month >= 1) AND (month <= 12))),
  CONSTRAINT "budget_lines_planned_minor_check" CHECK ((planned_minor >= 0))
);

CREATE TABLE "budgets" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "fiscal_year" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "parent_budget_id" TEXT,
  "alert_threshold_bps" INTEGER DEFAULT 9000 NOT NULL,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "budgets_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "budgets_organization_id_fiscal_year_name_version_key" UNIQUE (organization_id, fiscal_year, name, version),
  CONSTRAINT "budgets_pkey" PRIMARY KEY (id),
  CONSTRAINT "budgets_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "budgets_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "budgets_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "budgets_parent_budget_id_organization_id_fkey" FOREIGN KEY (parent_budget_id, organization_id) REFERENCES budgets(id, organization_id),
  CONSTRAINT "budgets_alert_threshold_bps_check" CHECK (((alert_threshold_bps >= 1) AND (alert_threshold_bps <= 20000))),
  CONSTRAINT "budgets_check" CHECK (((approved_by IS NULL) = (approved_at IS NULL))),
  CONSTRAINT "budgets_check1" CHECK (((status <> 'approved') OR (approved_at IS NOT NULL))),
  CONSTRAINT "budgets_fiscal_year_check" CHECK (((fiscal_year >= 1990) AND (fiscal_year <= 2100))),
  CONSTRAINT "budgets_status_check" CHECK ((status IN ('draft', 'approved', 'archived'))),
  CONSTRAINT "budgets_version_check" CHECK ((version >= 1))
);

CREATE TABLE "business_trips" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT,
  "employee_id" TEXT,
  "traveler_label" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "country_code" TEXT DEFAULT 'PL' NOT NULL,
  "transport" TEXT DEFAULT 'car' NOT NULL,
  "vehicle_id" TEXT,
  "starts_at" TEXT NOT NULL,
  "ends_at" TEXT NOT NULL,
  "advance_minor" INTEGER DEFAULT 0 NOT NULL,
  "advance_currency" TEXT DEFAULT 'PLN' NOT NULL,
  "status" TEXT DEFAULT 'planned' NOT NULL,
  "settlement" TEXT,
  "settled_at" TEXT,
  "settled_by" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "business_trips_pkey" PRIMARY KEY (id),
  CONSTRAINT "business_trips_case_id_fkey" FOREIGN KEY (case_id) REFERENCES cases(id),
  CONSTRAINT "business_trips_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "business_trips_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES employees(id),
  CONSTRAINT "business_trips_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "business_trips_settled_by_fkey" FOREIGN KEY (settled_by) REFERENCES users(id),
  CONSTRAINT "business_trips_vehicle_id_fkey" FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  CONSTRAINT "business_trips_advance_minor_check" CHECK ((advance_minor >= 0)),
  CONSTRAINT "business_trips_check" CHECK ((ends_at > starts_at)),
  CONSTRAINT "business_trips_status_check" CHECK ((status IN ('planned', 'in_progress', 'settled', 'cancelled'))),
  CONSTRAINT "business_trips_transport_check" CHECK ((transport IN ('car', 'train', 'plane', 'bus', 'other')))
);

CREATE TABLE "case_alerts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "deadline_id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "level" TEXT NOT NULL,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "detail" TEXT,
  "scheduled_for" TEXT NOT NULL,
  "sent_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "case_alerts_deadline_id_channel_level_scheduled_for_key" UNIQUE (deadline_id, channel, level, scheduled_for),
  CONSTRAINT "case_alerts_pkey" PRIMARY KEY (id),
  CONSTRAINT "case_alerts_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "case_alerts_deadline_id_fkey" FOREIGN KEY (deadline_id, organization_id) REFERENCES case_deadlines(id, organization_id),
  CONSTRAINT "case_alerts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "case_alerts_channel_check" CHECK ((channel IN ('in_app', 'email', 'push'))),
  CONSTRAINT "case_alerts_level_check" CHECK ((level IN ('reminder', 'due_soon', 'overdue', 'escalation'))),
  CONSTRAINT "case_alerts_status_check" CHECK ((status IN ('pending', 'sent', 'failed', 'skipped_not_configured')))
);

CREATE TABLE "case_checklist_items" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "required" INTEGER DEFAULT 1 NOT NULL,
  "status" TEXT DEFAULT 'missing' NOT NULL,
  "document_id" TEXT,
  "sort_order" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "case_checklist_items_pkey" PRIMARY KEY (id),
  CONSTRAINT "case_checklist_items_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "case_checklist_items_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "case_checklist_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "case_checklist_items_status_check" CHECK ((status IN ('missing', 'attached', 'not_applicable')))
);

CREATE TABLE "case_deadlines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "due_date" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "confirmed" INTEGER DEFAULT 0 NOT NULL,
  "source" TEXT,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "case_deadlines_pkey" PRIMARY KEY (id),
  CONSTRAINT "case_deadlines_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "case_deadlines_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "case_deadlines_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "case_deadlines_kind_check" CHECK ((kind IN ('statutory', 'official', 'contractual', 'internal', 'predicted'))),
  CONSTRAINT "case_deadlines_status_check" CHECK ((status IN ('open', 'done', 'missed', 'cancelled')))
);

CREATE TABLE "case_documents" (
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "document_id" TEXT NOT NULL,
  "role" TEXT DEFAULT 'attachment' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "case_documents_pkey" PRIMARY KEY (case_id, document_id, role),
  CONSTRAINT "case_documents_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "case_documents_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "case_documents_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "case_documents_role_check" CHECK ((role IN ('source', 'attachment', 'draft', 'evidence')))
);

CREATE TABLE "case_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "detail" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "case_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "case_events_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "case_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "case_events_kind_check" CHECK ((kind IN ('created', 'classified', 'status', 'decision', 'deadline', 'step', 'document', 'message', 'escalation', 'automation', 'note')))
);

CREATE TABLE "case_steps" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "detail" TEXT,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "sort_order" INTEGER DEFAULT 0 NOT NULL,
  "due_date" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "completed_at" TEXT,
  CONSTRAINT "case_steps_pkey" PRIMARY KEY (id),
  CONSTRAINT "case_steps_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "case_steps_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "case_steps_status_check" CHECK ((status IN ('pending', 'in_progress', 'done', 'blocked', 'skipped')))
);

CREATE TABLE "cases" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "institution" TEXT,
  "institution_kind" TEXT,
  "status" TEXT DEFAULT 'new' NOT NULL,
  "priority" TEXT DEFAULT 'normal' NOT NULL,
  "summary" TEXT,
  "classification" TEXT DEFAULT '{}' NOT NULL,
  "source_document_id" TEXT,
  "automation_paused" INTEGER DEFAULT 0 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "closed_at" TEXT,
  "procedure_id" TEXT,
  "procedure_version" INTEGER,
  "template_data" TEXT DEFAULT '{}' NOT NULL,
  CONSTRAINT "cases_organization_id_number_key" UNIQUE (organization_id, number),
  CONSTRAINT "cases_pkey" PRIMARY KEY (id),
  CONSTRAINT "cases_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "cases_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "cases_source_document_id_fkey" FOREIGN KEY (source_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "cases_category_check" CHECK ((category IN ('taxes', 'zus', 'administration', 'consumer', 'housing', 'family', 'company', 'other'))),
  CONSTRAINT "cases_institution_kind_check" CHECK (((institution_kind IS NULL) OR (institution_kind IN ('tax-office', 'zus', 'municipality', 'court', 'bank', 'insurer', 'telecom', 'energy', 'employer', 'other')))),
  CONSTRAINT "cases_priority_check" CHECK ((priority IN ('low', 'normal', 'high', 'critical'))),
  CONSTRAINT "cases_status_check" CHECK ((status IN ('new', 'in_progress', 'waiting_user', 'waiting_institution', 'completed', 'rejected', 'escalated', 'paused')))
);

CREATE TABLE "chase_reply_templates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "language" TEXT DEFAULT 'pl' NOT NULL,
  "subject" TEXT DEFAULT '' NOT NULL,
  "body" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "chase_reply_templates_pkey" PRIMARY KEY (id),
  CONSTRAINT "chase_reply_templates_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "chase_reply_templates_body_check" CHECK ((length(trim(body)) > 0)),
  CONSTRAINT "chase_reply_templates_language_check" CHECK ((language IN ('pl', 'en'))),
  CONSTRAINT "chase_reply_templates_name_check" CHECK ((length(trim(name)) > 0))
);

CREATE TABLE "chat_conversations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "title" TEXT DEFAULT '' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "chat_conversations_pkey" PRIMARY KEY (id),
  CONSTRAINT "chat_conversations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "chat_conversations_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE "chat_messages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'text' NOT NULL,
  "body" TEXT NOT NULL,
  "payload" TEXT DEFAULT '{}' NOT NULL,
  "brain_task_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "chat_messages_pkey" PRIMARY KEY (id),
  CONSTRAINT "chat_messages_brain_task_id_fkey" FOREIGN KEY (brain_task_id) REFERENCES core_brain_tasks(id),
  CONSTRAINT "chat_messages_conversation_id_fkey" FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE,
  CONSTRAINT "chat_messages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "chat_messages_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "chat_messages_kind_check" CHECK ((kind IN ('text', 'answer', 'proposal', 'status', 'clarification'))),
  CONSTRAINT "chat_messages_role_check" CHECK ((role IN ('user', 'assistant')))
);

CREATE TABLE "collection_cases" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "sales_invoice_id" TEXT NOT NULL,
  "counterparty_id" TEXT,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "pause_reason" TEXT,
  "paused_until" TEXT,
  "dispute_note" TEXT,
  "public_healthcare_debtor" INTEGER DEFAULT 0 NOT NULL,
  "bad_debt_relief_status" TEXT DEFAULT 'none' NOT NULL,
  "bad_debt_relief_period" TEXT,
  "bad_debt_relief_vat_minor" INTEGER,
  "escalated_to" TEXT,
  "escalated_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_cases_organization_id_sales_invoice_id_key" UNIQUE (organization_id, sales_invoice_id),
  CONSTRAINT "collection_cases_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_cases_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "collection_cases_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_cases_sales_invoice_id_fkey" FOREIGN KEY (sales_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "collection_cases_bad_debt_relief_status_check" CHECK ((bad_debt_relief_status IN ('none', 'eligible', 'applied', 'reversed'))),
  CONSTRAINT "collection_cases_status_check" CHECK ((status IN ('open', 'promised', 'disputed', 'paused', 'installments', 'escalated', 'paid', 'closed')))
);

CREATE TABLE "collection_charges" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "sales_invoice_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "paid_minor" INTEGER DEFAULT 0 NOT NULL,
  "period_from" TEXT,
  "period_to" TEXT,
  "eur_amount" INTEGER,
  "fx_rate_micro" INTEGER,
  "fx_rate_date" TEXT,
  "fx_table_no" TEXT,
  "detail" TEXT DEFAULT '{}' NOT NULL,
  "document_id" TEXT,
  "proposal_id" TEXT,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "created_by" TEXT DEFAULT 'human' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_charges_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_charges_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES collection_cases(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "collection_charges_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "collection_charges_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_charges_sales_invoice_id_fkey" FOREIGN KEY (sales_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "collection_charges_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "collection_charges_kind_check" CHECK ((kind IN ('interest', 'compensation', 'cost'))),
  CONSTRAINT "collection_charges_paid_minor_check" CHECK ((paid_minor >= 0)),
  CONSTRAINT "collection_charges_status_check" CHECK ((status IN ('open', 'paid', 'cancelled')))
);

CREATE TABLE "collection_escalations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "recipient_name" TEXT,
  "package" TEXT DEFAULT '{}' NOT NULL,
  "document_id" TEXT,
  "evidence_id" TEXT,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_escalations_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_escalations_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES collection_cases(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "collection_escalations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "collection_escalations_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "collection_escalations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_escalations_status_check" CHECK ((status IN ('prepared', 'sent', 'closed'))),
  CONSTRAINT "collection_escalations_target_check" CHECK ((target IN ('external-collector', 'lawyer', 'court')))
);

CREATE TABLE "collection_installments" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "due_date" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "paid_minor" INTEGER DEFAULT 0 NOT NULL,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_installments_case_id_ordinal_key" UNIQUE (case_id, ordinal),
  CONSTRAINT "collection_installments_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_installments_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES collection_cases(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "collection_installments_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_installments_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "collection_installments_paid_minor_check" CHECK ((paid_minor >= 0)),
  CONSTRAINT "collection_installments_status_check" CHECK ((status IN ('open', 'paid', 'overdue', 'cancelled')))
);

CREATE TABLE "collection_payments" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "sales_invoice_id" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "paid_on" TEXT NOT NULL,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "bank_transaction_id" TEXT,
  "allocation" TEXT DEFAULT '{}' NOT NULL,
  "note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_payments_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_payments_bank_transaction_id_fkey" FOREIGN KEY (bank_transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id),
  CONSTRAINT "collection_payments_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES collection_cases(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "collection_payments_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "collection_payments_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_payments_sales_invoice_id_fkey" FOREIGN KEY (sales_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "collection_payments_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "collection_payments_source_check" CHECK ((source IN ('manual', 'bank')))
);

CREATE TABLE "collection_promises" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "promised_date" TEXT NOT NULL,
  "amount_minor" INTEGER,
  "note" TEXT,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "resolved_at" TEXT,
  CONSTRAINT "collection_promises_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_promises_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES collection_cases(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "collection_promises_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "collection_promises_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_promises_amount_minor_check" CHECK (((amount_minor IS NULL) OR (amount_minor > 0))),
  CONSTRAINT "collection_promises_status_check" CHECK ((status IN ('open', 'kept', 'broken', 'cancelled')))
);

CREATE TABLE "collection_reminders" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "sales_invoice_id" TEXT NOT NULL,
  "step_offset_days" INTEGER NOT NULL,
  "tone" TEXT NOT NULL,
  "scheduled_for" TEXT NOT NULL,
  "status" TEXT DEFAULT 'queued' NOT NULL,
  "recipient_email" TEXT,
  "subject" TEXT,
  "body" TEXT,
  "channel" TEXT DEFAULT 'email' NOT NULL,
  "sent_at" TEXT,
  "message_id" TEXT,
  "pcafe_operation_id" TEXT,
  "error" TEXT,
  "skip_reason" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_reminders_case_id_step_offset_days_key" UNIQUE (case_id, step_offset_days),
  CONSTRAINT "collection_reminders_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_reminders_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES collection_cases(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "collection_reminders_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_reminders_sales_invoice_id_fkey" FOREIGN KEY (sales_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "collection_reminders_channel_check" CHECK ((channel = 'email')),
  CONSTRAINT "collection_reminders_status_check" CHECK ((status IN ('queued', 'sent', 'failed', 'skipped', 'cancelled', 'pending-approval'))),
  CONSTRAINT "collection_reminders_tone_check" CHECK ((tone IN ('friendly', 'firm', 'final')))
);

CREATE TABLE "collection_sequences" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT,
  "name" TEXT NOT NULL,
  "enabled" INTEGER DEFAULT 1 NOT NULL,
  "steps" TEXT DEFAULT '[]' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_sequences_pkey" PRIMARY KEY (id),
  CONSTRAINT "collection_sequences_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "collection_sequences_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "collection_sequences_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "collection_settings" (
  "organization_id" TEXT NOT NULL,
  "enabled" INTEGER DEFAULT 0 NOT NULL,
  "interest_kind" TEXT DEFAULT 'commercial' NOT NULL,
  "include_compensation" INTEGER DEFAULT 1 NOT NULL,
  "allocation_order" TEXT DEFAULT 'costs-interest-principal' NOT NULL,
  "updated_by" TEXT,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "collection_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "collection_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "collection_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "collection_settings_allocation_order_check" CHECK ((allocation_order IN ('costs-interest-principal', 'interest-costs-principal', 'principal-interest-costs', 'principal-costs-interest'))),
  CONSTRAINT "collection_settings_interest_kind_check" CHECK ((interest_kind IN ('commercial', 'statutory')))
);

CREATE TABLE "command_proposals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'case' NOT NULL,
  "input_text" TEXT NOT NULL,
  "document_id" TEXT,
  "intent" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "institution" TEXT,
  "institution_kind" TEXT,
  "confidence" INTEGER NOT NULL,
  "evidence" TEXT DEFAULT '[]' NOT NULL,
  "detected_dates" TEXT DEFAULT '[]' NOT NULL,
  "suggested_title" TEXT NOT NULL,
  "status" TEXT DEFAULT 'awaiting_approval' NOT NULL,
  "created_case_id" TEXT,
  "created_task_id" TEXT,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "command_proposals_pkey" PRIMARY KEY (id),
  CONSTRAINT "command_proposals_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "command_proposals_created_case_id_fkey" FOREIGN KEY (created_case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "command_proposals_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "command_proposals_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "command_proposals_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "command_proposals_task_fk" FOREIGN KEY (created_task_id, organization_id) REFERENCES command_tasks(id, organization_id),
  CONSTRAINT "command_proposals_confidence_check" CHECK (((confidence >= 0) AND (confidence <= 100))),
  CONSTRAINT "command_proposals_kind_check" CHECK ((kind IN ('case', 'task'))),
  CONSTRAINT "command_proposals_status_check" CHECK ((status IN ('suggested', 'awaiting_approval', 'confirmed', 'rejected')))
);

CREATE TABLE "command_tasks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "detail" TEXT,
  "due_date" TEXT,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "source" TEXT DEFAULT 'command-center' NOT NULL,
  "case_id" TEXT,
  "created_by" TEXT,
  "completed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "command_tasks_pkey" PRIMARY KEY (id),
  CONSTRAINT "command_tasks_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "command_tasks_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "command_tasks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "command_tasks_status_check" CHECK ((status IN ('pending', 'in_progress', 'done', 'blocked', 'skipped')))
);

CREATE TABLE "company_formations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "data" TEXT DEFAULT '{}' NOT NULL,
  "articles_draft" TEXT,
  "checklist" TEXT DEFAULT '[]' NOT NULL,
  "filed_note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "company_formations_pkey" PRIMARY KEY (id),
  CONSTRAINT "company_formations_case_id_fkey" FOREIGN KEY (case_id) REFERENCES cases(id),
  CONSTRAINT "company_formations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "company_formations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "company_formations_status_check" CHECK ((status IN ('draft', 'ready', 'filed_manually', 'abandoned')))
);

CREATE TABLE "consent_records" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "organization_id" TEXT,
  "document_kind" TEXT NOT NULL,
  "document_version" TEXT NOT NULL,
  "granted" INTEGER NOT NULL,
  "source" TEXT DEFAULT 'settings' NOT NULL,
  "ip_address" TEXT,
  "user_agent" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "consent_records_pkey" PRIMARY KEY (id),
  CONSTRAINT "consent_records_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
  CONSTRAINT "consent_records_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT "consent_records_document_kind_check" CHECK ((document_kind IN ('terms', 'privacy', 'marketing'))),
  CONSTRAINT "consent_records_source_check" CHECK ((source IN ('registration', 'invitation', 'login', 'settings')))
);

CREATE TABLE "contract_obligations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "contract_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "amount_minor" INTEGER,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "due_date" TEXT NOT NULL,
  "recurrence" TEXT,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "contract_obligations_pkey" PRIMARY KEY (id),
  CONSTRAINT "contract_obligations_contract_id_fkey" FOREIGN KEY (contract_id, organization_id) REFERENCES contracts(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "contract_obligations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "contract_obligations_amount_minor_check" CHECK (((amount_minor IS NULL) OR (amount_minor >= 0))),
  CONSTRAINT "contract_obligations_kind_check" CHECK ((kind IN ('payment', 'notice', 'expiry', 'review'))),
  CONSTRAINT "contract_obligations_recurrence_check" CHECK (((recurrence IS NULL) OR (recurrence IN ('monthly', 'quarterly', 'yearly')))),
  CONSTRAINT "contract_obligations_status_check" CHECK ((status IN ('open', 'done', 'dismissed')))
);

CREATE TABLE "contract_risks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "contract_id" TEXT NOT NULL,
  "contract_version" INTEGER NOT NULL,
  "code" TEXT NOT NULL,
  "level" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "quote" TEXT DEFAULT '' NOT NULL,
  "paragraph" TEXT,
  "recommendation" TEXT NOT NULL,
  "legal_basis" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "contract_risks_pkey" PRIMARY KEY (id),
  CONSTRAINT "contract_risks_contract_id_fkey" FOREIGN KEY (contract_id, organization_id) REFERENCES contracts(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "contract_risks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "contract_risks_level_check" CHECK ((level IN ('high', 'medium', 'low', 'observation')))
);

CREATE TABLE "contract_versions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "contract_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "snapshot" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "change_note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "contract_versions_contract_id_version_key" UNIQUE (contract_id, version),
  CONSTRAINT "contract_versions_pkey" PRIMARY KEY (id),
  CONSTRAINT "contract_versions_contract_id_fkey" FOREIGN KEY (contract_id, organization_id) REFERENCES contracts(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "contract_versions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "contract_versions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "contracts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "contract_type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "counterparty_id" TEXT,
  "case_id" TEXT,
  "parent_contract_id" TEXT,
  "party_a_name" TEXT NOT NULL,
  "party_b_name" TEXT NOT NULL,
  "value_minor" INTEGER,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "start_date" TEXT,
  "end_date" TEXT,
  "notice_period_days" INTEGER,
  "notice_deadline" TEXT,
  "recurring_amount_minor" INTEGER,
  "recurring_period" TEXT,
  "payment_day" INTEGER,
  "template_id" TEXT,
  "template_version" INTEGER,
  "template_data" TEXT DEFAULT '{}' NOT NULL,
  "body" TEXT DEFAULT '' NOT NULL,
  "document_id" TEXT,
  "evidence_id" TEXT,
  "signed_at" TEXT,
  "signature_method" TEXT,
  "signature_evidence_document_id" TEXT,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "contracts_pkey" PRIMARY KEY (id),
  CONSTRAINT "contracts_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "contracts_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "contracts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "contracts_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "contracts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "contracts_parent_contract_id_fkey" FOREIGN KEY (parent_contract_id, organization_id) REFERENCES contracts(id, organization_id),
  CONSTRAINT "contracts_signature_evidence_document_id_fkey" FOREIGN KEY (signature_evidence_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "contracts_check" CHECK (((end_date IS NULL) OR (start_date IS NULL) OR (end_date >= start_date))),
  CONSTRAINT "contracts_check1" CHECK (((signed_at IS NULL) OR (signature_evidence_document_id IS NOT NULL))),
  CONSTRAINT "contracts_contract_type_check" CHECK ((contract_type IN ('lease', 'sale', 'loan', 'employment', 'mandate', 'specific-task', 'b2b', 'commercial', 'leasing', 'nda', 'power-of-attorney', 'annex', 'termination'))),
  CONSTRAINT "contracts_currency_check" CHECK ((currency IN ('PLN', 'EUR', 'USD'))),
  CONSTRAINT "contracts_notice_period_days_check" CHECK (((notice_period_days IS NULL) OR (notice_period_days >= 0))),
  CONSTRAINT "contracts_payment_day_check" CHECK (((payment_day IS NULL) OR ((payment_day >= 1) AND (payment_day <= 28)))),
  CONSTRAINT "contracts_recurring_amount_minor_check" CHECK (((recurring_amount_minor IS NULL) OR (recurring_amount_minor >= 0))),
  CONSTRAINT "contracts_recurring_period_check" CHECK (((recurring_period IS NULL) OR (recurring_period IN ('monthly', 'quarterly', 'yearly')))),
  CONSTRAINT "contracts_signature_method_check" CHECK (((signature_method IS NULL) OR (signature_method IN ('manual-evidence', 'autosignly')))),
  CONSTRAINT "contracts_status_check" CHECK ((status IN ('draft', 'negotiation', 'accepted', 'signed', 'active', 'expiring', 'terminated', 'archived'))),
  CONSTRAINT "contracts_value_minor_check" CHECK (((value_minor IS NULL) OR (value_minor >= 0)))
);

CREATE TABLE "cookie_consent_records" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "policy_version" TEXT NOT NULL,
  "functional" INTEGER DEFAULT 0 NOT NULL,
  "analytics" INTEGER DEFAULT 0 NOT NULL,
  "marketing" INTEGER DEFAULT 0 NOT NULL,
  "source" TEXT DEFAULT 'banner' NOT NULL,
  "ip_address" TEXT,
  "user_agent" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "cookie_consent_records_pkey" PRIMARY KEY (id),
  CONSTRAINT "cookie_consent_records_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT "cookie_consent_records_source_check" CHECK ((source IN ('banner', 'settings', 'footer')))
);

CREATE TABLE "core_brain_calls" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT,
  "operation" TEXT NOT NULL,
  "http_status" INTEGER,
  "error_code" TEXT,
  "latency_ms" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "core_brain_calls_pkey" PRIMARY KEY (id),
  CONSTRAINT "core_brain_calls_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "core_brain_links" (
  "organization_id" TEXT NOT NULL,
  "core_organization_id" TEXT,
  "enabled" INTEGER DEFAULT 1 NOT NULL,
  "linked_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "core_brain_links_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "core_brain_links_linked_by_fkey" FOREIGN KEY (linked_by) REFERENCES users(id),
  CONSTRAINT "core_brain_links_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "core_brain_proposals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "brain_task_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "findings" TEXT DEFAULT '[]' NOT NULL,
  "status" TEXT DEFAULT 'awaiting_approval' NOT NULL,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_task_id" TEXT,
  "feedback_status" TEXT DEFAULT 'pending' NOT NULL,
  "feedback_outcome" TEXT,
  "feedback_error" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "core_brain_proposals_brain_task_id_key" UNIQUE (brain_task_id),
  CONSTRAINT "core_brain_proposals_pkey" PRIMARY KEY (id),
  CONSTRAINT "core_brain_proposals_brain_task_id_fkey" FOREIGN KEY (brain_task_id) REFERENCES core_brain_tasks(id),
  CONSTRAINT "core_brain_proposals_created_task_id_fkey" FOREIGN KEY (created_task_id) REFERENCES command_tasks(id),
  CONSTRAINT "core_brain_proposals_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "core_brain_proposals_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "core_brain_proposals_feedback_outcome_check" CHECK (((feedback_outcome IS NULL) OR (feedback_outcome IN ('success', 'partial', 'failure')))),
  CONSTRAINT "core_brain_proposals_feedback_status_check" CHECK ((feedback_status IN ('pending', 'sent', 'failed'))),
  CONSTRAINT "core_brain_proposals_status_check" CHECK ((status IN ('awaiting_approval', 'confirmed', 'rejected')))
);

CREATE TABLE "core_brain_tasks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT,
  "core_task_id" TEXT NOT NULL,
  "template_key" TEXT NOT NULL,
  "goal" TEXT NOT NULL,
  "status" TEXT DEFAULT 'submitted' NOT NULL,
  "mission_status" TEXT,
  "verification_status" TEXT,
  "findings" TEXT DEFAULT '[]' NOT NULL,
  "forecast" TEXT,
  "error" TEXT,
  "idempotency_key" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "core_brain_tasks_organization_id_core_task_id_key" UNIQUE (organization_id, core_task_id),
  CONSTRAINT "core_brain_tasks_organization_id_idempotency_key_key" UNIQUE (organization_id, idempotency_key),
  CONSTRAINT "core_brain_tasks_pkey" PRIMARY KEY (id),
  CONSTRAINT "core_brain_tasks_case_id_fkey" FOREIGN KEY (case_id) REFERENCES cases(id),
  CONSTRAINT "core_brain_tasks_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "core_brain_tasks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "core_brain_tasks_status_check" CHECK ((status IN ('submitted', 'running', 'blocked', 'completed', 'failed')))
);

CREATE TABLE "cost_centers" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'cost' NOT NULL,
  "manager_name" TEXT,
  "is_active" INTEGER DEFAULT 1 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "cost_centers_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "cost_centers_organization_id_code_key" UNIQUE (organization_id, code),
  CONSTRAINT "cost_centers_pkey" PRIMARY KEY (id),
  CONSTRAINT "cost_centers_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "cost_centers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "cost_centers_kind_check" CHECK ((kind IN ('cost', 'profit', 'project', 'department')))
);

CREATE TABLE "counterparties" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'customer' NOT NULL,
  "name" TEXT NOT NULL,
  "nip" TEXT,
  "vat_eu" TEXT,
  "regon" TEXT,
  "krs" TEXT,
  "legal_form" TEXT,
  "country" TEXT DEFAULT 'PL' NOT NULL,
  "address_line1" TEXT,
  "address_line2" TEXT,
  "postal_code" TEXT,
  "city" TEXT,
  "email" TEXT,
  "phone" TEXT,
  "website" TEXT,
  "tags" TEXT DEFAULT '{}' NOT NULL,
  "segment" TEXT,
  "payment_terms_days" INTEGER,
  "credit_limit_minor" INTEGER,
  "credit_limit_mode" TEXT DEFAULT 'warn' NOT NULL,
  "vat_status" TEXT,
  "vat_status_checked_at" TEXT,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "merged_into_id" TEXT,
  "notes" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "pkd_code" TEXT,
  "pkd_name" TEXT,
  "registration_date" TEXT,
  "activity_status" TEXT,
  "activity_end_date" TEXT,
  "registry_source" TEXT,
  "registry_fetched_at" TEXT,
  CONSTRAINT "counterparties_pkey" PRIMARY KEY (id),
  CONSTRAINT "counterparties_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "counterparties_merged_into_id_fkey" FOREIGN KEY (merged_into_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "counterparties_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "counterparties_activity_status_check" CHECK (((activity_status IS NULL) OR (activity_status IN ('active', 'suspended', 'ended', 'unknown')))),
  CONSTRAINT "counterparties_credit_limit_minor_check" CHECK (((credit_limit_minor IS NULL) OR (credit_limit_minor >= 0))),
  CONSTRAINT "counterparties_credit_limit_mode_check" CHECK ((credit_limit_mode IN ('warn', 'block'))),
  CONSTRAINT "counterparties_kind_check" CHECK ((kind IN ('customer', 'supplier', 'both', 'other'))),
  CONSTRAINT "counterparties_nip_check" CHECK (((nip IS NULL) OR ((nip GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]')))),
  CONSTRAINT "counterparties_payment_terms_days_check" CHECK (((payment_terms_days IS NULL) OR ((payment_terms_days >= 0) AND (payment_terms_days <= 365)))),
  CONSTRAINT "counterparties_source_check" CHECK ((source IN ('manual', 'csv-import', 'sales-invoice', 'purchase-invoice', 'shop-order', 'registry'))),
  CONSTRAINT "counterparties_vat_status_check" CHECK (((vat_status IS NULL) OR (vat_status IN ('active', 'exempt', 'removed', 'not_registered', 'valid', 'invalid'))))
);

CREATE TABLE "counterparty_bank_accounts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT NOT NULL,
  "iban" TEXT NOT NULL,
  "bank_name" TEXT,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "whitelist_assigned" INTEGER,
  "whitelist_checked_at" TEXT,
  "whitelist_request_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "counterparty_bank_accounts_counterparty_id_iban_key" UNIQUE (counterparty_id, iban),
  CONSTRAINT "counterparty_bank_accounts_pkey" PRIMARY KEY (id),
  CONSTRAINT "counterparty_bank_accounts_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "counterparty_bank_accounts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "counterparty_change_alerts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "watch_id" TEXT NOT NULL,
  "counterparty_id" TEXT NOT NULL,
  "changes" TEXT DEFAULT '[]' NOT NULL,
  "source" TEXT DEFAULT 'krs' NOT NULL,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "counterparty_change_alerts_pkey" PRIMARY KEY (id),
  CONSTRAINT "counterparty_change_alerts_counterparty_id_fkey" FOREIGN KEY (counterparty_id) REFERENCES counterparties(id),
  CONSTRAINT "counterparty_change_alerts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "counterparty_change_alerts_watch_id_fkey" FOREIGN KEY (watch_id) REFERENCES counterparty_watches(id),
  CONSTRAINT "counterparty_change_alerts_status_check" CHECK ((status IN ('open', 'acknowledged')))
);

CREATE TABLE "counterparty_contacts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "role" TEXT,
  "email" TEXT,
  "phone" TEXT,
  "is_primary" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "counterparty_contacts_pkey" PRIMARY KEY (id),
  CONSTRAINT "counterparty_contacts_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "counterparty_contacts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "counterparty_registry_fetches" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT,
  "nip" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "report_type" TEXT,
  "profile" TEXT,
  "error" TEXT,
  "fetched_by" TEXT,
  "applied_at" TEXT,
  "applied_counterparty_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "counterparty_registry_fetches_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "counterparty_registry_fetches_pkey" PRIMARY KEY (id),
  CONSTRAINT "counterparty_registry_fetches_applied_counterparty_id_orga_fkey" FOREIGN KEY (applied_counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "counterparty_registry_fetches_counterparty_id_organization_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "counterparty_registry_fetches_fetched_by_fkey" FOREIGN KEY (fetched_by) REFERENCES users(id),
  CONSTRAINT "counterparty_registry_fetches_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "counterparty_registry_fetches_environment_check" CHECK ((environment IN ('production', 'test'))),
  CONSTRAINT "counterparty_registry_fetches_nip_check" CHECK (((nip GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'))),
  CONSTRAINT "counterparty_registry_fetches_status_check" CHECK ((status IN ('found', 'not_found', 'not_configured', 'error')))
);

CREATE TABLE "counterparty_verifications" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "query_date" TEXT NOT NULL,
  "request_id" TEXT,
  "detail" TEXT DEFAULT '{}' NOT NULL,
  "checked_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "counterparty_verifications_pkey" PRIMARY KEY (id),
  CONSTRAINT "counterparty_verifications_checked_by_fkey" FOREIGN KEY (checked_by) REFERENCES users(id),
  CONSTRAINT "counterparty_verifications_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "counterparty_verifications_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "counterparty_verifications_source_check" CHECK ((source IN ('mf-white-list', 'vies', 'gus-bir', 'krs', 'nip-checksum', 'ceidg', 'combined'))),
  CONSTRAINT "counterparty_verifications_status_check" CHECK ((status IN ('active', 'exempt', 'removed', 'not_registered', 'valid', 'invalid', 'found', 'not_found', 'not_configured', 'error')))
);

CREATE TABLE "counterparty_watches" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT NOT NULL,
  "krs" TEXT NOT NULL,
  "snapshot" TEXT DEFAULT '{}' NOT NULL,
  "last_checked_at" TEXT,
  "last_error" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "counterparty_watches_organization_id_counterparty_id_key" UNIQUE (organization_id, counterparty_id),
  CONSTRAINT "counterparty_watches_pkey" PRIMARY KEY (id),
  CONSTRAINT "counterparty_watches_counterparty_id_fkey" FOREIGN KEY (counterparty_id) REFERENCES counterparties(id),
  CONSTRAINT "counterparty_watches_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "counterparty_watches_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "crm_activities" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT,
  "due_at" TEXT,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "completed_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "crm_activities_pkey" PRIMARY KEY (id),
  CONSTRAINT "crm_activities_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "crm_activities_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "crm_activities_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "crm_activities_kind_check" CHECK ((kind IN ('note', 'task', 'reminder', 'call', 'email', 'meeting'))),
  CONSTRAINT "crm_activities_status_check" CHECK ((status IN ('open', 'done', 'cancelled')))
);

CREATE TABLE "crm_opportunities" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "counterparty_id" TEXT,
  "title" TEXT NOT NULL,
  "stage" TEXT DEFAULT 'lead' NOT NULL,
  "value_minor" INTEGER DEFAULT 0 NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "probability_pct" INTEGER DEFAULT 10 NOT NULL,
  "expected_close_date" TEXT,
  "sales_order_id" TEXT,
  "sales_invoice_id" TEXT,
  "lost_reason" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "offer_id" TEXT,
  CONSTRAINT "crm_opportunities_pkey" PRIMARY KEY (id),
  CONSTRAINT "crm_opportunities_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "crm_opportunities_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "crm_opportunities_offer_id_fkey" FOREIGN KEY (offer_id, organization_id) REFERENCES sales_offers(id, organization_id),
  CONSTRAINT "crm_opportunities_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "crm_opportunities_sales_invoice_id_fkey" FOREIGN KEY (sales_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "crm_opportunities_sales_order_id_fkey" FOREIGN KEY (sales_order_id, organization_id) REFERENCES sales_orders(id, organization_id),
  CONSTRAINT "crm_opportunities_probability_pct_check" CHECK (((probability_pct >= 0) AND (probability_pct <= 100))),
  CONSTRAINT "crm_opportunities_stage_check" CHECK ((stage IN ('lead', 'qualified', 'offer', 'negotiation', 'won', 'lost'))),
  CONSTRAINT "crm_opportunities_value_minor_check" CHECK ((value_minor >= 0))
);

CREATE TABLE "data_export_jobs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "scope" TEXT NOT NULL,
  "organization_id" TEXT,
  "user_id" TEXT,
  "requested_by" TEXT,
  "status" TEXT DEFAULT 'queued' NOT NULL,
  "storage_key" TEXT,
  "size_bytes" INTEGER,
  "sha256" TEXT,
  "download_token_hash" TEXT,
  "manifest" TEXT DEFAULT '{}' NOT NULL,
  "error" TEXT,
  "expires_at" TEXT,
  "downloaded_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "completed_at" TEXT,
  CONSTRAINT "data_export_jobs_download_token_hash_key" UNIQUE (download_token_hash),
  CONSTRAINT "data_export_jobs_pkey" PRIMARY KEY (id),
  CONSTRAINT "data_export_jobs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
  CONSTRAINT "data_export_jobs_requested_by_fkey" FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "data_export_jobs_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "data_export_jobs_check" CHECK ((((scope = 'organization') AND (organization_id IS NOT NULL)) OR ((scope = 'user') AND (user_id IS NOT NULL)))),
  CONSTRAINT "data_export_jobs_scope_check" CHECK ((scope IN ('organization', 'user'))),
  CONSTRAINT "data_export_jobs_size_bytes_check" CHECK (((size_bytes IS NULL) OR (size_bytes >= 0))),
  CONSTRAINT "data_export_jobs_status_check" CHECK ((status IN ('queued', 'running', 'ready', 'failed', 'expired', 'downloaded')))
);

CREATE TABLE "decision_packages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "run_id" TEXT,
  "topic" TEXT NOT NULL,
  "problem" TEXT NOT NULL,
  "options" TEXT DEFAULT '[]' NOT NULL,
  "red_team" TEXT DEFAULT '{}' NOT NULL,
  "guardian" TEXT DEFAULT '{}' NOT NULL,
  "ceo_recommendation" TEXT NOT NULL,
  "recommended_option_id" TEXT NOT NULL,
  "priorities" TEXT DEFAULT '[]' NOT NULL,
  "conflicts" TEXT DEFAULT '[]' NOT NULL,
  "finding_ids" TEXT DEFAULT '[]' NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "status" TEXT DEFAULT 'proposed' NOT NULL,
  "decision_reason" TEXT,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "decision_packages_pkey" PRIMARY KEY (id),
  CONSTRAINT "decision_packages_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "decision_packages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "decision_packages_run_id_fkey" FOREIGN KEY (run_id, organization_id) REFERENCES agent_runs(id, organization_id),
  CONSTRAINT "decision_packages_status_check" CHECK ((status IN ('proposed', 'accepted', 'rejected', 'deferred')))
);

CREATE TABLE "deletion_requests" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "scope" TEXT NOT NULL,
  "organization_id" TEXT,
  "user_id" TEXT,
  "requested_by" TEXT,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "scheduled_for" TEXT NOT NULL,
  "cancelled_at" TEXT,
  "completed_at" TEXT,
  "report" TEXT DEFAULT '{}' NOT NULL,
  "error" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "deletion_requests_pkey" PRIMARY KEY (id),
  CONSTRAINT "deletion_requests_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
  CONSTRAINT "deletion_requests_requested_by_fkey" FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "deletion_requests_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "deletion_requests_check" CHECK ((((scope = 'organization') AND (organization_id IS NOT NULL)) OR ((scope = 'user') AND (user_id IS NOT NULL)))),
  CONSTRAINT "deletion_requests_scope_check" CHECK ((scope IN ('organization', 'user'))),
  CONSTRAINT "deletion_requests_status_check" CHECK ((status IN ('pending', 'cancelled', 'processing', 'completed', 'completed_with_legal_hold', 'failed')))
);

CREATE TABLE "depreciation_entries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "asset_id" TEXT NOT NULL,
  "track" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "accumulated_minor" INTEGER NOT NULL,
  "net_book_value_minor" INTEGER NOT NULL,
  "proposal_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "depreciation_entries_organization_id_asset_id_track_period_key" UNIQUE (organization_id, asset_id, track, period),
  CONSTRAINT "depreciation_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "depreciation_entries_asset_id_fkey" FOREIGN KEY (asset_id, organization_id) REFERENCES fixed_assets(id, organization_id),
  CONSTRAINT "depreciation_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "depreciation_entries_proposal_id_fkey" FOREIGN KEY (proposal_id, organization_id) REFERENCES posting_proposals(id, organization_id),
  CONSTRAINT "depreciation_entries_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "depreciation_entries_track_check" CHECK ((track IN ('tax', 'book')))
);

CREATE TABLE "detection_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "priority" TEXT DEFAULT 'normal' NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT DEFAULT '' NOT NULL,
  "href" TEXT DEFAULT '' NOT NULL,
  "evidence" TEXT DEFAULT '[]' NOT NULL,
  "status" TEXT DEFAULT 'detected' NOT NULL,
  "suppressed_reason" TEXT,
  "notifications_created" INTEGER DEFAULT 0 NOT NULL,
  "detected_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "notified_at" TEXT,
  "resolved_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "detection_events_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "detection_events_organization_id_dedupe_key_key" UNIQUE (organization_id, dedupe_key),
  CONSTRAINT "detection_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "detection_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "detection_events_kind_check" CHECK ((kind IN ('deadline', 'contract-expiry', 'term-expiry', 'anomaly', 'liquidity-gap', 'approval', 'finding'))),
  CONSTRAINT "detection_events_notifications_created_check" CHECK ((notifications_created >= 0)),
  CONSTRAINT "detection_events_priority_check" CHECK ((priority IN ('low', 'normal', 'high', 'critical'))),
  CONSTRAINT "detection_events_status_check" CHECK ((status IN ('detected', 'notified', 'suppressed', 'resolved')))
);

CREATE TABLE "document_extractions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "document_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "method" TEXT,
  "fields" TEXT DEFAULT '{}' NOT NULL,
  "issues" TEXT DEFAULT '[]' NOT NULL,
  "raw_text" TEXT,
  "raw_text_hash" TEXT,
  "duplicate_of_document_id" TEXT,
  "parser_version" TEXT NOT NULL,
  "confirmed_by" TEXT,
  "confirmed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "document_extractions_document_id_key" UNIQUE (document_id),
  CONSTRAINT "document_extractions_pkey" PRIMARY KEY (id),
  CONSTRAINT "document_extractions_confirmed_by_fkey" FOREIGN KEY (confirmed_by) REFERENCES users(id),
  CONSTRAINT "document_extractions_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "document_extractions_duplicate_of_document_id_fkey" FOREIGN KEY (duplicate_of_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "document_extractions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "document_extractions_method_check" CHECK ((method IN ('pdf-text', 'ocr-ai', 'xml'))),
  CONSTRAINT "document_extractions_status_check" CHECK ((status IN ('pending', 'extracted', 'needs_review', 'needs_ocr_provider', 'confirmed', 'rejected')))
);

CREATE TABLE "documents" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "evidence_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "original_filename" TEXT,
  "mime_type" TEXT,
  "size_bytes" INTEGER,
  "status" TEXT DEFAULT 'received' NOT NULL,
  "storage_key" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "uploaded_by" TEXT,
  "ksef_number" TEXT,
  "received_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "av_scan_status" TEXT DEFAULT 'not_configured' NOT NULL,
  "av_scanned_at" TEXT,
  "av_engine" TEXT,
  "av_detail" TEXT,
  CONSTRAINT "documents_organization_id_evidence_id_key" UNIQUE (organization_id, evidence_id),
  CONSTRAINT "documents_organization_id_sha256_key" UNIQUE (organization_id, sha256),
  CONSTRAINT "documents_pkey" PRIMARY KEY (id),
  CONSTRAINT "documents_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "documents_uploaded_by_fkey" FOREIGN KEY (uploaded_by) REFERENCES users(id),
  CONSTRAINT "documents_av_scan_status_check" CHECK ((av_scan_status IN ('not_configured', 'pending', 'clean', 'infected', 'error', 'accepted_unscanned'))),
  CONSTRAINT "documents_size_bytes_check" CHECK (((size_bytes IS NULL) OR (size_bytes > 0))),
  CONSTRAINT "documents_status_check" CHECK ((status IN ('received', 'processing', 'processed', 'rejected')))
);

CREATE TABLE "donation_allocations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "donation_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "donation_allocations_donation_id_project_id_key" UNIQUE (donation_id, project_id),
  CONSTRAINT "donation_allocations_pkey" PRIMARY KEY (id),
  CONSTRAINT "donation_allocations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "donation_allocations_donation_id_fkey" FOREIGN KEY (donation_id, organization_id) REFERENCES donations(id, organization_id),
  CONSTRAINT "donation_allocations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "donation_allocations_project_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES grant_projects(id, organization_id),
  CONSTRAINT "donation_allocations_amount_minor_check" CHECK ((amount_minor > 0))
);

CREATE TABLE "donations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "donor_name" TEXT,
  "anonymous" INTEGER DEFAULT 0 NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "donation_date" TEXT NOT NULL,
  "purpose" TEXT,
  "restricted" INTEGER DEFAULT 0 NOT NULL,
  "transaction_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "donations_pkey" PRIMARY KEY (id),
  CONSTRAINT "donations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "donations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "donations_transaction_id_fkey" FOREIGN KEY (transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id),
  CONSTRAINT "donations_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "donations_check" CHECK ((anonymous OR (donor_name IS NOT NULL))),
  CONSTRAINT "donations_check1" CHECK (((NOT restricted) OR (purpose IS NOT NULL)))
);

CREATE TABLE "ecommerce_settings" (
  "organization_id" TEXT NOT NULL,
  "b2c_document_mode" TEXT DEFAULT 'b2c_invoice' NOT NULL,
  "auto_invoice" INTEGER DEFAULT 0 NOT NULL,
  "auto_wz" INTEGER DEFAULT 0 NOT NULL,
  "ksef_via_mandate" INTEGER DEFAULT 0 NOT NULL,
  "oss_registered" INTEGER DEFAULT 0 NOT NULL,
  "oss_threshold_pln_minor" INTEGER DEFAULT 4200000 NOT NULL,
  "prior_year_wsto_net_pln_minor" INTEGER DEFAULT 0 NOT NULL,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ecommerce_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "ecommerce_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "ecommerce_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "ecommerce_settings_b2c_document_mode_check" CHECK ((b2c_document_mode IN ('b2c_invoice', 'b2c_receipt'))),
  CONSTRAINT "ecommerce_settings_oss_threshold_pln_minor_check" CHECK ((oss_threshold_pln_minor > 0)),
  CONSTRAINT "ecommerce_settings_prior_year_wsto_net_pln_minor_check" CHECK ((prior_year_wsto_net_pln_minor >= 0))
);

CREATE TABLE "employee_absences" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "contract_id" TEXT,
  "kind" TEXT NOT NULL,
  "start_date" TEXT NOT NULL,
  "end_date" TEXT NOT NULL,
  "days" INTEGER NOT NULL,
  "note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "employee_absences_pkey" PRIMARY KEY (id),
  CONSTRAINT "employee_absences_contract_id_fkey" FOREIGN KEY (contract_id, organization_id) REFERENCES employment_contracts(id, organization_id),
  CONSTRAINT "employee_absences_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "employee_absences_employee_id_fkey" FOREIGN KEY (employee_id, organization_id) REFERENCES employees(id, organization_id),
  CONSTRAINT "employee_absences_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "employee_absences_check" CHECK ((end_date >= start_date)),
  CONSTRAINT "employee_absences_days_check" CHECK ((days > 0)),
  CONSTRAINT "employee_absences_kind_check" CHECK ((kind IN ('vacation', 'sick', 'unpaid', 'other')))
);

CREATE TABLE "employee_disability_certificates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "degree" TEXT NOT NULL,
  "special_condition" INTEGER DEFAULT 0 NOT NULL,
  "cause_symbol_encrypted" TEXT,
  "certificate_number_encrypted" TEXT,
  "valid_from" TEXT NOT NULL,
  "valid_to" TEXT,
  "issuing_authority" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "employee_disability_certificates_pkey" PRIMARY KEY (id),
  CONSTRAINT "employee_disability_certificates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "employee_disability_certificates_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES employees(id),
  CONSTRAINT "employee_disability_certificates_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "employee_disability_certificates_check" CHECK (((valid_to IS NULL) OR (valid_to >= valid_from))),
  CONSTRAINT "employee_disability_certificates_degree_check" CHECK ((degree IN ('significant', 'moderate', 'mild'))),
  CONSTRAINT "employee_disability_certificates_status_check" CHECK ((status IN ('active', 'superseded', 'revoked')))
);

CREATE TABLE "employees" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "first_name" TEXT NOT NULL,
  "last_name" TEXT NOT NULL,
  "pesel_encrypted" TEXT NOT NULL,
  "pesel_hash" TEXT NOT NULL,
  "pesel_masked" TEXT NOT NULL,
  "birth_date" TEXT,
  "address" TEXT,
  "email" TEXT,
  "iban_encrypted" TEXT,
  "iban_masked" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "employees_organization_id_pesel_hash_key" UNIQUE (organization_id, pesel_hash),
  CONSTRAINT "employees_pkey" PRIMARY KEY (id),
  CONSTRAINT "employees_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "employees_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "employees_status_check" CHECK ((status IN ('active', 'inactive')))
);

CREATE TABLE "employment_contracts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "position" TEXT,
  "fte_bps" INTEGER DEFAULT 10000 NOT NULL,
  "gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "start_date" TEXT NOT NULL,
  "end_date" TEXT,
  "pit2_reduction_minor" INTEGER DEFAULT 0 NOT NULL,
  "kup_kind" TEXT DEFAULT 'standard' NOT NULL,
  "youth_exemption" INTEGER DEFAULT 0 NOT NULL,
  "student_under26" INTEGER DEFAULT 0 NOT NULL,
  "other_title_minimum" INTEGER DEFAULT 0 NOT NULL,
  "voluntary_sickness" INTEGER DEFAULT 0 NOT NULL,
  "creative_kup50" INTEGER DEFAULT 0 NOT NULL,
  "ppk_employee_bps" INTEGER DEFAULT 0 NOT NULL,
  "ppk_employer_bps" INTEGER DEFAULT 0 NOT NULL,
  "funds_exempt" INTEGER DEFAULT 0 NOT NULL,
  "opening_ytd_contribution_base_minor" INTEGER DEFAULT 0 NOT NULL,
  "opening_ytd_taxable_base_minor" INTEGER DEFAULT 0 NOT NULL,
  "opening_ytd_kup_minor" INTEGER DEFAULT 0 NOT NULL,
  "opening_ytd_exempt_revenue_minor" INTEGER DEFAULT 0 NOT NULL,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "employment_contracts_pkey" PRIMARY KEY (id),
  CONSTRAINT "employment_contracts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "employment_contracts_employee_id_fkey" FOREIGN KEY (employee_id, organization_id) REFERENCES employees(id, organization_id),
  CONSTRAINT "employment_contracts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "employment_contracts_check" CHECK (((end_date IS NULL) OR (end_date >= start_date))),
  CONSTRAINT "employment_contracts_fte_bps_check" CHECK (((fte_bps >= 1) AND (fte_bps <= 10000))),
  CONSTRAINT "employment_contracts_gross_minor_check" CHECK ((gross_minor >= 0)),
  CONSTRAINT "employment_contracts_kind_check" CHECK ((kind IN ('employment', 'mandate', 'specific-work', 'b2b'))),
  CONSTRAINT "employment_contracts_kup_kind_check" CHECK ((kup_kind IN ('standard', 'commuter', 'none'))),
  CONSTRAINT "employment_contracts_pit2_reduction_minor_check" CHECK ((pit2_reduction_minor IN ((0), (10000), (15000), (30000)))),
  CONSTRAINT "employment_contracts_ppk_employee_bps_check" CHECK (((ppk_employee_bps >= 0) AND (ppk_employee_bps <= 400))),
  CONSTRAINT "employment_contracts_ppk_employer_bps_check" CHECK (((ppk_employer_bps >= 0) AND (ppk_employer_bps <= 400))),
  CONSTRAINT "employment_contracts_status_check" CHECK ((status IN ('active', 'ended')))
);

CREATE TABLE "escalation_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "trigger_kind" TEXT NOT NULL,
  "subject_ref" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "status" TEXT DEFAULT 'detected' NOT NULL,
  "voice_status" TEXT DEFAULT 'not_evaluated' NOT NULL,
  "detail" TEXT DEFAULT '{}' NOT NULL,
  "attempts" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "escalation_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "escalation_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "escalation_events_attempts_check" CHECK ((attempts >= 0)),
  CONSTRAINT "escalation_events_status_check" CHECK ((status IN ('detected', 'voice_not_configured', 'fallback_sent', 'suppressed_quiet', 'attempts_exhausted', 'resolved'))),
  CONSTRAINT "escalation_events_trigger_kind_check" CHECK ((trigger_kind IN ('statutory_deadline', 'pcafe_wait', 'security')))
);

CREATE TABLE "escalation_policies" (
  "organization_id" TEXT NOT NULL,
  "enabled" INTEGER DEFAULT 1 NOT NULL,
  "statutory_hours" INTEGER DEFAULT 24 NOT NULL,
  "pcafe_wait_hours" INTEGER DEFAULT 8 NOT NULL,
  "security_enabled" INTEGER DEFAULT 1 NOT NULL,
  "max_attempts" INTEGER DEFAULT 3 NOT NULL,
  "call_quiet_from_hour" INTEGER DEFAULT 22 NOT NULL,
  "call_quiet_to_hour" INTEGER DEFAULT 7 NOT NULL,
  "updated_by" TEXT,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "escalation_policies_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "escalation_policies_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "escalation_policies_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "escalation_policies_call_quiet_from_hour_check" CHECK (((call_quiet_from_hour >= 0) AND (call_quiet_from_hour <= 23))),
  CONSTRAINT "escalation_policies_call_quiet_to_hour_check" CHECK (((call_quiet_to_hour >= 0) AND (call_quiet_to_hour <= 23))),
  CONSTRAINT "escalation_policies_max_attempts_check" CHECK (((max_attempts >= 1) AND (max_attempts <= 10))),
  CONSTRAINT "escalation_policies_pcafe_wait_hours_check" CHECK (((pcafe_wait_hours >= 1) AND (pcafe_wait_hours <= 720))),
  CONSTRAINT "escalation_policies_statutory_hours_check" CHECK (((statutory_hours >= 1) AND (statutory_hours <= 168)))
);

CREATE TABLE "family_assets" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "value_minor" INTEGER NOT NULL,
  "contributed_by" TEXT NOT NULL,
  "contribution_date" TEXT NOT NULL,
  "covers_founding_fund" INTEGER DEFAULT 0 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "family_assets_pkey" PRIMARY KEY (id),
  CONSTRAINT "family_assets_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "family_assets_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "family_assets_kind_check" CHECK ((kind IN ('cash', 'real_estate', 'shares', 'securities', 'other'))),
  CONSTRAINT "family_assets_value_minor_check" CHECK ((value_minor > 0))
);

CREATE TABLE "family_beneficiaries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "full_name" TEXT NOT NULL,
  "tax_group" TEXT NOT NULL,
  "relationship" TEXT,
  "proportion_bps" INTEGER DEFAULT 0 NOT NULL,
  "share_bps" INTEGER,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "family_beneficiaries_pkey" PRIMARY KEY (id),
  CONSTRAINT "family_beneficiaries_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "family_beneficiaries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "family_beneficiaries_proportion_bps_check" CHECK (((proportion_bps >= 0) AND (proportion_bps <= 10000))),
  CONSTRAINT "family_beneficiaries_share_bps_check" CHECK (((share_bps IS NULL) OR ((share_bps >= 0) AND (share_bps <= 10000)))),
  CONSTRAINT "family_beneficiaries_status_check" CHECK ((status IN ('active', 'removed'))),
  CONSTRAINT "family_beneficiaries_tax_group_check" CHECK ((tax_group IN ('founder', 'zero', 'one', 'two', 'other')))
);

CREATE TABLE "family_benefits" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "beneficiary_id" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'benefit' NOT NULL,
  "benefit_date" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "tax_group_snapshot" TEXT NOT NULL,
  "proportion_bps_snapshot" INTEGER NOT NULL,
  "cit_rate_bps" INTEGER NOT NULL,
  "cit_minor" INTEGER NOT NULL,
  "pit_preferred_minor" INTEGER NOT NULL,
  "pit_preferred_rate_bps" INTEGER NOT NULL,
  "pit_standard_minor" INTEGER NOT NULL,
  "pit_minor" INTEGER NOT NULL,
  "tax_due_date" TEXT NOT NULL,
  "rules_version" TEXT NOT NULL,
  "legal_basis" TEXT NOT NULL,
  "status" TEXT DEFAULT 'planned' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "family_benefits_pkey" PRIMARY KEY (id),
  CONSTRAINT "family_benefits_beneficiary_id_organization_id_fkey" FOREIGN KEY (beneficiary_id, organization_id) REFERENCES family_beneficiaries(id, organization_id),
  CONSTRAINT "family_benefits_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "family_benefits_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "family_benefits_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "family_benefits_kind_check" CHECK ((kind IN ('benefit', 'dissolution', 'hidden_profit'))),
  CONSTRAINT "family_benefits_status_check" CHECK ((status IN ('planned', 'paid')))
);

CREATE TABLE "financial_statements" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "fiscal_year" INTEGER NOT NULL,
  "variant" TEXT NOT NULL,
  "pnl_variant" TEXT DEFAULT 'comparative' NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "parent_id" TEXT,
  "correction_reason" TEXT,
  "payload" TEXT NOT NULL,
  "notes" TEXT DEFAULT '{}' NOT NULL,
  "prepared_by" TEXT,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "filed_at" TEXT,
  "filing_document_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "financial_statements_organization_id_fiscal_year_variant_ve_key" UNIQUE (organization_id, fiscal_year, variant, version),
  CONSTRAINT "financial_statements_pkey" PRIMARY KEY (id),
  CONSTRAINT "financial_statements_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "financial_statements_filing_document_id_fkey" FOREIGN KEY (filing_document_id, organization_id) REFERENCES documents(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "financial_statements_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "financial_statements_parent_id_fkey" FOREIGN KEY (parent_id, organization_id) REFERENCES financial_statements(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "financial_statements_prepared_by_fkey" FOREIGN KEY (prepared_by) REFERENCES users(id),
  CONSTRAINT "financial_statements_fiscal_year_check" CHECK (((fiscal_year >= 2000) AND (fiscal_year <= 2100))),
  CONSTRAINT "financial_statements_pnl_variant_check" CHECK ((pnl_variant IN ('comparative', 'calculation'))),
  CONSTRAINT "financial_statements_status_check" CHECK ((status IN ('draft', 'approved', 'filed'))),
  CONSTRAINT "financial_statements_variant_check" CHECK ((variant IN ('micro', 'small', 'other', 'ngo'))),
  CONSTRAINT "financial_statements_version_check" CHECK ((version >= 1))
);

CREATE TABLE "financing_redirect_clicks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT,
  "provider_id" TEXT NOT NULL,
  "product_kind" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "financing_redirect_clicks_pkey" PRIMARY KEY (id),
  CONSTRAINT "financing_redirect_clicks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "financing_redirect_clicks_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "financing_redirect_clicks_product_kind_check" CHECK ((product_kind IN ('factoring', 'loan', 'insurance')))
);

CREATE TABLE "fixed_asset_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "asset_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "event_date" TEXT NOT NULL,
  "amount_minor" INTEGER,
  "until_period" TEXT,
  "description" TEXT,
  "document_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "fixed_asset_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "fixed_asset_events_asset_id_fkey" FOREIGN KEY (asset_id, organization_id) REFERENCES fixed_assets(id, organization_id),
  CONSTRAINT "fixed_asset_events_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "fixed_asset_events_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "fixed_asset_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "fixed_asset_events_amount_minor_check" CHECK (((amount_minor IS NULL) OR (amount_minor >= 0))),
  CONSTRAINT "fixed_asset_events_kind_check" CHECK ((kind IN ('improvement', 'suspension', 'disposal', 'liquidation')))
);

CREATE TABLE "fixed_asset_inventories" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "inventory_date" TEXT NOT NULL,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "protocol_document_id" TEXT,
  "created_by" TEXT,
  "completed_by" TEXT,
  "completed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "fixed_asset_inventories_pkey" PRIMARY KEY (id),
  CONSTRAINT "fixed_asset_inventories_completed_by_fkey" FOREIGN KEY (completed_by) REFERENCES users(id),
  CONSTRAINT "fixed_asset_inventories_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "fixed_asset_inventories_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "fixed_asset_inventories_protocol_document_id_fkey" FOREIGN KEY (protocol_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "fixed_asset_inventories_status_check" CHECK ((status IN ('open', 'completed')))
);

CREATE TABLE "fixed_asset_inventory_items" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "inventory_id" TEXT NOT NULL,
  "asset_id" TEXT NOT NULL,
  "state" TEXT DEFAULT 'unchecked' NOT NULL,
  "note" TEXT,
  CONSTRAINT "fixed_asset_inventory_items_inventory_id_asset_id_key" UNIQUE (inventory_id, asset_id),
  CONSTRAINT "fixed_asset_inventory_items_pkey" PRIMARY KEY (id),
  CONSTRAINT "fixed_asset_inventory_items_asset_id_fkey" FOREIGN KEY (asset_id, organization_id) REFERENCES fixed_assets(id, organization_id),
  CONSTRAINT "fixed_asset_inventory_items_inventory_id_fkey" FOREIGN KEY (inventory_id, organization_id) REFERENCES fixed_asset_inventories(id, organization_id),
  CONSTRAINT "fixed_asset_inventory_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "fixed_asset_inventory_items_state_check" CHECK ((state IN ('unchecked', 'present', 'missing', 'damaged', 'surplus')))
);

CREATE TABLE "fixed_assets" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "inventory_number" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "asset_kind" TEXT DEFAULT 'fixed-asset' NOT NULL,
  "kst_symbol" TEXT DEFAULT '' NOT NULL,
  "commissioned_date" TEXT NOT NULL,
  "acquisition_date" TEXT,
  "initial_value_minor" INTEGER NOT NULL,
  "source_document_id" TEXT,
  "source_evidence_id" TEXT,
  "ot_document_id" TEXT,
  "location" TEXT,
  "responsible_person" TEXT,
  "factory_new" INTEGER DEFAULT 0 NOT NULL,
  "passenger_car" INTEGER DEFAULT 0 NOT NULL,
  "tax_method" TEXT DEFAULT 'linear' NOT NULL,
  "tax_rate_bps" INTEGER DEFAULT 0 NOT NULL,
  "tax_coefficient_x100" INTEGER DEFAULT 200 NOT NULL,
  "tax_period_months" INTEGER,
  "one_off_route" TEXT,
  "rate_justification" TEXT,
  "book_method" TEXT DEFAULT 'linear' NOT NULL,
  "book_rate_bps" INTEGER DEFAULT 0 NOT NULL,
  "book_period_months" INTEGER,
  "book_residual_minor" INTEGER DEFAULT 0 NOT NULL,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "disposed_date" TEXT,
  "disposal_proceeds_minor" INTEGER,
  "disposal_document_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "fixed_assets_organization_id_inventory_number_key" UNIQUE (organization_id, inventory_number),
  CONSTRAINT "fixed_assets_pkey" PRIMARY KEY (id),
  CONSTRAINT "fixed_assets_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "fixed_assets_disposal_document_id_fkey" FOREIGN KEY (disposal_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "fixed_assets_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "fixed_assets_ot_document_id_fkey" FOREIGN KEY (ot_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "fixed_assets_source_document_id_fkey" FOREIGN KEY (source_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "fixed_assets_asset_kind_check" CHECK ((asset_kind IN ('fixed-asset', 'intangible'))),
  CONSTRAINT "fixed_assets_book_method_check" CHECK ((book_method IN ('linear', 'degressive', 'individual', 'one-off', 'none'))),
  CONSTRAINT "fixed_assets_book_period_months_check" CHECK (((book_period_months IS NULL) OR (book_period_months >= 1))),
  CONSTRAINT "fixed_assets_book_rate_bps_check" CHECK ((book_rate_bps >= 0)),
  CONSTRAINT "fixed_assets_book_residual_minor_check" CHECK ((book_residual_minor >= 0)),
  CONSTRAINT "fixed_assets_disposal_proceeds_minor_check" CHECK (((disposal_proceeds_minor IS NULL) OR (disposal_proceeds_minor >= 0))),
  CONSTRAINT "fixed_assets_initial_value_minor_check" CHECK ((initial_value_minor > 0)),
  CONSTRAINT "fixed_assets_one_off_route_check" CHECK (((one_off_route IS NULL) OR (one_off_route IN ('low-value', 'factory-new', 'de-minimis')))),
  CONSTRAINT "fixed_assets_status_check" CHECK ((status IN ('active', 'disposed', 'liquidated'))),
  CONSTRAINT "fixed_assets_tax_coefficient_x100_check" CHECK (((tax_coefficient_x100 >= 100) AND (tax_coefficient_x100 <= 200))),
  CONSTRAINT "fixed_assets_tax_method_check" CHECK ((tax_method IN ('linear', 'degressive', 'individual', 'one-off', 'none'))),
  CONSTRAINT "fixed_assets_tax_period_months_check" CHECK (((tax_period_months IS NULL) OR (tax_period_months >= 1))),
  CONSTRAINT "fixed_assets_tax_rate_bps_check" CHECK ((tax_rate_bps >= 0))
);

CREATE TABLE "fuel_card_transactions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "vehicle_id" TEXT,
  "card_label" TEXT NOT NULL,
  "transacted_at" TEXT NOT NULL,
  "station" TEXT,
  "liters" TEXT NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "odometer_km" INTEGER,
  "row_fingerprint" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "fuel_card_transactions_organization_id_row_fingerprint_key" UNIQUE (organization_id, row_fingerprint),
  CONSTRAINT "fuel_card_transactions_pkey" PRIMARY KEY (id),
  CONSTRAINT "fuel_card_transactions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "fuel_card_transactions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "fuel_card_transactions_vehicle_id_fkey" FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  CONSTRAINT "fuel_card_transactions_gross_minor_check" CHECK ((gross_minor >= 0)),
  CONSTRAINT "fuel_card_transactions_liters_check" CHECK ((liters > (0))),
  CONSTRAINT "fuel_card_transactions_odometer_km_check" CHECK (((odometer_km IS NULL) OR (odometer_km >= 0)))
);

CREATE TABLE "fx_differences" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "source_kind" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "transaction_id" TEXT,
  "currency" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "booked_rate_micro" INTEGER NOT NULL,
  "settlement_rate_micro" INTEGER NOT NULL,
  "booked_pln_minor" INTEGER NOT NULL,
  "settled_pln_minor" INTEGER NOT NULL,
  "difference_pln_minor" INTEGER NOT NULL,
  "direction" TEXT NOT NULL,
  "debit_account" TEXT,
  "credit_account" TEXT,
  "status" TEXT DEFAULT 'proposed' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "fx_differences_organization_id_source_kind_source_id_transa_key" UNIQUE (organization_id, source_kind, source_id, transaction_id),
  CONSTRAINT "fx_differences_pkey" PRIMARY KEY (id),
  CONSTRAINT "fx_differences_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "fx_differences_transaction_id_fkey" FOREIGN KEY (transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id),
  CONSTRAINT "fx_differences_booked_rate_micro_check" CHECK ((booked_rate_micro > 0)),
  CONSTRAINT "fx_differences_currency_check" CHECK ((currency IN ('EUR', 'USD'))),
  CONSTRAINT "fx_differences_direction_check" CHECK ((direction IN ('gain', 'loss', 'none'))),
  CONSTRAINT "fx_differences_settlement_rate_micro_check" CHECK ((settlement_rate_micro > 0)),
  CONSTRAINT "fx_differences_source_kind_check" CHECK ((source_kind IN ('sales-invoice', 'purchase-invoice'))),
  CONSTRAINT "fx_differences_status_check" CHECK ((status IN ('proposed', 'approved', 'rejected')))
);

CREATE TABLE "fx_rates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "currency_code" TEXT NOT NULL,
  "currency_name" TEXT NOT NULL,
  "mid_rate" TEXT NOT NULL,
  "table_no" TEXT NOT NULL,
  "effective_date" TEXT NOT NULL,
  "source" TEXT DEFAULT 'nbp-table-a' NOT NULL,
  "fetched_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "fx_rates_currency_code_effective_date_key" UNIQUE (currency_code, effective_date),
  CONSTRAINT "fx_rates_pkey" PRIMARY KEY (id),
  CONSTRAINT "fx_rates_mid_rate_check" CHECK ((mid_rate > (0)))
);

CREATE TABLE "gdpr_breach_incidents" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT DEFAULT '' NOT NULL,
  "detected_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "deadline_at" TEXT NOT NULL,
  "status" TEXT DEFAULT 'detected' NOT NULL,
  "risk_level" TEXT DEFAULT 'unknown' NOT NULL,
  "data_categories" TEXT DEFAULT '' NOT NULL,
  "subjects_count" INTEGER,
  "reported_by" TEXT,
  "resolution_note" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "gdpr_breach_incidents_pkey" PRIMARY KEY (id),
  CONSTRAINT "gdpr_breach_incidents_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT "gdpr_breach_incidents_reported_by_fkey" FOREIGN KEY (reported_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "gdpr_breach_incidents_risk_level_check" CHECK ((risk_level IN ('unknown', 'low', 'high'))),
  CONSTRAINT "gdpr_breach_incidents_status_check" CHECK ((status IN ('detected', 'assessing', 'notified', 'no_notification_needed', 'closed')))
);

CREATE TABLE "governance_activity_accounts" (
  "organization_id" TEXT NOT NULL,
  "account_code" TEXT NOT NULL,
  "activity_kind" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_activity_accounts_pkey" PRIMARY KEY (organization_id, account_code),
  CONSTRAINT "governance_activity_accounts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_activity_accounts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_activity_accounts_activity_kind_check" CHECK ((activity_kind IN ('unpaid', 'paid', 'business')))
);

CREATE TABLE "governance_bodies" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "term_years" INTEGER,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_bodies_organization_id_kind_name_key" UNIQUE (organization_id, kind, name),
  CONSTRAINT "governance_bodies_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_bodies_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_bodies_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_bodies_kind_check" CHECK ((kind IN ('shareholders', 'board', 'supervisory_board', 'foundation_board', 'foundation_council', 'audit_committee', 'founder', 'beneficiaries_assembly', 'other'))),
  CONSTRAINT "governance_bodies_term_years_check" CHECK (((term_years IS NULL) OR (term_years > 0)))
);

CREATE TABLE "governance_conflicts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "person_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "related_resolution_id" TEXT,
  "declared_date" TEXT NOT NULL,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "mitigation" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_conflicts_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_conflicts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_conflicts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_conflicts_related_resolution_id_fkey" FOREIGN KEY (related_resolution_id, organization_id) REFERENCES governance_resolutions(id, organization_id),
  CONSTRAINT "governance_conflicts_status_check" CHECK ((status IN ('open', 'managed', 'closed')))
);

CREATE TABLE "governance_meetings" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "body_kind" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'ordinary' NOT NULL,
  "title" TEXT NOT NULL,
  "meeting_date" TEXT NOT NULL,
  "agenda" TEXT,
  "status" TEXT DEFAULT 'planned' NOT NULL,
  "protocol_document_id" TEXT,
  "protocol_text" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_meetings_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_meetings_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_meetings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_meetings_protocol_document_id_fkey" FOREIGN KEY (protocol_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "governance_meetings_body_kind_check" CHECK ((body_kind IN ('shareholders', 'board', 'supervisory_board', 'foundation_board', 'foundation_council', 'audit_committee', 'founder', 'beneficiaries_assembly', 'other'))),
  CONSTRAINT "governance_meetings_kind_check" CHECK ((kind IN ('ordinary', 'extraordinary', 'regular'))),
  CONSTRAINT "governance_meetings_status_check" CHECK ((status IN ('planned', 'held', 'cancelled')))
);

CREATE TABLE "governance_members" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "body_id" TEXT NOT NULL,
  "person_name" TEXT NOT NULL,
  "role" TEXT DEFAULT 'member' NOT NULL,
  "term_start" TEXT NOT NULL,
  "term_end" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_members_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_members_body_id_fkey" FOREIGN KEY (body_id, organization_id) REFERENCES governance_bodies(id, organization_id),
  CONSTRAINT "governance_members_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_members_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_members_check" CHECK (((term_end IS NULL) OR (term_end >= term_start))),
  CONSTRAINT "governance_members_source_check" CHECK ((source IN ('manual', 'krs', 'resolution'))),
  CONSTRAINT "governance_members_status_check" CHECK ((status IN ('active', 'ended')))
);

CREATE TABLE "governance_obligations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "due_date" TEXT NOT NULL,
  "deadline_kind" TEXT DEFAULT 'statutory' NOT NULL,
  "legal_basis" TEXT,
  "fiscal_year" INTEGER,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "source_resolution_id" TEXT,
  "evidence_document_id" TEXT,
  "completed_at" TEXT,
  "completed_by" TEXT,
  "completion_note" TEXT,
  "dedupe_key" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_obligations_organization_id_dedupe_key_key" UNIQUE (organization_id, dedupe_key),
  CONSTRAINT "governance_obligations_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_obligations_completed_by_fkey" FOREIGN KEY (completed_by) REFERENCES users(id),
  CONSTRAINT "governance_obligations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_obligations_evidence_document_id_fkey" FOREIGN KEY (evidence_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "governance_obligations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_obligations_source_resolution_id_fkey" FOREIGN KEY (source_resolution_id, organization_id) REFERENCES governance_resolutions(id, organization_id),
  CONSTRAINT "governance_obligations_deadline_kind_check" CHECK ((deadline_kind IN ('statutory', 'official', 'contractual', 'internal'))),
  CONSTRAINT "governance_obligations_fiscal_year_check" CHECK (((fiscal_year IS NULL) OR ((fiscal_year >= 1990) AND (fiscal_year <= 2100)))),
  CONSTRAINT "governance_obligations_kind_check" CHECK ((kind IN ('ordinary_meeting', 'financial_statement_prepare', 'financial_statement_approve', 'financial_statement_file_krs', 'krs_change', 'crbr_update', 'foundation_annual_report', 'opp_report', 'term_expiry', 'family_foundation_audit', 'family_benefit_tax', 'other'))),
  CONSTRAINT "governance_obligations_status_check" CHECK ((status IN ('open', 'done', 'cancelled')))
);

CREATE TABLE "governance_profiles" (
  "organization_id" TEXT NOT NULL,
  "fiscal_year_end_month" INTEGER DEFAULT 12 NOT NULL,
  "fiscal_year_end_day" INTEGER DEFAULT 31 NOT NULL,
  "share_capital_minor" INTEGER,
  "meeting_quorum_bps" INTEGER,
  "body_quorum_bps" INTEGER,
  "majority_bps" INTEGER DEFAULT 5000 NOT NULL,
  "supervising_minister" TEXT,
  "opp_status" TEXT DEFAULT 'unknown' NOT NULL,
  "opp_since" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_profiles_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "governance_profiles_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_profiles_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_profiles_body_quorum_bps_check" CHECK (((body_quorum_bps IS NULL) OR ((body_quorum_bps >= 1) AND (body_quorum_bps <= 10000)))),
  CONSTRAINT "governance_profiles_fiscal_year_end_day_check" CHECK (((fiscal_year_end_day >= 1) AND (fiscal_year_end_day <= 31))),
  CONSTRAINT "governance_profiles_fiscal_year_end_month_check" CHECK (((fiscal_year_end_month >= 1) AND (fiscal_year_end_month <= 12))),
  CONSTRAINT "governance_profiles_majority_bps_check" CHECK (((majority_bps >= 1) AND (majority_bps <= 10000))),
  CONSTRAINT "governance_profiles_meeting_quorum_bps_check" CHECK (((meeting_quorum_bps IS NULL) OR ((meeting_quorum_bps >= 1) AND (meeting_quorum_bps <= 10000)))),
  CONSTRAINT "governance_profiles_opp_status_check" CHECK ((opp_status IN ('unknown', 'none', 'opp'))),
  CONSTRAINT "governance_profiles_share_capital_minor_check" CHECK (((share_capital_minor IS NULL) OR (share_capital_minor >= 0)))
);

CREATE TABLE "governance_resolutions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "meeting_id" TEXT,
  "body_kind" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "subject_kind" TEXT DEFAULT 'other' NOT NULL,
  "fiscal_year" INTEGER,
  "adopted_date" TEXT,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "votes_for" INTEGER DEFAULT 0 NOT NULL,
  "votes_against" INTEGER DEFAULT 0 NOT NULL,
  "votes_abstain" INTEGER DEFAULT 0 NOT NULL,
  "total_votes" INTEGER,
  "quorum_met" INTEGER,
  "majority_met" INTEGER,
  "document_id" TEXT,
  "notes" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_resolutions_organization_id_number_key" UNIQUE (organization_id, number),
  CONSTRAINT "governance_resolutions_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_resolutions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_resolutions_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "governance_resolutions_meeting_id_fkey" FOREIGN KEY (meeting_id, organization_id) REFERENCES governance_meetings(id, organization_id),
  CONSTRAINT "governance_resolutions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_resolutions_body_kind_check" CHECK ((body_kind IN ('shareholders', 'board', 'supervisory_board', 'foundation_board', 'foundation_council', 'audit_committee', 'founder', 'beneficiaries_assembly', 'other'))),
  CONSTRAINT "governance_resolutions_fiscal_year_check" CHECK (((fiscal_year IS NULL) OR ((fiscal_year >= 1990) AND (fiscal_year <= 2100)))),
  CONSTRAINT "governance_resolutions_status_check" CHECK ((status IN ('draft', 'adopted', 'rejected'))),
  CONSTRAINT "governance_resolutions_subject_kind_check" CHECK ((subject_kind IN ('financial_statement', 'profit_distribution', 'discharge', 'board_change', 'supervisory_change', 'statute_change', 'capital_change', 'shareholder_loan', 'annual_report', 'representation', 'benefit_decision', 'family_audit', 'other'))),
  CONSTRAINT "governance_resolutions_total_votes_check" CHECK (((total_votes IS NULL) OR (total_votes > 0))),
  CONSTRAINT "governance_resolutions_votes_abstain_check" CHECK ((votes_abstain >= 0)),
  CONSTRAINT "governance_resolutions_votes_against_check" CHECK ((votes_against >= 0)),
  CONSTRAINT "governance_resolutions_votes_for_check" CHECK ((votes_for >= 0))
);

CREATE TABLE "governance_shareholder_loans" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "shareholder_name" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "principal_minor" INTEGER NOT NULL,
  "balance_minor" INTEGER NOT NULL,
  "interest_rate_bps" INTEGER,
  "start_date" TEXT NOT NULL,
  "due_date" TEXT,
  "resolution_id" TEXT,
  "document_id" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_shareholder_loans_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_shareholder_loans_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_shareholder_loans_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "governance_shareholder_loans_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_shareholder_loans_resolution_id_fkey" FOREIGN KEY (resolution_id, organization_id) REFERENCES governance_resolutions(id, organization_id),
  CONSTRAINT "governance_shareholder_loans_balance_minor_check" CHECK ((balance_minor >= 0)),
  CONSTRAINT "governance_shareholder_loans_direction_check" CHECK ((direction IN ('to_company', 'from_company'))),
  CONSTRAINT "governance_shareholder_loans_interest_rate_bps_check" CHECK (((interest_rate_bps IS NULL) OR (interest_rate_bps >= 0))),
  CONSTRAINT "governance_shareholder_loans_principal_minor_check" CHECK ((principal_minor > 0)),
  CONSTRAINT "governance_shareholder_loans_status_check" CHECK ((status IN ('active', 'repaid')))
);

CREATE TABLE "governance_shareholders" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "shares_count" INTEGER NOT NULL,
  "share_value_minor" INTEGER NOT NULL,
  "votes_per_share" INTEGER DEFAULT 1 NOT NULL,
  "acquired_date" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_shareholders_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_shareholders_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_shareholders_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_shareholders_share_value_minor_check" CHECK ((share_value_minor > 0)),
  CONSTRAINT "governance_shareholders_shares_count_check" CHECK ((shares_count > 0)),
  CONSTRAINT "governance_shareholders_status_check" CHECK ((status IN ('active', 'exited'))),
  CONSTRAINT "governance_shareholders_votes_per_share_check" CHECK ((votes_per_share > 0))
);

CREATE TABLE "governance_statute_versions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "effective_from" TEXT NOT NULL,
  "document_id" TEXT,
  "goals" TEXT,
  "activity_unpaid" INTEGER DEFAULT 1 NOT NULL,
  "activity_paid" INTEGER DEFAULT 0 NOT NULL,
  "activity_business" INTEGER DEFAULT 0 NOT NULL,
  "notes" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_statute_versions_organization_id_version_key" UNIQUE (organization_id, version),
  CONSTRAINT "governance_statute_versions_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_statute_versions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_statute_versions_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "governance_statute_versions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_statute_versions_version_check" CHECK ((version > 0))
);

CREATE TABLE "governance_volunteers" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "full_name" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "start_date" TEXT NOT NULL,
  "end_date" TEXT,
  "written_agreement" INTEGER DEFAULT 0 NOT NULL,
  "document_id" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "governance_volunteers_pkey" PRIMARY KEY (id),
  CONSTRAINT "governance_volunteers_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "governance_volunteers_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "governance_volunteers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "governance_volunteers_check" CHECK (((end_date IS NULL) OR (end_date >= start_date))),
  CONSTRAINT "governance_volunteers_status_check" CHECK ((status IN ('active', 'ended')))
);

CREATE TABLE "grant_application_items" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "application_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "required" INTEGER DEFAULT 1 NOT NULL,
  "status" TEXT DEFAULT 'missing' NOT NULL,
  "document_id" TEXT,
  "note" TEXT,
  "sort" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_application_items_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_application_items_application_id_fkey" FOREIGN KEY (application_id) REFERENCES grant_applications(id) ON DELETE CASCADE,
  CONSTRAINT "grant_application_items_application_id_organization_id_fkey" FOREIGN KEY (application_id, organization_id) REFERENCES grant_applications(id, organization_id),
  CONSTRAINT "grant_application_items_document_id_fkey" FOREIGN KEY (document_id) REFERENCES documents(id),
  CONSTRAINT "grant_application_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_application_items_kind_check" CHECK ((kind IN ('form', 'budget', 'document', 'declaration', 'letter'))),
  CONSTRAINT "grant_application_items_status_check" CHECK ((status IN ('missing', 'present')))
);

CREATE TABLE "grant_applications" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "call_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "requested_minor" INTEGER,
  "project_budget_minor" INTEGER,
  "own_contribution_minor" INTEGER,
  "ai_assisted" INTEGER DEFAULT 0 NOT NULL,
  "package_generated_at" TEXT,
  "submitted_at" TEXT,
  "submission_note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_applications_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_applications_call_id_fkey" FOREIGN KEY (call_id) REFERENCES grant_calls(id),
  CONSTRAINT "grant_applications_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "grant_applications_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_applications_own_contribution_minor_check" CHECK (((own_contribution_minor IS NULL) OR (own_contribution_minor >= 0))),
  CONSTRAINT "grant_applications_project_budget_minor_check" CHECK (((project_budget_minor IS NULL) OR (project_budget_minor >= 0))),
  CONSTRAINT "grant_applications_requested_minor_check" CHECK (((requested_minor IS NULL) OR (requested_minor >= 0))),
  CONSTRAINT "grant_applications_status_check" CHECK ((status IN ('draft', 'ready', 'submitted_manual', 'submitted_integration')))
);

CREATE TABLE "grant_budget_lines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "project_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "limit_minor" INTEGER NOT NULL,
  "is_indirect" INTEGER DEFAULT 0 NOT NULL,
  "ordinal" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_budget_lines_project_id_name_key" UNIQUE (project_id, name),
  CONSTRAINT "grant_budget_lines_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_budget_lines_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_budget_lines_project_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES grant_projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "grant_budget_lines_limit_minor_check" CHECK ((limit_minor > 0))
);

CREATE TABLE "grant_calls" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "grantor" TEXT NOT NULL,
  "deadline" TEXT NOT NULL,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "eligibility_notes" TEXT,
  "regulation_url" TEXT,
  "regulation_document_id" TEXT,
  "max_amount_minor" INTEGER,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "source_id" TEXT,
  "external_ref" TEXT,
  "fetched_at" TEXT,
  "deadline_type" TEXT DEFAULT 'official' NOT NULL,
  "target_groups" TEXT DEFAULT '[]' NOT NULL,
  "regions" TEXT DEFAULT '[]' NOT NULL,
  "industries" TEXT DEFAULT '[]' NOT NULL,
  "submission_url" TEXT,
  CONSTRAINT "grant_calls_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_calls_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "grant_calls_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_calls_regulation_document_id_fkey" FOREIGN KEY (regulation_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "grant_calls_deadline_type_check" CHECK ((deadline_type IN ('official', 'statutory', 'contractual', 'internal'))),
  CONSTRAINT "grant_calls_max_amount_minor_check" CHECK (((max_amount_minor IS NULL) OR (max_amount_minor >= 0))),
  CONSTRAINT "grant_calls_source_check" CHECK ((source IN ('manual', 'rss', 'api'))),
  CONSTRAINT "grant_calls_status_check" CHECK ((status IN ('open', 'applied', 'closed', 'rejected')))
);

CREATE TABLE "grant_deadlines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'report' NOT NULL,
  "due_date" TEXT NOT NULL,
  "status" TEXT DEFAULT 'upcoming' NOT NULL,
  "completed_at" TEXT,
  "completed_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_deadlines_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_deadlines_completed_by_fkey" FOREIGN KEY (completed_by) REFERENCES users(id),
  CONSTRAINT "grant_deadlines_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_deadlines_project_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES grant_projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "grant_deadlines_kind_check" CHECK ((kind IN ('report', 'final-report', 'other'))),
  CONSTRAINT "grant_deadlines_status_check" CHECK ((status IN ('upcoming', 'done')))
);

CREATE TABLE "grant_feed_candidates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "link" TEXT NOT NULL,
  "published_at" TEXT,
  "description" TEXT,
  "status" TEXT DEFAULT 'new' NOT NULL,
  "promoted_call_id" TEXT,
  "fetched_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_feed_candidates_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_feed_candidates_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_feed_candidates_promoted_call_id_fkey" FOREIGN KEY (promoted_call_id) REFERENCES grant_calls(id),
  CONSTRAINT "grant_feed_candidates_status_check" CHECK ((status IN ('new', 'promoted', 'dismissed')))
);

CREATE TABLE "grant_feed_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "items_new" INTEGER DEFAULT 0 NOT NULL,
  "error" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_feed_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_feed_runs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "grant_feed_runs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_feed_runs_status_check" CHECK ((status IN ('ok', 'error', 'not_configured')))
);

CREATE TABLE "grant_matches" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "call_id" TEXT NOT NULL,
  "score" INTEGER NOT NULL,
  "eligible" INTEGER NOT NULL,
  "reasons" TEXT DEFAULT '[]' NOT NULL,
  "days_to_deadline" INTEGER,
  "computed_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_matches_organization_id_call_id_key" UNIQUE (organization_id, call_id),
  CONSTRAINT "grant_matches_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_matches_call_id_fkey" FOREIGN KEY (call_id) REFERENCES grant_calls(id),
  CONSTRAINT "grant_matches_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_matches_score_check" CHECK (((score >= 0) AND (score <= 100)))
);

CREATE TABLE "grant_preferences" (
  "organization_id" TEXT NOT NULL,
  "region" TEXT,
  "industries" TEXT DEFAULT '[]' NOT NULL,
  "updated_by" TEXT,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_preferences_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "grant_preferences_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_preferences_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id)
);

CREATE TABLE "grant_projects" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "grantor" TEXT NOT NULL,
  "contract_number" TEXT,
  "period_start" TEXT NOT NULL,
  "period_end" TEXT NOT NULL,
  "grant_amount_minor" INTEGER NOT NULL,
  "own_contribution_required_minor" INTEGER DEFAULT 0 NOT NULL,
  "own_contribution_required_bps" INTEGER,
  "indirect_cost_limit_bps" INTEGER,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_projects_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_projects_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "grant_projects_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_projects_check" CHECK ((period_end >= period_start)),
  CONSTRAINT "grant_projects_grant_amount_minor_check" CHECK ((grant_amount_minor > 0)),
  CONSTRAINT "grant_projects_indirect_cost_limit_bps_check" CHECK (((indirect_cost_limit_bps IS NULL) OR ((indirect_cost_limit_bps >= 0) AND (indirect_cost_limit_bps <= 10000)))),
  CONSTRAINT "grant_projects_own_contribution_required_bps_check" CHECK (((own_contribution_required_bps IS NULL) OR ((own_contribution_required_bps >= 0) AND (own_contribution_required_bps <= 10000)))),
  CONSTRAINT "grant_projects_own_contribution_required_minor_check" CHECK ((own_contribution_required_minor >= 0)),
  CONSTRAINT "grant_projects_status_check" CHECK ((status IN ('draft', 'active', 'settling', 'closed')))
);

CREATE TABLE "grant_tranches" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "project_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "planned_date" TEXT NOT NULL,
  "planned_amount_minor" INTEGER NOT NULL,
  "received_date" TEXT,
  "received_amount_minor" INTEGER,
  "transaction_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "grant_tranches_pkey" PRIMARY KEY (id),
  CONSTRAINT "grant_tranches_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "grant_tranches_project_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES grant_projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "grant_tranches_transaction_id_fkey" FOREIGN KEY (transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id),
  CONSTRAINT "grant_tranches_check" CHECK (((received_date IS NULL) = (received_amount_minor IS NULL))),
  CONSTRAINT "grant_tranches_planned_amount_minor_check" CHECK ((planned_amount_minor > 0)),
  CONSTRAINT "grant_tranches_received_amount_minor_check" CHECK (((received_amount_minor IS NULL) OR (received_amount_minor > 0)))
);

CREATE TABLE "household_bills" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "payee" TEXT,
  "category" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "next_due_date" TEXT NOT NULL,
  "recurrence" TEXT DEFAULT 'monthly' NOT NULL,
  "active" INTEGER DEFAULT 1 NOT NULL,
  "last_paid_date" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "household_bills_pkey" PRIMARY KEY (id),
  CONSTRAINT "household_bills_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "household_bills_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "household_bills_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "household_bills_category_check" CHECK ((category IN ('housing', 'utilities', 'food', 'transport', 'health', 'children', 'entertainment', 'subscriptions', 'installments', 'savings', 'other'))),
  CONSTRAINT "household_bills_recurrence_check" CHECK ((recurrence IN ('monthly', 'quarterly', 'yearly')))
);

CREATE TABLE "household_budget_plans" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "month" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "planned_minor" INTEGER NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "household_budget_plans_organization_id_month_category_key" UNIQUE (organization_id, month, category),
  CONSTRAINT "household_budget_plans_pkey" PRIMARY KEY (id),
  CONSTRAINT "household_budget_plans_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "household_budget_plans_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "household_budget_plans_category_check" CHECK ((category IN ('income', 'housing', 'utilities', 'food', 'transport', 'health', 'children', 'entertainment', 'subscriptions', 'installments', 'savings', 'other'))),
  CONSTRAINT "household_budget_plans_planned_minor_check" CHECK ((planned_minor >= 0))
);

CREATE TABLE "household_category_rules" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "match_value" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "evidence_count" INTEGER DEFAULT 1 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "household_category_rules_organization_id_match_value_key" UNIQUE (organization_id, match_value),
  CONSTRAINT "household_category_rules_pkey" PRIMARY KEY (id),
  CONSTRAINT "household_category_rules_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "household_category_rules_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "household_category_rules_category_check" CHECK ((category IN ('housing', 'utilities', 'food', 'transport', 'health', 'children', 'entertainment', 'subscriptions', 'installments', 'savings', 'other'))),
  CONSTRAINT "household_category_rules_evidence_count_check" CHECK ((evidence_count > 0))
);

CREATE TABLE "household_debts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "lender" TEXT,
  "balance_minor" INTEGER NOT NULL,
  "installment_minor" INTEGER NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "due_day" INTEGER DEFAULT 10 NOT NULL,
  "interest_rate_bps" INTEGER,
  "end_date" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "household_debts_pkey" PRIMARY KEY (id),
  CONSTRAINT "household_debts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "household_debts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "household_debts_balance_minor_check" CHECK ((balance_minor >= 0)),
  CONSTRAINT "household_debts_due_day_check" CHECK (((due_day >= 1) AND (due_day <= 28))),
  CONSTRAINT "household_debts_installment_minor_check" CHECK ((installment_minor > 0)),
  CONSTRAINT "household_debts_interest_rate_bps_check" CHECK (((interest_rate_bps IS NULL) OR (interest_rate_bps >= 0))),
  CONSTRAINT "household_debts_status_check" CHECK ((status IN ('active', 'paid')))
);

CREATE TABLE "household_entries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "entry_date" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "bank_transaction_id" TEXT,
  "document_id" TEXT,
  "category_source" TEXT DEFAULT 'manual' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "household_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "household_entries_bank_transaction_id_fkey" FOREIGN KEY (bank_transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id),
  CONSTRAINT "household_entries_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "household_entries_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "household_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "household_entries_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "household_entries_category_check" CHECK ((category IN ('income', 'housing', 'utilities', 'food', 'transport', 'health', 'children', 'entertainment', 'subscriptions', 'installments', 'savings', 'other'))),
  CONSTRAINT "household_entries_category_source_check" CHECK ((category_source IN ('manual', 'builtin', 'learned-rule', 'user'))),
  CONSTRAINT "household_entries_check" CHECK (((kind = 'income') = (category = 'income'))),
  CONSTRAINT "household_entries_kind_check" CHECK ((kind IN ('income', 'expense'))),
  CONSTRAINT "household_entries_source_check" CHECK ((source IN ('manual', 'bank')))
);

CREATE TABLE "household_goals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'savings' NOT NULL,
  "target_minor" INTEGER NOT NULL,
  "current_minor" INTEGER DEFAULT 0 NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "deadline" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "household_goals_pkey" PRIMARY KEY (id),
  CONSTRAINT "household_goals_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "household_goals_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "household_goals_current_minor_check" CHECK ((current_minor >= 0)),
  CONSTRAINT "household_goals_kind_check" CHECK ((kind IN ('savings', 'emergency'))),
  CONSTRAINT "household_goals_target_minor_check" CHECK ((target_minor > 0))
);

CREATE TABLE "household_subscriptions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "previous_amount_minor" INTEGER,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "period" TEXT DEFAULT 'monthly' NOT NULL,
  "next_renewal_date" TEXT NOT NULL,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "household_subscriptions_pkey" PRIMARY KEY (id),
  CONSTRAINT "household_subscriptions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "household_subscriptions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "household_subscriptions_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "household_subscriptions_period_check" CHECK ((period IN ('monthly', 'yearly'))),
  CONSTRAINT "household_subscriptions_previous_amount_minor_check" CHECK (((previous_amount_minor IS NULL) OR (previous_amount_minor > 0))),
  CONSTRAINT "household_subscriptions_status_check" CHECK ((status IN ('active', 'cancelled')))
);

CREATE TABLE "hr_lifecycle_flows" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "employee_id" TEXT,
  "employee_name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "start_date" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "hr_lifecycle_flows_pkey" PRIMARY KEY (id),
  CONSTRAINT "hr_lifecycle_flows_case_id_fkey" FOREIGN KEY (case_id) REFERENCES cases(id),
  CONSTRAINT "hr_lifecycle_flows_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "hr_lifecycle_flows_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES employees(id),
  CONSTRAINT "hr_lifecycle_flows_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "hr_lifecycle_flows_kind_check" CHECK ((kind IN ('onboarding', 'offboarding')))
);

CREATE TABLE "identity_profiles" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "subject_kind" TEXT NOT NULL,
  "full_name" TEXT NOT NULL,
  "pesel_encrypted" TEXT,
  "pesel_masked" TEXT,
  "pesel_hash" TEXT,
  "nip" TEXT,
  "regon" TEXT,
  "krs" TEXT,
  "addresses" TEXT DEFAULT '[]' NOT NULL,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "verification_method" TEXT,
  "verified_at" TEXT,
  "evidence_document_id" TEXT,
  "notes" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "identity_profiles_organization_id_subject_kind_key" UNIQUE (organization_id, subject_kind),
  CONSTRAINT "identity_profiles_pkey" PRIMARY KEY (id),
  CONSTRAINT "identity_profiles_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "identity_profiles_evidence_document_id_fkey" FOREIGN KEY (evidence_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "identity_profiles_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "identity_profiles_source_check" CHECK ((source IN ('manual', 'krs', 'ceidg', 'regon', 'document'))),
  CONSTRAINT "identity_profiles_subject_kind_check" CHECK ((subject_kind IN ('person', 'organization')))
);

CREATE TABLE "inventory_settings" (
  "organization_id" TEXT NOT NULL,
  "valuation_method" TEXT DEFAULT 'fifo' NOT NULL,
  "allow_negative_stock" INTEGER DEFAULT 0 NOT NULL,
  "auto_issue_on_invoice" INTEGER DEFAULT 0 NOT NULL,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "inventory_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "inventory_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "inventory_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "inventory_settings_valuation_method_check" CHECK ((valuation_method IN ('fifo', 'average')))
);

CREATE TABLE "job_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "job_id" TEXT NOT NULL,
  "slot_at" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "trigger" TEXT DEFAULT 'dispatch' NOT NULL,
  "started_at" TEXT,
  "finished_at" TEXT,
  "duration_ms" INTEGER,
  "result" TEXT,
  "error" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "job_runs_job_id_slot_at_key" UNIQUE (job_id, slot_at),
  CONSTRAINT "job_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "job_runs_duration_ms_check" CHECK (((duration_ms IS NULL) OR (duration_ms >= 0))),
  CONSTRAINT "job_runs_status_check" CHECK ((status IN ('running', 'done', 'failed', 'skipped'))),
  CONSTRAINT "job_runs_trigger_check" CHECK ((trigger IN ('dispatch', 'catch-up', 'manual', 'skipped')))
);

CREATE TABLE "journal_entries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "status" TEXT NOT NULL,
  "reverses_entry_id" TEXT,
  "created_by" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "entry_date" TEXT,
  "source_type" TEXT,
  "source_id" TEXT,
  "posted_at" TEXT,
  "reversed_by_entry_id" TEXT,
  CONSTRAINT "journal_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "journal_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "journal_entries_organization_id_period_fkey" FOREIGN KEY (organization_id, period) REFERENCES accounting_periods(organization_id, period),
  CONSTRAINT "journal_entries_reversed_by_entry_id_fkey" FOREIGN KEY (reversed_by_entry_id, organization_id) REFERENCES journal_entries(id, organization_id),
  CONSTRAINT "journal_entries_reverses_entry_id_fkey" FOREIGN KEY (reverses_entry_id, organization_id) REFERENCES journal_entries(id, organization_id),
  CONSTRAINT "journal_entries_status_check" CHECK ((status IN ('draft', 'proposed', 'posted', 'reversed')))
);

CREATE TABLE "journal_entry_evidence" (
  "entry_id" TEXT NOT NULL,
  "document_id" TEXT NOT NULL,
  CONSTRAINT "journal_entry_evidence_pkey" PRIMARY KEY (entry_id, document_id),
  CONSTRAINT "journal_entry_evidence_document_id_fkey" FOREIGN KEY (document_id) REFERENCES documents(id),
  CONSTRAINT "journal_entry_evidence_entry_id_fkey" FOREIGN KEY (entry_id) REFERENCES journal_entries(id)
);

CREATE TABLE "journal_lines" (
  "entry_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "account_code" TEXT NOT NULL,
  "debit_minor" INTEGER DEFAULT 0 NOT NULL,
  "credit_minor" INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT "journal_lines_entry_id_fkey" FOREIGN KEY (entry_id, organization_id) REFERENCES journal_entries(id, organization_id),
  CONSTRAINT "journal_lines_organization_id_account_code_fkey" FOREIGN KEY (organization_id, account_code) REFERENCES accounts(organization_id, code),
  CONSTRAINT "journal_lines_check" CHECK ((NOT ((debit_minor > 0) AND (credit_minor > 0)))),
  CONSTRAINT "journal_lines_check1" CHECK (((debit_minor + credit_minor) > 0)),
  CONSTRAINT "journal_lines_credit_minor_check" CHECK ((credit_minor >= 0)),
  CONSTRAINT "journal_lines_debit_minor_check" CHECK ((debit_minor >= 0))
);

CREATE TABLE "jpk_files" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "declaration_period" TEXT,
  "structure_version" INTEGER DEFAULT 3 NOT NULL,
  "correction_no" INTEGER DEFAULT 0 NOT NULL,
  "correction_reason" TEXT,
  "status" TEXT DEFAULT 'generated' NOT NULL,
  "checksum" TEXT NOT NULL,
  "document_id" TEXT NOT NULL,
  "upo_document_id" TEXT,
  "validation" TEXT DEFAULT '{}' NOT NULL,
  "declaration" TEXT,
  "sales_count" INTEGER DEFAULT 0 NOT NULL,
  "purchase_count" INTEGER DEFAULT 0 NOT NULL,
  "output_vat_minor" INTEGER,
  "input_vat_minor" INTEGER,
  "payable_minor" INTEGER,
  "excess_minor" INTEGER,
  "generated_by" TEXT,
  "submitted_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "jpk_files_organization_id_kind_period_correction_no_key" UNIQUE (organization_id, kind, period, correction_no),
  CONSTRAINT "jpk_files_pkey" PRIMARY KEY (id),
  CONSTRAINT "jpk_files_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "jpk_files_generated_by_fkey" FOREIGN KEY (generated_by) REFERENCES users(id),
  CONSTRAINT "jpk_files_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "jpk_files_upo_document_id_fkey" FOREIGN KEY (upo_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "jpk_files_correction_no_check" CHECK ((correction_no >= 0)),
  CONSTRAINT "jpk_files_kind_check" CHECK ((kind IN ('monthly', 'quarterly'))),
  CONSTRAINT "jpk_files_period_check" CHECK (((period GLOB '[0-9][0-9][0-9][0-9]-0[1-9]' OR period GLOB '[0-9][0-9][0-9][0-9]-1[0-2]'))),
  CONSTRAINT "jpk_files_status_check" CHECK ((status IN ('generated', 'validated', 'submitted', 'accepted', 'rejected')))
);

CREATE TABLE "ksef_connections" (
  "organization_id" TEXT NOT NULL,
  "nip" TEXT NOT NULL,
  "encrypted_token" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "status" TEXT DEFAULT 'connected' NOT NULL,
  "last_verified_at" TEXT,
  "last_sync_at" TEXT,
  "last_error" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ksef_connections_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "ksef_connections_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "ksef_connections_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "ksef_connections_environment_check" CHECK ((environment IN ('test', 'demo', 'prod'))),
  CONSTRAINT "ksef_connections_status_check" CHECK ((status IN ('connected', 'error')))
);

CREATE TABLE "learning_parameters" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "parameter_key" TEXT NOT NULL,
  "value" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "active" INTEGER DEFAULT 1 NOT NULL,
  "source_proposal_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "learning_parameters_organization_id_parameter_key_version_key" UNIQUE (organization_id, parameter_key, version),
  CONSTRAINT "learning_parameters_pkey" PRIMARY KEY (id),
  CONSTRAINT "learning_parameters_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "learning_parameters_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "learning_parameters_source_proposal_id_fkey" FOREIGN KEY (source_proposal_id, organization_id) REFERENCES tuning_proposals(id, organization_id),
  CONSTRAINT "learning_parameters_value_check" CHECK (((value >= '-15') AND (value <= 15))),
  CONSTRAINT "learning_parameters_version_check" CHECK ((version >= 1))
);

CREATE TABLE "learning_proposals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "problem" TEXT NOT NULL,
  "cause" TEXT DEFAULT '' NOT NULL,
  "proposal" TEXT NOT NULL,
  "scope" TEXT DEFAULT 'process' NOT NULL,
  "stage" TEXT DEFAULT 'propose' NOT NULL,
  "cycle_step" TEXT DEFAULT 'OBSERVE' NOT NULL,
  "evidence" TEXT DEFAULT '' NOT NULL,
  "test_result" TEXT DEFAULT '' NOT NULL,
  "metrics" TEXT DEFAULT '{}' NOT NULL,
  "created_by" TEXT,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "learning_proposals_pkey" PRIMARY KEY (id),
  CONSTRAINT "learning_proposals_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "learning_proposals_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "learning_proposals_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "learning_proposals_cycle_step_check" CHECK ((cycle_step IN ('OBSERVE', 'CAPTURE', 'CLASSIFY', 'ANALYZE', 'VERIFY', 'GENERALIZE', 'PROPOSE', 'TEST', 'APPROVE', 'DEPLOY', 'EVALUATE', 'REMEMBER'))),
  CONSTRAINT "learning_proposals_stage_check" CHECK ((stage IN ('propose', 'review', 'test', 'approve', 'deploy', 'monitor', 'rollback', 'rejected', 'done')))
);

CREATE TABLE "learning_rule_proposals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "loop" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "rationale" TEXT NOT NULL,
  "evidence" TEXT DEFAULT '{}' NOT NULL,
  "evidence_count" INTEGER DEFAULT 0 NOT NULL,
  "shadow" TEXT DEFAULT '{}' NOT NULL,
  "status" TEXT DEFAULT 'proposed' NOT NULL,
  "category_rule_id" TEXT,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "learning_rule_proposals_pkey" PRIMARY KEY (id),
  CONSTRAINT "learning_rule_proposals_category_rule_id_fkey" FOREIGN KEY (category_rule_id, organization_id) REFERENCES bank_category_rules(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "learning_rule_proposals_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "learning_rule_proposals_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "learning_rule_proposals_evidence_count_check" CHECK ((evidence_count >= 0)),
  CONSTRAINT "learning_rule_proposals_loop_check" CHECK ((loop IN ('categorization', 'matching', 'extraction', 'forecast', 'collections', 'offers'))),
  CONSTRAINT "learning_rule_proposals_status_check" CHECK ((status IN ('proposed', 'approved', 'rejected')))
);

CREATE TABLE "legal_act_impacts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "act_id" TEXT NOT NULL,
  "profile" TEXT NOT NULL,
  "matched_terms" TEXT DEFAULT '[]' NOT NULL,
  "rationale" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "legal_act_impacts_act_id_profile_key" UNIQUE (act_id, profile),
  CONSTRAINT "legal_act_impacts_pkey" PRIMARY KEY (id),
  CONSTRAINT "legal_act_impacts_act_id_fkey" FOREIGN KEY (act_id, organization_id) REFERENCES legal_acts(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "legal_act_impacts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "legal_act_impacts_profile_check" CHECK ((profile IN ('PRIVATE', 'JDG', 'COMPANY', 'FOUNDATION')))
);

CREATE TABLE "legal_acts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "eli" TEXT,
  "address" TEXT,
  "display_address" TEXT,
  "title" TEXT NOT NULL,
  "act_type" TEXT,
  "status_text" TEXT,
  "stage" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "source_name" TEXT NOT NULL,
  "source_url" TEXT NOT NULL,
  "promulgation_date" TEXT,
  "announcement_date" TEXT,
  "entry_into_force_date" TEXT,
  "valid_from" TEXT,
  "repeal_date" TEXT,
  "keywords" TEXT DEFAULT '[]' NOT NULL,
  "description" TEXT,
  "transitional_notes" TEXT,
  "transitional_confirmed_by" TEXT,
  "transitional_confirmed_at" TEXT,
  "fetched_at" TEXT,
  "metadata" TEXT DEFAULT '{}' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "legal_acts_pkey" PRIMARY KEY (id),
  CONSTRAINT "legal_acts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "legal_acts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "legal_acts_transitional_confirmed_by_fkey" FOREIGN KEY (transitional_confirmed_by) REFERENCES users(id),
  CONSTRAINT "legal_acts_source_check" CHECK ((source IN ('eli', 'manual'))),
  CONSTRAINT "legal_acts_source_url_check" CHECK ((source_url  LIKE  'https://%')),
  CONSTRAINT "legal_acts_stage_check" CHECK ((stage IN ('draft', 'published-not-in-force', 'in-force', 'repealed', 'unknown')))
);

CREATE TABLE "legal_changes" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT,
  "dedupe_key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "legal_basis" TEXT NOT NULL,
  "source_name" TEXT NOT NULL,
  "source_url" TEXT NOT NULL,
  "effective_date" TEXT NOT NULL,
  "applies_to" TEXT DEFAULT '[]' NOT NULL,
  "impact" TEXT NOT NULL,
  "origin" TEXT DEFAULT 'manual' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "legal_changes_pkey" PRIMARY KEY (id),
  CONSTRAINT "legal_changes_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "legal_changes_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "legal_changes_origin_check" CHECK ((origin IN ('seed', 'manual'))),
  CONSTRAINT "legal_changes_source_url_check" CHECK ((source_url  LIKE  'https://%'))
);

CREATE TABLE "legal_documents" (
  "kind" TEXT NOT NULL,
  "version" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "effective_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "is_current" INTEGER DEFAULT 0 NOT NULL,
  "draft" INTEGER DEFAULT 1 NOT NULL,
  CONSTRAINT "legal_documents_pkey" PRIMARY KEY (kind, version),
  CONSTRAINT "legal_documents_kind_check" CHECK ((kind IN ('terms', 'privacy', 'dpa', 'cookies')))
);

CREATE TABLE "legal_holds" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "legal_basis" TEXT NOT NULL,
  "retain_until" TEXT NOT NULL,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "notes" TEXT,
  "created_by" TEXT,
  "released_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "legal_holds_pkey" PRIMARY KEY (id),
  CONSTRAINT "legal_holds_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "legal_holds_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT "legal_holds_category_check" CHECK ((category IN ('accounting-tax', 'billing', 'audit'))),
  CONSTRAINT "legal_holds_status_check" CHECK ((status IN ('active', 'released')))
);

CREATE TABLE "legal_profiles" (
  "organization_id" TEXT NOT NULL,
  "fiscal_year_end_month" INTEGER DEFAULT 12 NOT NULL,
  "opp_status" INTEGER DEFAULT 0 NOT NULL,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "legal_profiles_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "legal_profiles_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "legal_profiles_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "legal_profiles_fiscal_year_end_month_check" CHECK (((fiscal_year_end_month >= 1) AND (fiscal_year_end_month <= 12)))
);

CREATE TABLE "legal_tasks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "act_id" TEXT,
  "kind" TEXT NOT NULL,
  "threshold_days" INTEGER,
  "title" TEXT NOT NULL,
  "due_date" TEXT NOT NULL,
  "status" TEXT DEFAULT 'open' NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "completed_by" TEXT,
  "completed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "legal_tasks_pkey" PRIMARY KEY (id),
  CONSTRAINT "legal_tasks_act_id_fkey" FOREIGN KEY (act_id, organization_id) REFERENCES legal_acts(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "legal_tasks_completed_by_fkey" FOREIGN KEY (completed_by) REFERENCES users(id),
  CONSTRAINT "legal_tasks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "legal_tasks_kind_check" CHECK ((kind IN ('entry-into-force-alert', 'review'))),
  CONSTRAINT "legal_tasks_status_check" CHECK ((status IN ('open', 'done', 'dismissed')))
);

CREATE TABLE "lifecycle_artifacts" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "process_id" TEXT NOT NULL,
  "stage_key" TEXT NOT NULL,
  "artifact_kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "data" TEXT DEFAULT '{}' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "lifecycle_artifacts_pkey" PRIMARY KEY (id),
  CONSTRAINT "lifecycle_artifacts_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "lifecycle_artifacts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "lifecycle_artifacts_process_id_fkey" FOREIGN KEY (process_id) REFERENCES lifecycle_processes(id)
);

CREATE TABLE "lifecycle_filings" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "process_id" TEXT NOT NULL,
  "filing_kind" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "submitted_on" TEXT,
  "reference" TEXT,
  "note" TEXT,
  "evidence_document_id" TEXT,
  "created_by" TEXT,
  "confirmed_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "lifecycle_filings_process_id_filing_kind_key" UNIQUE (process_id, filing_kind),
  CONSTRAINT "lifecycle_filings_pkey" PRIMARY KEY (id),
  CONSTRAINT "lifecycle_filings_confirmed_by_fkey" FOREIGN KEY (confirmed_by) REFERENCES users(id),
  CONSTRAINT "lifecycle_filings_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "lifecycle_filings_evidence_document_id_fkey" FOREIGN KEY (evidence_document_id) REFERENCES documents(id),
  CONSTRAINT "lifecycle_filings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "lifecycle_filings_process_id_fkey" FOREIGN KEY (process_id) REFERENCES lifecycle_processes(id),
  CONSTRAINT "lifecycle_filings_channel_check" CHECK ((channel IN ('ceidg', 'krs-prs', 'msig', 'zus-pue', 'tax-office', 'manual'))),
  CONSTRAINT "lifecycle_filings_status_check" CHECK ((status IN ('prepared', 'submitted_confirmed')))
);

CREATE TABLE "lifecycle_processes" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "subtype" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "params" TEXT DEFAULT '{}' NOT NULL,
  "rules_version" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "completed_at" TEXT,
  CONSTRAINT "lifecycle_processes_pkey" PRIMARY KEY (id),
  CONSTRAINT "lifecycle_processes_case_id_fkey" FOREIGN KEY (case_id) REFERENCES cases(id),
  CONSTRAINT "lifecycle_processes_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "lifecycle_processes_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "lifecycle_processes_kind_check" CHECK ((kind IN ('jdg_suspension', 'jdg_closure', 'company_liquidation', 'foundation_dissolution'))),
  CONSTRAINT "lifecycle_processes_status_check" CHECK ((status IN ('active', 'completed', 'cancelled'))),
  CONSTRAINT "lifecycle_processes_subtype_check" CHECK (((subtype IS NULL) OR (subtype IN ('foundation', 'family_foundation'))))
);

CREATE TABLE "lifecycle_stages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "process_id" TEXT NOT NULL,
  "stage_key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "sort_order" INTEGER DEFAULT 0 NOT NULL,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "blocked_reason" TEXT,
  "completed_by" TEXT,
  "completed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "lifecycle_stages_process_id_stage_key_key" UNIQUE (process_id, stage_key),
  CONSTRAINT "lifecycle_stages_pkey" PRIMARY KEY (id),
  CONSTRAINT "lifecycle_stages_completed_by_fkey" FOREIGN KEY (completed_by) REFERENCES users(id),
  CONSTRAINT "lifecycle_stages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "lifecycle_stages_process_id_fkey" FOREIGN KEY (process_id) REFERENCES lifecycle_processes(id),
  CONSTRAINT "lifecycle_stages_status_check" CHECK ((status IN ('pending', 'done', 'skipped')))
);

CREATE TABLE "mailbox_messages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "case_id" TEXT,
  "direction" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "sender" TEXT,
  "recipient" TEXT,
  "subject" TEXT NOT NULL,
  "body" TEXT DEFAULT '' NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "external_id" TEXT,
  "document_id" TEXT,
  "document_hash" TEXT,
  "evidence_note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "sent_at" TEXT,
  "received_at" TEXT,
  "claimed_at" TEXT,
  CONSTRAINT "mailbox_messages_pkey" PRIMARY KEY (id),
  CONSTRAINT "mailbox_messages_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "mailbox_messages_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "mailbox_messages_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "mailbox_messages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "mailbox_messages_channel_check" CHECK ((channel IN ('email', 'e-delivery', 'post', 'manual'))),
  CONSTRAINT "mailbox_messages_direction_check" CHECK ((direction IN ('in', 'out'))),
  CONSTRAINT "mailbox_messages_status_check" CHECK ((status IN ('draft', 'prepared', 'sending', 'sent', 'delivered', 'received', 'failed', 'manual_sent')))
);

CREATE TABLE "mandate_usage" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "mandate_id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "status" TEXT DEFAULT 'reserved' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "mandate_usage_operation_id_key" UNIQUE (operation_id),
  CONSTRAINT "mandate_usage_pkey" PRIMARY KEY (id),
  CONSTRAINT "mandate_usage_mandate_id_fkey" FOREIGN KEY (mandate_id, organization_id) REFERENCES mandates(id, organization_id),
  CONSTRAINT "mandate_usage_operation_id_fkey" FOREIGN KEY (operation_id, organization_id) REFERENCES pcafe_operations(id, organization_id),
  CONSTRAINT "mandate_usage_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "mandate_usage_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "mandate_usage_status_check" CHECK ((status IN ('reserved', 'consumed', 'released')))
);

CREATE TABLE "mandates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "actions" TEXT NOT NULL,
  "single_limit_minor" INTEGER NOT NULL,
  "monthly_limit_minor" INTEGER NOT NULL,
  "counterparty_allow" TEXT DEFAULT '[]' NOT NULL,
  "counterparty_deny" TEXT DEFAULT '[]' NOT NULL,
  "window_json" TEXT DEFAULT '{"days": [], "toHour": 24, "fromHour": 0}' NOT NULL,
  "min_confidence" REAL DEFAULT 0.8 NOT NULL,
  "valid_from" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "valid_to" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "suspend_reason" TEXT,
  "created_by" TEXT NOT NULL,
  "created_with_mfa" INTEGER DEFAULT 0 NOT NULL,
  "revoked_by" TEXT,
  "revoked_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "daily_limit_minor" INTEGER,
  "daily_execution_limit" INTEGER,
  "auto_execute" INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT "mandates_pkey" PRIMARY KEY (id),
  CONSTRAINT "mandates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "mandates_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "mandates_revoked_by_fkey" FOREIGN KEY (revoked_by) REFERENCES users(id),
  CONSTRAINT "mandates_check" CHECK ((monthly_limit_minor >= single_limit_minor)),
  CONSTRAINT "mandates_check1" CHECK (((valid_to IS NULL) OR (valid_to > valid_from))),
  CONSTRAINT "mandates_daily_execution_limit_check" CHECK (((daily_execution_limit IS NULL) OR ((daily_execution_limit >= 1) AND (daily_execution_limit <= 1000)))),
  CONSTRAINT "mandates_daily_limit_gte_single_check" CHECK (((daily_limit_minor IS NULL) OR (daily_limit_minor >= single_limit_minor))),
  CONSTRAINT "mandates_daily_limit_positive_check" CHECK (((daily_limit_minor IS NULL) OR (daily_limit_minor > 0))),
  CONSTRAINT "mandates_min_confidence_check" CHECK (((min_confidence >= (0)) AND (min_confidence <= (1)))),
  CONSTRAINT "mandates_single_limit_minor_check" CHECK ((single_limit_minor > 0)),
  CONSTRAINT "mandates_status_check" CHECK ((status IN ('active', 'paused', 'revoked')))
);

CREATE TABLE "memberships" (
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "invited_by" TEXT,
  CONSTRAINT "memberships_pkey" PRIMARY KEY (organization_id, user_id),
  CONSTRAINT "memberships_invited_by_fkey" FOREIGN KEY (invited_by) REFERENCES users(id),
  CONSTRAINT "memberships_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE "memory_records" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "memory_type" TEXT NOT NULL,
  "classification" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "source_type" TEXT NOT NULL,
  "source_reference" TEXT NOT NULL,
  "confidence" INTEGER NOT NULL,
  "verification_status" TEXT DEFAULT 'unverified' NOT NULL,
  "importance" INTEGER DEFAULT 3 NOT NULL,
  "valid_from" TEXT,
  "valid_until" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "superseded_by" TEXT,
  "dedupe_hash" TEXT NOT NULL,
  "seed_key" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "memory_records_pkey" PRIMARY KEY (id),
  CONSTRAINT "memory_records_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "memory_records_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "memory_records_superseded_by_fkey" FOREIGN KEY (superseded_by, organization_id) REFERENCES memory_records(id, organization_id),
  CONSTRAINT "memory_records_check" CHECK (((valid_until IS NULL) OR (valid_from IS NULL) OR (valid_until >= valid_from))),
  CONSTRAINT "memory_records_classification_check" CHECK ((classification IN ('EXPLICIT_DECISION', 'APPROVED_PROPOSAL', 'REQUIREMENT', 'PREFERENCE', 'REJECTED_IDEA', 'CORRECTION', 'OPEN_QUESTION', 'ASSUMPTION', 'TECHNICAL_FACT', 'EXTERNAL_FACT', 'HISTORICAL_INFORMATION'))),
  CONSTRAINT "memory_records_confidence_check" CHECK (((confidence >= 0) AND (confidence <= 100))),
  CONSTRAINT "memory_records_importance_check" CHECK (((importance >= 1) AND (importance <= 5))),
  CONSTRAINT "memory_records_memory_type_check" CHECK ((memory_type IN ('user', 'project', 'decision', 'experience', 'knowledge', 'task', 'feedback', 'operational'))),
  CONSTRAINT "memory_records_status_check" CHECK ((status IN ('active', 'superseded', 'expired', 'archived'))),
  CONSTRAINT "memory_records_verification_status_check" CHECK ((verification_status IN ('verified', 'unverified', 'stale', 'rejected')))
);

CREATE TABLE "mfa_recovery_codes" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "code_hash" TEXT NOT NULL,
  "used_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY (id),
  CONSTRAINT "mfa_recovery_codes_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE "mfa_secrets" (
  "user_id" TEXT NOT NULL,
  "totp_secret_encrypted" TEXT NOT NULL,
  "confirmed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "pending_secret_encrypted" TEXT,
  "pending_expires_at" TEXT,
  "last_totp_counter" INTEGER,
  CONSTRAINT "mfa_secrets_pkey" PRIMARY KEY (user_id),
  CONSTRAINT "mfa_secrets_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE "mileage_entries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "vehicle_id" TEXT NOT NULL,
  "employee_id" TEXT,
  "entry_date" TEXT NOT NULL,
  "route_from" TEXT NOT NULL,
  "route_to" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "km" TEXT NOT NULL,
  "rate_minor_per_km" INTEGER NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "rule_version" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "mileage_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "mileage_entries_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "mileage_entries_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES employees(id),
  CONSTRAINT "mileage_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "mileage_entries_vehicle_id_fkey" FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  CONSTRAINT "mileage_entries_amount_minor_check" CHECK ((amount_minor >= 0)),
  CONSTRAINT "mileage_entries_km_check" CHECK ((km > (0))),
  CONSTRAINT "mileage_entries_rate_minor_per_km_check" CHECK ((rate_minor_per_km > 0))
);

CREATE TABLE "mileage_route_templates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "vehicle_id" TEXT,
  "label" TEXT NOT NULL,
  "route_from" TEXT NOT NULL,
  "route_to" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "km" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "mileage_route_templates_organization_id_label_key" UNIQUE (organization_id, label),
  CONSTRAINT "mileage_route_templates_pkey" PRIMARY KEY (id),
  CONSTRAINT "mileage_route_templates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "mileage_route_templates_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "mileage_route_templates_vehicle_id_fkey" FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  CONSTRAINT "mileage_route_templates_km_check" CHECK ((km > (0)))
);

CREATE TABLE "month_close_packages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "payload" TEXT DEFAULT '{}' NOT NULL,
  "prepared_by" TEXT,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "month_close_packages_organization_id_period_key" UNIQUE (organization_id, period),
  CONSTRAINT "month_close_packages_pkey" PRIMARY KEY (id),
  CONSTRAINT "month_close_packages_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "month_close_packages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "month_close_packages_prepared_by_fkey" FOREIGN KEY (prepared_by) REFERENCES users(id),
  CONSTRAINT "month_close_packages_status_check" CHECK ((status IN ('prepared', 'approved', 'rejected')))
);

CREATE TABLE "mutation_idempotency" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "request_hash" TEXT NOT NULL,
  "status" TEXT DEFAULT 'in_progress' NOT NULL,
  "response_status" INTEGER,
  "response_body" TEXT,
  "claimed_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "completed_at" TEXT,
  CONSTRAINT "mutation_idempotency_organization_id_user_id_scope_idempote_key" UNIQUE (organization_id, user_id, scope, idempotency_key),
  CONSTRAINT "mutation_idempotency_pkey" PRIMARY KEY (id),
  CONSTRAINT "mutation_idempotency_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "mutation_idempotency_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "mutation_idempotency_status_check" CHECK ((status IN ('in_progress', 'completed')))
);

CREATE TABLE "ngo_dues" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "member_name" TEXT NOT NULL,
  "period_year" INTEGER NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "paid_date" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ngo_dues_pkey" PRIMARY KEY (id),
  CONSTRAINT "ngo_dues_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "ngo_dues_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "ngo_dues_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "ngo_dues_period_year_check" CHECK (((period_year >= 1990) AND (period_year <= 2100)))
);

CREATE TABLE "ngo_profiles" (
  "organization_id" TEXT NOT NULL,
  "subtype" TEXT DEFAULT 'foundation' NOT NULL,
  "registration_date" TEXT,
  "statutory_audit_required" INTEGER DEFAULT 0 NOT NULL,
  "last_audit_date" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "ngo_profiles_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "ngo_profiles_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "ngo_profiles_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "ngo_profiles_subtype_check" CHECK ((subtype IN ('foundation', 'family_foundation', 'association_registered', 'association_ordinary')))
);

CREATE TABLE "notification_digests" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "digest_date" TEXT NOT NULL,
  "item_count" INTEGER DEFAULT 0 NOT NULL,
  "items" TEXT DEFAULT '[]' NOT NULL,
  "channels" TEXT DEFAULT '[]' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "notification_digests_organization_id_user_id_digest_date_key" UNIQUE (organization_id, user_id, digest_date),
  CONSTRAINT "notification_digests_pkey" PRIMARY KEY (id),
  CONSTRAINT "notification_digests_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "notification_digests_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "notification_digests_item_count_check" CHECK ((item_count >= 0))
);

CREATE TABLE "notification_preferences" (
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "in_app" INTEGER DEFAULT 1 NOT NULL,
  "email" INTEGER DEFAULT 0 NOT NULL,
  "push" INTEGER DEFAULT 0 NOT NULL,
  "sms" INTEGER DEFAULT 0 NOT NULL,
  "quiet_from_hour" INTEGER DEFAULT 22 NOT NULL,
  "quiet_to_hour" INTEGER DEFAULT 7 NOT NULL,
  "cooldown_minutes" INTEGER DEFAULT 60 NOT NULL,
  "min_priority" TEXT DEFAULT 'normal' NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "digest_enabled" INTEGER DEFAULT 0 NOT NULL,
  "digest_hour" INTEGER DEFAULT 8 NOT NULL,
  "break_quiet_categories" TEXT DEFAULT '["security","statutory_deadline"]' NOT NULL,
  CONSTRAINT "notification_preferences_pkey" PRIMARY KEY (organization_id, user_id),
  CONSTRAINT "notification_preferences_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "notification_preferences_cooldown_minutes_check" CHECK (((cooldown_minutes >= 0) AND (cooldown_minutes <= 10080))),
  CONSTRAINT "notification_preferences_digest_hour_check" CHECK (((digest_hour >= 0) AND (digest_hour <= 23))),
  CONSTRAINT "notification_preferences_min_priority_check" CHECK ((min_priority IN ('low', 'normal', 'high', 'critical'))),
  CONSTRAINT "notification_preferences_quiet_from_hour_check" CHECK (((quiet_from_hour >= 0) AND (quiet_from_hour <= 23))),
  CONSTRAINT "notification_preferences_quiet_to_hour_check" CHECK (((quiet_to_hour >= 0) AND (quiet_to_hour <= 23)))
);

CREATE TABLE "notifications" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "priority" TEXT DEFAULT 'normal' NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT DEFAULT '' NOT NULL,
  "href" TEXT,
  "status" TEXT DEFAULT 'unread' NOT NULL,
  "suppressed_reason" TEXT,
  "channels" TEXT DEFAULT '[]' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "read_at" TEXT,
  "category" TEXT DEFAULT 'general' NOT NULL,
  CONSTRAINT "notifications_pkey" PRIMARY KEY (id),
  CONSTRAINT "notifications_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "notifications_category_check" CHECK ((category IN ('statutory_deadline', 'approval', 'security', 'finding', 'digest', 'general'))),
  CONSTRAINT "notifications_priority_check" CHECK ((priority IN ('low', 'normal', 'high', 'critical'))),
  CONSTRAINT "notifications_status_check" CHECK ((status IN ('unread', 'read', 'suppressed')))
);

CREATE TABLE "office_document_requests" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "client_organization_id" TEXT NOT NULL,
  "requested_by" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "item_kind" TEXT NOT NULL,
  "status" TEXT DEFAULT 'missing' NOT NULL,
  "reminder_count" INTEGER DEFAULT 0 NOT NULL,
  "last_reminder_at" TEXT,
  "last_reminder_channel" TEXT,
  "last_reminder_status" TEXT,
  "escalation_level" INTEGER DEFAULT 0 NOT NULL,
  "draft_text" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "office_document_requests_client_organization_id_period_item_key" UNIQUE (client_organization_id, period, item_kind),
  CONSTRAINT "office_document_requests_pkey" PRIMARY KEY (id),
  CONSTRAINT "office_document_requests_client_organization_id_fkey" FOREIGN KEY (client_organization_id) REFERENCES organizations(id),
  CONSTRAINT "office_document_requests_requested_by_fkey" FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT "office_document_requests_item_kind_check" CHECK ((item_kind IN ('bank-statement', 'purchase-invoices', 'sales-invoices', 'documents'))),
  CONSTRAINT "office_document_requests_status_check" CHECK ((status IN ('missing', 'requested', 'received', 'waived')))
);

CREATE TABLE "offline_queue_items" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "client_mutation_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "client_created_at" TEXT NOT NULL,
  "synced_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "offline_queue_items_user_id_client_mutation_id_key" UNIQUE (user_id, client_mutation_id),
  CONSTRAINT "offline_queue_items_pkey" PRIMARY KEY (id),
  CONSTRAINT "offline_queue_items_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT "offline_queue_items_body_check" CHECK (((length(body) >= 1) AND (length(body) <= 2000))),
  CONSTRAINT "offline_queue_items_kind_check" CHECK ((kind IN ('note', 'document-draft', 'task')))
);

CREATE TABLE "onboarding_imports" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "document_id" TEXT,
  "original_filename" TEXT,
  "rows_total" INTEGER DEFAULT 0 NOT NULL,
  "rows_imported" INTEGER DEFAULT 0 NOT NULL,
  "rows_skipped_duplicate" INTEGER DEFAULT 0 NOT NULL,
  "rows_error" INTEGER DEFAULT 0 NOT NULL,
  "mapping" TEXT DEFAULT '{}' NOT NULL,
  "errors" TEXT DEFAULT '[]' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "onboarding_imports_pkey" PRIMARY KEY (id),
  CONSTRAINT "onboarding_imports_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "onboarding_imports_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "onboarding_imports_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "onboarding_imports_kind_check" CHECK ((kind IN ('sales', 'purchase'))),
  CONSTRAINT "onboarding_imports_mode_check" CHECK ((mode IN ('all-or-nothing', 'partial')))
);

CREATE TABLE "onboarding_state" (
  "organization_id" TEXT NOT NULL,
  "current_step" TEXT DEFAULT 'profile' NOT NULL,
  "skipped" TEXT DEFAULT '[]' NOT NULL,
  "checklist_hidden_at" TEXT,
  "checklist_hidden_by" TEXT,
  "welcome_email_status" TEXT,
  "welcome_email_at" TEXT,
  "opening_balance_minor" INTEGER,
  "opening_balance_date" TEXT,
  "opening_balance_account_id" TEXT,
  "activation_completed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "onboarding_state_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "onboarding_state_checklist_hidden_by_fkey" FOREIGN KEY (checklist_hidden_by) REFERENCES users(id),
  CONSTRAINT "onboarding_state_opening_balance_account_id_fkey" FOREIGN KEY (opening_balance_account_id, organization_id) REFERENCES bank_accounts(id, organization_id),
  CONSTRAINT "onboarding_state_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "onboarding_state_current_step_check" CHECK ((current_step IN ('profile', 'security', 'integrations', 'data', 'activation'))),
  CONSTRAINT "onboarding_state_welcome_email_status_check" CHECK (((welcome_email_status IS NULL) OR (welcome_email_status IN ('sent', 'captured-test', 'not_configured', 'failed'))))
);

CREATE TABLE "opening_balance_lines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "set_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "account_code" TEXT NOT NULL,
  "side" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "label" TEXT,
  CONSTRAINT "opening_balance_lines_pkey" PRIMARY KEY (id),
  CONSTRAINT "opening_balance_lines_organization_id_account_code_fkey" FOREIGN KEY (organization_id, account_code) REFERENCES accounts(organization_id, code),
  CONSTRAINT "opening_balance_lines_set_id_fkey" FOREIGN KEY (set_id) REFERENCES opening_balance_sets(id) ON DELETE CASCADE,
  CONSTRAINT "opening_balance_lines_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "opening_balance_lines_side_check" CHECK ((side IN ('debit', 'credit')))
);

CREATE TABLE "opening_balance_sets" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "as_of_date" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "evidence_document_id" TEXT,
  "journal_entry_id" TEXT,
  "total_debit_minor" INTEGER DEFAULT 0 NOT NULL,
  "total_credit_minor" INTEGER DEFAULT 0 NOT NULL,
  "created_by" TEXT,
  "posted_by" TEXT,
  "posted_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "opening_balance_sets_pkey" PRIMARY KEY (id),
  CONSTRAINT "opening_balance_sets_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "opening_balance_sets_evidence_document_id_fkey" FOREIGN KEY (evidence_document_id) REFERENCES documents(id),
  CONSTRAINT "opening_balance_sets_journal_entry_id_fkey" FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id),
  CONSTRAINT "opening_balance_sets_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "opening_balance_sets_posted_by_fkey" FOREIGN KEY (posted_by) REFERENCES users(id),
  CONSTRAINT "opening_balance_sets_status_check" CHECK ((status IN ('draft', 'posted')))
);

CREATE TABLE "operator_schedules" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "cadence" TEXT NOT NULL,
  "hour" INTEGER DEFAULT 7 NOT NULL,
  "enabled" INTEGER DEFAULT 1 NOT NULL,
  "next_run_at" TEXT NOT NULL,
  "last_run_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "operator_schedules_organization_id_kind_cadence_key" UNIQUE (organization_id, kind, cadence),
  CONSTRAINT "operator_schedules_pkey" PRIMARY KEY (id),
  CONSTRAINT "operator_schedules_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "operator_schedules_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "operator_schedules_cadence_check" CHECK ((cadence IN ('daily', 'weekly', 'monthly'))),
  CONSTRAINT "operator_schedules_hour_check" CHECK (((hour >= 0) AND (hour <= 23))),
  CONSTRAINT "operator_schedules_kind_check" CHECK ((kind IN ('refresh-findings', 'generate-posting-proposals', 'generate-briefing', 'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync', 'internal-reminders', 'learning-review', 'ceo-cycle', 'backup-database', 'verify-storage', 'export-data', 'purge-deleted', 'pcafe-execute', 'depreciation-monthly', 'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run', 'banking-sync', 'case-alerts')))
);

CREATE TABLE "operator_tasks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "payload" TEXT DEFAULT '{}' NOT NULL,
  "status" TEXT DEFAULT 'queued' NOT NULL,
  "scheduled_for" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "attempts" INTEGER DEFAULT 0 NOT NULL,
  "max_attempts" INTEGER DEFAULT 3 NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "result" TEXT,
  "error" TEXT,
  "steps" TEXT DEFAULT '[]' NOT NULL,
  "created_by_kind" TEXT DEFAULT 'human' NOT NULL,
  "created_by" TEXT,
  "claimed_at" TEXT,
  "finished_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "priority" INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT "operator_tasks_organization_id_idempotency_key_key" UNIQUE (organization_id, idempotency_key),
  CONSTRAINT "operator_tasks_pkey" PRIMARY KEY (id),
  CONSTRAINT "operator_tasks_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "operator_tasks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "operator_tasks_attempts_check" CHECK ((attempts >= 0)),
  CONSTRAINT "operator_tasks_created_by_kind_check" CHECK ((created_by_kind IN ('agent', 'human', 'schedule'))),
  CONSTRAINT "operator_tasks_kind_check" CHECK ((kind IN ('refresh-findings', 'generate-posting-proposals', 'generate-briefing', 'monthly-report', 'evaluate-forecasts', 'refresh-fx', 'ksef-sync', 'internal-reminders', 'learning-review', 'ceo-cycle', 'backup-database', 'verify-storage', 'export-data', 'purge-deleted', 'pcafe-execute', 'depreciation-monthly', 'ecommerce-sync', 'ecommerce-stock-sync', 'collections-run', 'banking-sync', 'case-alerts'))),
  CONSTRAINT "operator_tasks_max_attempts_check" CHECK (((max_attempts >= 1) AND (max_attempts <= 10))),
  CONSTRAINT "operator_tasks_priority_check" CHECK (((priority >= 0) AND (priority <= 100))),
  CONSTRAINT "operator_tasks_status_check" CHECK ((status IN ('queued', 'running', 'done', 'failed', 'blocked', 'cancelled')))
);

CREATE TABLE "organization_auth_settings" (
  "organization_id" TEXT NOT NULL,
  "require_mfa_privileged" INTEGER DEFAULT 0 NOT NULL,
  "mfa_required_since" TEXT,
  "mfa_grace_days" INTEGER DEFAULT 14 NOT NULL,
  "require_verified_email_privileged" INTEGER DEFAULT 0 NOT NULL,
  "seat_limit" INTEGER,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "organization_auth_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "organization_auth_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT "organization_auth_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "organization_auth_settings_mfa_grace_days_check" CHECK (((mfa_grace_days >= 0) AND (mfa_grace_days <= 90))),
  CONSTRAINT "organization_auth_settings_seat_limit_check" CHECK (((seat_limit IS NULL) OR (seat_limit > 0)))
);

CREATE TABLE "organization_ownership_transfers" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "from_user_id" TEXT NOT NULL,
  "to_user_id" TEXT,
  "to_email" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "expires_at" TEXT NOT NULL,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "organization_ownership_transfers_token_hash_key" UNIQUE (token_hash),
  CONSTRAINT "organization_ownership_transfers_pkey" PRIMARY KEY (id),
  CONSTRAINT "organization_ownership_transfers_from_user_id_fkey" FOREIGN KEY (from_user_id) REFERENCES users(id),
  CONSTRAINT "organization_ownership_transfers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "organization_ownership_transfers_to_user_id_fkey" FOREIGN KEY (to_user_id) REFERENCES users(id),
  CONSTRAINT "organization_ownership_transfers_status_check" CHECK ((status IN ('pending', 'accepted', 'rejected', 'cancelled', 'expired')))
);

CREATE TABLE "organizations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "kind" TEXT NOT NULL,
  "tax_regime" TEXT NOT NULL,
  "legal_name" TEXT NOT NULL,
  "nip" TEXT,
  "base_currency" TEXT DEFAULT 'PLN' NOT NULL,
  "locale" TEXT DEFAULT 'pl-PL' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "deletion_requested_at" TEXT,
  "deletion_scheduled_for" TEXT,
  "deleted_at" TEXT,
  "anonymized_at" TEXT,
  "address_line1" TEXT,
  "address_line2" TEXT,
  "language" TEXT DEFAULT 'pl' NOT NULL,
  "krs" TEXT,
  "legal_form" TEXT,
  "regon" TEXT,
  "color_variant" TEXT,
  "lifecycle_state" TEXT DEFAULT 'active' NOT NULL,
  "lifecycle_closed_at" TEXT,
  "lifecycle_retention_until" TEXT,
  CONSTRAINT "organizations_pkey" PRIMARY KEY (id),
  CONSTRAINT "organizations_base_currency_supported" CHECK ((base_currency IN ('PLN', 'EUR', 'USD'))),
  CONSTRAINT "organizations_language_check" CHECK ((language IN ('pl', 'en'))),
  CONSTRAINT "organizations_lifecycle_state_check" CHECK ((lifecycle_state IN ('active', 'suspended', 'closed'))),
  CONSTRAINT "organizations_locale_supported" CHECK ((locale IN ('pl-PL', 'en-GB')))
);

CREATE TABLE "oss_records" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "shop_order_id" TEXT,
  "invoice_id" TEXT,
  "country" TEXT NOT NULL,
  "treatment" TEXT NOT NULL,
  "sale_date" TEXT NOT NULL,
  "quarter" TEXT NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "net_minor" INTEGER NOT NULL,
  "vat_minor" INTEGER NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "net_pln_minor" INTEGER NOT NULL,
  "vat_pln_minor" INTEGER NOT NULL,
  "rate_bps" INTEGER NOT NULL,
  "threshold_before_pln_minor" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "oss_records_organization_id_shop_order_id_key" UNIQUE (organization_id, shop_order_id),
  CONSTRAINT "oss_records_pkey" PRIMARY KEY (id),
  CONSTRAINT "oss_records_invoice_id_fkey" FOREIGN KEY (invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "oss_records_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "oss_records_shop_order_id_fkey" FOREIGN KEY (shop_order_id, organization_id) REFERENCES shop_orders(id, organization_id),
  CONSTRAINT "oss_records_rate_bps_check" CHECK (((rate_bps >= 0) AND (rate_bps <= 10000))),
  CONSTRAINT "oss_records_treatment_check" CHECK ((treatment IN ('wsto_pl', 'oss')))
);

CREATE TABLE "oss_vat_rates" (
  "country" TEXT NOT NULL,
  "rate_kind" TEXT NOT NULL,
  "rate_bps" INTEGER NOT NULL,
  "valid_from" TEXT NOT NULL,
  "valid_to" TEXT,
  "source_url" TEXT NOT NULL,
  "source_checked_on" TEXT NOT NULL,
  CONSTRAINT "oss_vat_rates_pkey" PRIMARY KEY (country, rate_kind, valid_from),
  CONSTRAINT "oss_vat_rates_rate_bps_check" CHECK (((rate_bps >= 0) AND (rate_bps <= 10000))),
  CONSTRAINT "oss_vat_rates_rate_kind_check" CHECK ((rate_kind IN ('standard', 'reduced')))
);

CREATE TABLE "payment_packages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "recipient_name" TEXT NOT NULL,
  "recipient_nip" TEXT,
  "iban_encrypted" TEXT NOT NULL,
  "iban_masked" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "title" TEXT NOT NULL,
  "due_date" TEXT,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "payment_packages_operation_id_key" UNIQUE (operation_id),
  CONSTRAINT "payment_packages_pkey" PRIMARY KEY (id),
  CONSTRAINT "payment_packages_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "payment_packages_operation_id_fkey" FOREIGN KEY (operation_id, organization_id) REFERENCES pcafe_operations(id, organization_id),
  CONSTRAINT "payment_packages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "payment_packages_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "payment_packages_currency_check" CHECK ((currency = 'PLN')),
  CONSTRAINT "payment_packages_status_check" CHECK ((status IN ('prepared', 'accepted_by_human', 'rejected', 'expired')))
);

CREATE TABLE "payroll_items" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "run_id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "contract_id" TEXT NOT NULL,
  "contract_kind" TEXT NOT NULL,
  "input" TEXT DEFAULT '{}' NOT NULL,
  "result" TEXT NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "net_minor" INTEGER NOT NULL,
  "zus_minor" INTEGER NOT NULL,
  "pit_minor" INTEGER NOT NULL,
  "employer_cost_minor" INTEGER NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "payroll_items_run_id_contract_id_key" UNIQUE (run_id, contract_id),
  CONSTRAINT "payroll_items_pkey" PRIMARY KEY (id),
  CONSTRAINT "payroll_items_contract_id_fkey" FOREIGN KEY (contract_id, organization_id) REFERENCES employment_contracts(id, organization_id),
  CONSTRAINT "payroll_items_employee_id_fkey" FOREIGN KEY (employee_id, organization_id) REFERENCES employees(id, organization_id),
  CONSTRAINT "payroll_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "payroll_items_run_id_fkey" FOREIGN KEY (run_id, organization_id) REFERENCES payroll_runs(id, organization_id) ON DELETE CASCADE
);

CREATE TABLE "payroll_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "payment_date" TEXT NOT NULL,
  "gross_total_minor" INTEGER DEFAULT 0 NOT NULL,
  "net_total_minor" INTEGER DEFAULT 0 NOT NULL,
  "zus_total_minor" INTEGER DEFAULT 0 NOT NULL,
  "pit_total_minor" INTEGER DEFAULT 0 NOT NULL,
  "employer_cost_total_minor" INTEGER DEFAULT 0 NOT NULL,
  "proposal_id" TEXT,
  "created_by" TEXT,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "paid_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "payroll_runs_organization_id_period_key" UNIQUE (organization_id, period),
  CONSTRAINT "payroll_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "payroll_runs_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "payroll_runs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "payroll_runs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "payroll_runs_proposal_id_fkey" FOREIGN KEY (proposal_id, organization_id) REFERENCES posting_proposals(id, organization_id),
  CONSTRAINT "payroll_runs_period_check" CHECK (((period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'))),
  CONSTRAINT "payroll_runs_status_check" CHECK ((status IN ('draft', 'approved', 'paid')))
);

CREATE TABLE "payroll_settings" (
  "organization_id" TEXT NOT NULL,
  "accident_rate_bps" INTEGER DEFAULT 167 NOT NULL,
  "payment_day" INTEGER DEFAULT 10 NOT NULL,
  "updated_by" TEXT,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "payroll_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "payroll_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "payroll_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "payroll_settings_accident_rate_bps_check" CHECK (((accident_rate_bps >= 67) AND (accident_rate_bps <= 333))),
  CONSTRAINT "payroll_settings_payment_day_check" CHECK (((payment_day >= 1) AND (payment_day <= 28)))
);

CREATE TABLE "pcafe_operations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "mandate_id" TEXT,
  "action" TEXT NOT NULL,
  "status" TEXT DEFAULT 'planned' NOT NULL,
  "subject_type" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "counterparty_nip" TEXT,
  "counterparty_label" TEXT,
  "confidence" REAL DEFAULT 1 NOT NULL,
  "plan" TEXT NOT NULL,
  "evidence" TEXT DEFAULT '[]' NOT NULL,
  "simulation" TEXT,
  "guardian" TEXT,
  "approval" TEXT,
  "package_hash" TEXT,
  "execution_token_hash" TEXT,
  "token_expires_at" TEXT,
  "token_used_at" TEXT,
  "idempotency_key" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "result" TEXT,
  "evaluation" TEXT,
  "error" TEXT,
  "attempts" INTEGER DEFAULT 0 NOT NULL,
  "created_by_kind" TEXT DEFAULT 'human' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "pcafe_operations_organization_id_idempotency_key_key" UNIQUE (organization_id, idempotency_key),
  CONSTRAINT "pcafe_operations_pkey" PRIMARY KEY (id),
  CONSTRAINT "pcafe_operations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "pcafe_operations_mandate_id_fkey" FOREIGN KEY (mandate_id, organization_id) REFERENCES mandates(id, organization_id),
  CONSTRAINT "pcafe_operations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "pcafe_operations_action_check" CHECK ((action IN ('post-proposal', 'send-invoice-ksef', 'send-correction-ksef', 'send-receivable-reminder', 'prepare-payment-package', 'confirm-bank-match'))),
  CONSTRAINT "pcafe_operations_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "pcafe_operations_attempts_check" CHECK ((attempts >= 0)),
  CONSTRAINT "pcafe_operations_confidence_check" CHECK (((confidence >= (0)) AND (confidence <= (1)))),
  CONSTRAINT "pcafe_operations_created_by_kind_check" CHECK ((created_by_kind IN ('human', 'agent'))),
  CONSTRAINT "pcafe_operations_status_check" CHECK ((status IN ('planned', 'checked', 'awaiting_approval', 'approved', 'executing', 'evaluated', 'failed', 'blocked', 'rejected', 'needs_reconciliation', 'cancelled')))
);

CREATE TABLE "personal_income_sources" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "return_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "payer_name" TEXT,
  "revenue_minor" INTEGER DEFAULT 0 NOT NULL,
  "costs_minor" INTEGER DEFAULT 0 NOT NULL,
  "social_minor" INTEGER DEFAULT 0 NOT NULL,
  "health_minor" INTEGER DEFAULT 0 NOT NULL,
  "advances_minor" INTEGER DEFAULT 0 NOT NULL,
  "months" INTEGER,
  "commuting" INTEGER DEFAULT 0 NOT NULL,
  "ryczalt_rate_bps" INTEGER,
  "acquisition_date" TEXT,
  "sale_date" TEXT,
  "housing_spend_minor" INTEGER DEFAULT 0 NOT NULL,
  "capital_loss_carry_minor" INTEGER DEFAULT 0 NOT NULL,
  "document_id" TEXT,
  "extraction" TEXT,
  "confirmed" INTEGER DEFAULT 1 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "personal_income_sources_pkey" PRIMARY KEY (id),
  CONSTRAINT "personal_income_sources_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "personal_income_sources_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "personal_income_sources_return_id_fkey" FOREIGN KEY (return_id, organization_id) REFERENCES personal_tax_returns(id, organization_id),
  CONSTRAINT "personal_income_sources_kind_check" CHECK ((kind IN ('employment', 'mandate', 'pension', 'other_scale', 'rental_ryczalt', 'capital', 'real_estate'))),
  CONSTRAINT "personal_income_sources_months_check" CHECK (((months IS NULL) OR ((months >= 0) AND (months <= 12))))
);

CREATE TABLE "personal_reliefs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "return_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "amount_minor" INTEGER DEFAULT 0 NOT NULL,
  "children_months" TEXT,
  "internet_years_used" INTEGER DEFAULT 0 NOT NULL,
  "self_employed" INTEGER DEFAULT 0 NOT NULL,
  "note" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "only_child_disabled" INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT "personal_reliefs_pkey" PRIMARY KEY (id),
  CONSTRAINT "personal_reliefs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "personal_reliefs_return_id_fkey" FOREIGN KEY (return_id, organization_id) REFERENCES personal_tax_returns(id, organization_id),
  CONSTRAINT "personal_reliefs_kind_check" CHECK ((kind IN ('children', 'rehabilitation', 'donations', 'internet', 'thermomodernization', 'ikze')))
);

CREATE TABLE "personal_tax_returns" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "tax_year" INTEGER NOT NULL,
  "form" TEXT NOT NULL,
  "filing_mode" TEXT DEFAULT 'single' NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "correction_of" TEXT,
  "correction_justification" TEXT,
  "spouse" TEXT,
  "calculation" TEXT,
  "case_id" TEXT,
  "upo_document_id" TEXT,
  "filed_at" TEXT,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "personal_tax_returns_organization_id_tax_year_form_version_key" UNIQUE (organization_id, tax_year, form, version),
  CONSTRAINT "personal_tax_returns_pkey" PRIMARY KEY (id),
  CONSTRAINT "personal_tax_returns_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "personal_tax_returns_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "personal_tax_returns_correction_of_fkey" FOREIGN KEY (correction_of, organization_id) REFERENCES personal_tax_returns(id, organization_id),
  CONSTRAINT "personal_tax_returns_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "personal_tax_returns_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "personal_tax_returns_upo_document_id_fkey" FOREIGN KEY (upo_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "personal_tax_returns_filing_mode_check" CHECK ((filing_mode IN ('single', 'joint', 'single_parent'))),
  CONSTRAINT "personal_tax_returns_form_check" CHECK ((form IN ('PIT-37', 'PIT-36', 'PIT-38', 'PIT-39'))),
  CONSTRAINT "personal_tax_returns_status_check" CHECK ((status IN ('draft', 'approved', 'filed'))),
  CONSTRAINT "personal_tax_returns_tax_year_check" CHECK (((tax_year >= 2020) AND (tax_year <= 2100)))
);

CREATE TABLE "pfron_packages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "total_subsidy_minor" INTEGER DEFAULT 0 NOT NULL,
  "wn_d" TEXT DEFAULT '{}' NOT NULL,
  "inf_d_p" TEXT DEFAULT '{}' NOT NULL,
  "case_id" TEXT,
  "submitted_at" TEXT,
  "submission_evidence" TEXT,
  "confirmed_paid_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "pfron_packages_organization_id_period_version_key" UNIQUE (organization_id, period, version),
  CONSTRAINT "pfron_packages_pkey" PRIMARY KEY (id),
  CONSTRAINT "pfron_packages_case_id_fkey" FOREIGN KEY (case_id) REFERENCES cases(id),
  CONSTRAINT "pfron_packages_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "pfron_packages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "pfron_packages_period_check" CHECK (((period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'))),
  CONSTRAINT "pfron_packages_status_check" CHECK ((status IN ('prepared', 'submitted_manually', 'paid_confirmed'))),
  CONSTRAINT "pfron_packages_total_subsidy_minor_check" CHECK ((total_subsidy_minor >= 0)),
  CONSTRAINT "pfron_packages_version_check" CHECK ((version >= 1))
);

CREATE TABLE "pfron_subsidy_calculations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "certificate_id" TEXT,
  "period" TEXT NOT NULL,
  "payroll_item_id" TEXT,
  "inputs" TEXT DEFAULT '{}' NOT NULL,
  "result" TEXT DEFAULT '{}' NOT NULL,
  "subsidy_minor" INTEGER DEFAULT 0 NOT NULL,
  "rule_version" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "pfron_subsidy_calculations_organization_id_employee_id_peri_key" UNIQUE (organization_id, employee_id, period),
  CONSTRAINT "pfron_subsidy_calculations_pkey" PRIMARY KEY (id),
  CONSTRAINT "pfron_subsidy_calculations_certificate_id_fkey" FOREIGN KEY (certificate_id) REFERENCES employee_disability_certificates(id),
  CONSTRAINT "pfron_subsidy_calculations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "pfron_subsidy_calculations_employee_id_fkey" FOREIGN KEY (employee_id) REFERENCES employees(id),
  CONSTRAINT "pfron_subsidy_calculations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "pfron_subsidy_calculations_payroll_item_id_fkey" FOREIGN KEY (payroll_item_id) REFERENCES payroll_items(id),
  CONSTRAINT "pfron_subsidy_calculations_period_check" CHECK (((period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'))),
  CONSTRAINT "pfron_subsidy_calculations_subsidy_minor_check" CHECK ((subsidy_minor >= 0))
);

CREATE TABLE "pfron_wnug_calculations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "degree" TEXT NOT NULL,
  "pension_contributions_minor" INTEGER DEFAULT 0 NOT NULL,
  "refund_minor" INTEGER DEFAULT 0 NOT NULL,
  "result" TEXT DEFAULT '{}' NOT NULL,
  "rule_version" TEXT NOT NULL,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "pfron_wnug_calculations_organization_id_period_key" UNIQUE (organization_id, period),
  CONSTRAINT "pfron_wnug_calculations_pkey" PRIMARY KEY (id),
  CONSTRAINT "pfron_wnug_calculations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "pfron_wnug_calculations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "pfron_wnug_calculations_degree_check" CHECK ((degree IN ('significant', 'moderate', 'mild'))),
  CONSTRAINT "pfron_wnug_calculations_pension_contributions_minor_check" CHECK ((pension_contributions_minor >= 0)),
  CONSTRAINT "pfron_wnug_calculations_period_check" CHECK (((period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'))),
  CONSTRAINT "pfron_wnug_calculations_refund_minor_check" CHECK ((refund_minor >= 0)),
  CONSTRAINT "pfron_wnug_calculations_status_check" CHECK ((status IN ('prepared', 'submitted_manually', 'paid_confirmed')))
);

CREATE TABLE "platform_announcements" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "level" TEXT DEFAULT 'info' NOT NULL,
  "active" INTEGER DEFAULT 1 NOT NULL,
  "starts_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "ends_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "platform_announcements_pkey" PRIMARY KEY (id),
  CONSTRAINT "platform_announcements_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "platform_announcements_level_check" CHECK ((level IN ('info', 'warning', 'critical')))
);

CREATE TABLE "platform_audit_log" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "admin_user_id" TEXT NOT NULL,
  "admin_email" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "target_type" TEXT,
  "target_id" TEXT,
  "reason" TEXT,
  "metadata" TEXT DEFAULT '{}' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "platform_audit_log_pkey" PRIMARY KEY (id),
  CONSTRAINT "platform_audit_log_admin_user_id_fkey" FOREIGN KEY (admin_user_id) REFERENCES users(id)
);

CREATE TABLE "platform_settings" (
  "key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "updated_by" TEXT,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "platform_settings_pkey" PRIMARY KEY (key),
  CONSTRAINT "platform_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id)
);

CREATE TABLE "posting_proposals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "source_type" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "source_key" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "entry_date" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "lines" TEXT NOT NULL,
  "justification" TEXT NOT NULL,
  "evidence" TEXT DEFAULT '[]' NOT NULL,
  "confidence" REAL NOT NULL,
  "counterparty_key" TEXT,
  "counterparty_label" TEXT,
  "cost_account_code" TEXT,
  "status" TEXT DEFAULT 'proposed' NOT NULL,
  "journal_entry_id" TEXT,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "rejection_reason" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "posting_proposals_pkey" PRIMARY KEY (id),
  CONSTRAINT "posting_proposals_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "posting_proposals_journal_entry_id_fkey" FOREIGN KEY (journal_entry_id, organization_id) REFERENCES journal_entries(id, organization_id),
  CONSTRAINT "posting_proposals_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "posting_proposals_confidence_check" CHECK (((confidence >= (0)) AND (confidence <= (1)))),
  CONSTRAINT "posting_proposals_source_type_check" CHECK ((source_type IN ('sales-invoice', 'purchase-invoice', 'bank-match', 'public-law', 'bank-fee', 'fx-difference', 'sales-correction', 'purchase-correction', 'fixed-asset-acquisition', 'fixed-asset-depreciation', 'fixed-asset-disposal', 'payroll-run', 'sales-advance', 'sales-settlement', 'purchase-advance', 'purchase-settlement', 'stock-receipt', 'stock-issue', 'stock-adjustment', 'shop-commission', 'shop-payout', 'collection-charge', 'financing-cost', 'vehicle-cost'))),
  CONSTRAINT "posting_proposals_status_check" CHECK ((status IN ('proposed', 'approved', 'posted', 'rejected')))
);

CREATE TABLE "posting_rules" (
  "organization_id" TEXT NOT NULL,
  "counterparty_key" TEXT NOT NULL,
  "counterparty_label" TEXT,
  "cost_account_code" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "posting_rules_pkey" PRIMARY KEY (organization_id, counterparty_key),
  CONSTRAINT "posting_rules_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "posting_rules_organization_id_cost_account_code_fkey" FOREIGN KEY (organization_id, cost_account_code) REFERENCES accounts(organization_id, code),
  CONSTRAINT "posting_rules_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "powers_of_attorney" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "grantor" TEXT NOT NULL,
  "attorney_name" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "scope_codes" TEXT DEFAULT '[]' NOT NULL,
  "valid_from" TEXT NOT NULL,
  "valid_to" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "revoked_at" TEXT,
  "revoked_by" TEXT,
  "document_id" TEXT,
  "evidence_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "powers_of_attorney_pkey" PRIMARY KEY (id),
  CONSTRAINT "powers_of_attorney_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "powers_of_attorney_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "powers_of_attorney_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "powers_of_attorney_revoked_by_fkey" FOREIGN KEY (revoked_by) REFERENCES users(id),
  CONSTRAINT "powers_of_attorney_check" CHECK (((valid_to IS NULL) OR (valid_to >= valid_from))),
  CONSTRAINT "powers_of_attorney_status_check" CHECK ((status IN ('active', 'revoked')))
);

CREATE TABLE "price_list_items" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "price_list_id" TEXT NOT NULL,
  "product_id" TEXT NOT NULL,
  "unit_net_minor" INTEGER NOT NULL,
  "min_quantity_milli" INTEGER DEFAULT 0 NOT NULL,
  "valid_from" TEXT,
  "valid_to" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "price_list_items_pkey" PRIMARY KEY (id),
  CONSTRAINT "price_list_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "price_list_items_price_list_id_fkey" FOREIGN KEY (price_list_id, organization_id) REFERENCES price_lists(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "price_list_items_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "price_list_items_check" CHECK (((valid_from IS NULL) OR (valid_to IS NULL) OR (valid_to >= valid_from))),
  CONSTRAINT "price_list_items_min_quantity_milli_check" CHECK ((min_quantity_milli >= 0)),
  CONSTRAINT "price_list_items_unit_net_minor_check" CHECK ((unit_net_minor >= 0))
);

CREATE TABLE "price_lists" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "segment" TEXT,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "active" INTEGER DEFAULT 1 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "price_lists_pkey" PRIMARY KEY (id),
  CONSTRAINT "price_lists_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "price_lists_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "price_lists_currency_check" CHECK ((currency IN ('PLN', 'EUR', 'USD')))
);

CREATE TABLE "privacy_requests" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "organization_id" TEXT,
  "type" TEXT NOT NULL,
  "status" TEXT DEFAULT 'submitted' NOT NULL,
  "note" TEXT,
  "resolution_note" TEXT,
  "due_at" TEXT NOT NULL,
  "resolved_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "privacy_requests_pkey" PRIMARY KEY (id),
  CONSTRAINT "privacy_requests_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT "privacy_requests_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT "privacy_requests_status_check" CHECK ((status IN ('submitted', 'in_progress', 'completed', 'rejected'))),
  CONSTRAINT "privacy_requests_type_check" CHECK ((type IN ('access', 'rectification', 'erasure', 'restriction', 'portability', 'objection', 'consent_withdrawal')))
);

CREATE TABLE "products" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "unit" TEXT DEFAULT 'szt.' NOT NULL,
  "vat_rate" TEXT DEFAULT '23' NOT NULL,
  "sale_price_net_minor" INTEGER DEFAULT 0 NOT NULL,
  "gtu_code" TEXT,
  "reorder_level_milli" INTEGER DEFAULT 0 NOT NULL,
  "active" INTEGER DEFAULT 1 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "products_organization_id_sku_key" UNIQUE (organization_id, sku),
  CONSTRAINT "products_pkey" PRIMARY KEY (id),
  CONSTRAINT "products_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "products_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "products_gtu_code_check" CHECK (((gtu_code IS NULL) OR ((gtu_code GLOB 'GTU_0[1-9]' OR gtu_code GLOB 'GTU_1[0-3]')))),
  CONSTRAINT "products_reorder_level_milli_check" CHECK ((reorder_level_milli >= 0)),
  CONSTRAINT "products_sale_price_net_minor_check" CHECK ((sale_price_net_minor >= 0)),
  CONSTRAINT "products_vat_rate_check" CHECK ((vat_rate IN ('23', '8', '5', '0', 'zw')))
);

CREATE TABLE "project_cost_allocations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "budget_line_id" TEXT NOT NULL,
  "source_type" TEXT NOT NULL,
  "document_id" TEXT,
  "journal_entry_id" TEXT,
  "transaction_id" TEXT,
  "allocated_minor" INTEGER NOT NULL,
  "funding_source" TEXT NOT NULL,
  "cost_date" TEXT NOT NULL,
  "description" TEXT DEFAULT '' NOT NULL,
  "declared_category" TEXT,
  "eligibility_status" TEXT NOT NULL,
  "eligibility_reasons" TEXT DEFAULT '[]' NOT NULL,
  "eligibility_warnings" TEXT DEFAULT '[]' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "project_cost_allocations_pkey" PRIMARY KEY (id),
  CONSTRAINT "project_cost_allocations_budget_line_id_fkey" FOREIGN KEY (budget_line_id, organization_id) REFERENCES grant_budget_lines(id, organization_id),
  CONSTRAINT "project_cost_allocations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "project_cost_allocations_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "project_cost_allocations_journal_entry_id_fkey" FOREIGN KEY (journal_entry_id, organization_id) REFERENCES journal_entries(id, organization_id),
  CONSTRAINT "project_cost_allocations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "project_cost_allocations_project_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES grant_projects(id, organization_id),
  CONSTRAINT "project_cost_allocations_transaction_id_fkey" FOREIGN KEY (transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id),
  CONSTRAINT "project_cost_allocations_allocated_minor_check" CHECK ((allocated_minor > 0)),
  CONSTRAINT "project_cost_allocations_check" CHECK ((((source_type = 'document') AND (document_id IS NOT NULL) AND (journal_entry_id IS NULL) AND (transaction_id IS NULL)) OR ((source_type = 'journal-entry') AND (journal_entry_id IS NOT NULL) AND (document_id IS NULL) AND (transaction_id IS NULL)) OR ((source_type = 'bank-transaction') AND (transaction_id IS NOT NULL) AND (document_id IS NULL) AND (journal_entry_id IS NULL)) OR ((source_type = 'manual') AND (document_id IS NULL) AND (journal_entry_id IS NULL) AND (transaction_id IS NULL)))),
  CONSTRAINT "project_cost_allocations_eligibility_status_check" CHECK ((eligibility_status IN ('eligible', 'rejected'))),
  CONSTRAINT "project_cost_allocations_funding_source_check" CHECK ((funding_source IN ('grant', 'own', 'donation', 'volunteer'))),
  CONSTRAINT "project_cost_allocations_source_type_check" CHECK ((source_type IN ('document', 'journal-entry', 'bank-transaction', 'manual')))
);

CREATE TABLE "project_costs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "entry_date" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "document_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "project_costs_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "project_costs_pkey" PRIMARY KEY (id),
  CONSTRAINT "project_costs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "project_costs_document_id_organization_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "project_costs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "project_costs_project_id_organization_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "project_costs_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "project_costs_kind_check" CHECK ((kind IN ('cost', 'revenue')))
);

CREATE TABLE "project_milestones" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "due_date" TEXT,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "completed_at" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "project_milestones_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "project_milestones_pkey" PRIMARY KEY (id),
  CONSTRAINT "project_milestones_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "project_milestones_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "project_milestones_project_id_organization_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "project_milestones_check" CHECK (((status = 'done') = (completed_at IS NOT NULL))),
  CONSTRAINT "project_milestones_status_check" CHECK ((status IN ('pending', 'done', 'cancelled')))
);

CREATE TABLE "project_rates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "employee_id" TEXT,
  "billable_rate_minor" INTEGER NOT NULL,
  "cost_rate_minor" INTEGER DEFAULT 0 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "project_rates_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "project_rates_project_id_employee_id_key" UNIQUE (project_id, employee_id),
  CONSTRAINT "project_rates_pkey" PRIMARY KEY (id),
  CONSTRAINT "project_rates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "project_rates_employee_id_organization_id_fkey" FOREIGN KEY (employee_id, organization_id) REFERENCES employees(id, organization_id),
  CONSTRAINT "project_rates_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "project_rates_project_id_organization_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "project_rates_billable_rate_minor_check" CHECK ((billable_rate_minor >= 0)),
  CONSTRAINT "project_rates_cost_rate_minor_check" CHECK ((cost_rate_minor >= 0))
);

CREATE TABLE "project_tasks" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "milestone_id" TEXT,
  "title" TEXT NOT NULL,
  "status" TEXT DEFAULT 'todo' NOT NULL,
  "assignee_employee_id" TEXT,
  "assignee_user_id" TEXT,
  "due_date" TEXT,
  "estimate_minutes" INTEGER,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "project_tasks_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "project_tasks_pkey" PRIMARY KEY (id),
  CONSTRAINT "project_tasks_assignee_employee_id_organization_id_fkey" FOREIGN KEY (assignee_employee_id, organization_id) REFERENCES employees(id, organization_id),
  CONSTRAINT "project_tasks_assignee_user_id_fkey" FOREIGN KEY (assignee_user_id) REFERENCES users(id),
  CONSTRAINT "project_tasks_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "project_tasks_milestone_id_organization_id_fkey" FOREIGN KEY (milestone_id, organization_id) REFERENCES project_milestones(id, organization_id),
  CONSTRAINT "project_tasks_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "project_tasks_project_id_organization_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "project_tasks_estimate_minutes_check" CHECK (((estimate_minutes IS NULL) OR (estimate_minutes >= 0))),
  CONSTRAINT "project_tasks_status_check" CHECK ((status IN ('todo', 'in_progress', 'done', 'cancelled')))
);

CREATE TABLE "projects" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "code" TEXT,
  "counterparty_id" TEXT,
  "cost_center_id" TEXT,
  "grant_project_id" TEXT,
  "status" TEXT DEFAULT 'planned' NOT NULL,
  "start_date" TEXT,
  "end_date" TEXT,
  "budget_minutes" INTEGER,
  "budget_cost_minor" INTEGER,
  "default_billable_rate_minor" INTEGER,
  "default_cost_rate_minor" INTEGER,
  "alert_threshold_bps" INTEGER DEFAULT 9000 NOT NULL,
  "description" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "projects_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "projects_organization_id_code_key" UNIQUE (organization_id, code),
  CONSTRAINT "projects_pkey" PRIMARY KEY (id),
  CONSTRAINT "projects_cost_center_id_organization_id_fkey" FOREIGN KEY (cost_center_id, organization_id) REFERENCES cost_centers(id, organization_id),
  CONSTRAINT "projects_counterparty_id_organization_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "projects_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "projects_grant_project_id_organization_id_fkey" FOREIGN KEY (grant_project_id, organization_id) REFERENCES grant_projects(id, organization_id),
  CONSTRAINT "projects_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "projects_alert_threshold_bps_check" CHECK (((alert_threshold_bps >= 1) AND (alert_threshold_bps <= 20000))),
  CONSTRAINT "projects_budget_cost_minor_check" CHECK (((budget_cost_minor IS NULL) OR (budget_cost_minor >= 0))),
  CONSTRAINT "projects_budget_minutes_check" CHECK (((budget_minutes IS NULL) OR (budget_minutes >= 0))),
  CONSTRAINT "projects_check" CHECK (((end_date IS NULL) OR (start_date IS NULL) OR (end_date >= start_date))),
  CONSTRAINT "projects_default_billable_rate_minor_check" CHECK (((default_billable_rate_minor IS NULL) OR (default_billable_rate_minor >= 0))),
  CONSTRAINT "projects_default_cost_rate_minor_check" CHECK (((default_cost_rate_minor IS NULL) OR (default_cost_rate_minor >= 0))),
  CONSTRAINT "projects_status_check" CHECK ((status IN ('planned', 'active', 'on_hold', 'completed', 'cancelled')))
);

CREATE TABLE "purchase_invoice_data" (
  "document_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "seller_name" TEXT,
  "seller_nip" TEXT,
  "buyer_name" TEXT,
  "buyer_nip" TEXT,
  "invoice_number" TEXT,
  "issue_date" TEXT,
  "sale_date" TEXT,
  "currency" TEXT,
  "net_minor" INTEGER,
  "vat_minor" INTEGER,
  "gross_minor" INTEGER,
  "vat_breakdown" TEXT DEFAULT '{}' NOT NULL,
  "extraction_status" TEXT NOT NULL,
  "extraction_error" TEXT,
  "parser_version" TEXT NOT NULL,
  "extracted_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "fx_rate_micro" INTEGER,
  "fx_rate_date" TEXT,
  "fx_table_no" TEXT,
  "base_net_minor" INTEGER,
  "base_vat_minor" INTEGER,
  "base_gross_minor" INTEGER,
  "jpk_document_code" TEXT,
  "jpk_ksef_marker" TEXT,
  "jpk_receipt_date" TEXT,
  "jpk_fixed_asset" INTEGER DEFAULT 0 NOT NULL,
  "jpk_imp" INTEGER DEFAULT 0 NOT NULL,
  "jpk_counterparty_country" TEXT,
  "document_type" TEXT DEFAULT 'invoice' NOT NULL,
  "correction_reason" TEXT,
  "correction_type" INTEGER,
  "corrected_invoice_number" TEXT,
  "corrected_issue_date" TEXT,
  "corrected_ksef_number" TEXT,
  "original_document_id" TEXT,
  "review_status" TEXT DEFAULT 'confirmed' NOT NULL,
  "received_date" TEXT,
  "vat_settlement_date" TEXT,
  "reviewed_by" TEXT,
  "reviewed_at" TEXT,
  "full_net_minor" INTEGER,
  "full_vat_minor" INTEGER,
  "full_gross_minor" INTEGER,
  "counterparty_id" TEXT,
  "payment_due_date" TEXT,
  CONSTRAINT "purchase_invoice_data_pkey" PRIMARY KEY (document_id),
  CONSTRAINT "purchase_invoice_data_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "purchase_invoice_data_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "purchase_invoice_data_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "purchase_invoice_data_original_document_id_fkey" FOREIGN KEY (original_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "purchase_invoice_data_reviewed_by_fkey" FOREIGN KEY (reviewed_by) REFERENCES users(id),
  CONSTRAINT "purchase_invoice_data_correction_type_check" CHECK (((correction_type IS NULL) OR (correction_type IN (1, 2, 3)))),
  CONSTRAINT "purchase_invoice_data_document_type_check" CHECK ((document_type IN ('invoice', 'correction', 'advance', 'settlement'))),
  CONSTRAINT "purchase_invoice_data_extraction_status_check" CHECK ((extraction_status IN ('extracted', 'failed'))),
  CONSTRAINT "purchase_invoice_data_fx_rate_micro_check" CHECK (((fx_rate_micro IS NULL) OR (fx_rate_micro > 0))),
  CONSTRAINT "purchase_invoice_data_jpk_counterparty_country_check" CHECK (((jpk_counterparty_country IS NULL) OR ((jpk_counterparty_country GLOB '[A-Z][A-Z]')))),
  CONSTRAINT "purchase_invoice_data_jpk_document_code_check" CHECK (((jpk_document_code IS NULL) OR (jpk_document_code IN ('MK', 'VAT_RR', 'WEW')))),
  CONSTRAINT "purchase_invoice_data_jpk_ksef_marker_check" CHECK (((jpk_ksef_marker IS NULL) OR (jpk_ksef_marker IN ('OFF', 'BFK', 'DI')))),
  CONSTRAINT "purchase_invoice_data_review_status_check" CHECK ((review_status IN ('pending', 'confirmed', 'rejected')))
);

CREATE TABLE "push_subscriptions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "user_agent" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "last_seen_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "push_subscriptions_endpoint_key" UNIQUE (endpoint),
  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY (id),
  CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE "rate_limit_windows" (
  "key_hash" TEXT NOT NULL,
  "window_start" TEXT NOT NULL,
  "hit_count" INTEGER DEFAULT 0 NOT NULL,
  "expires_at" TEXT NOT NULL,
  CONSTRAINT "rate_limit_windows_pkey" PRIMARY KEY (key_hash),
  CONSTRAINT "rate_limit_windows_hit_count_check" CHECK ((hit_count >= 0))
);

CREATE TABLE "red_team_verifications" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "subject_kind" TEXT NOT NULL,
  "subject_id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "claimed_minor" INTEGER,
  "recalculated_minor" INTEGER,
  "difference_minor" INTEGER,
  "issues" TEXT DEFAULT '[]' NOT NULL,
  "evidence" TEXT DEFAULT '[]' NOT NULL,
  "checked_by" TEXT,
  "checked_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "red_team_verifications_pkey" PRIMARY KEY (id),
  CONSTRAINT "red_team_verifications_checked_by_fkey" FOREIGN KEY (checked_by) REFERENCES users(id),
  CONSTRAINT "red_team_verifications_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "red_team_verifications_status_check" CHECK ((status IN ('verified', 'discrepancy'))),
  CONSTRAINT "red_team_verifications_subject_id_check" CHECK ((length(trim(subject_id)) > 0)),
  CONSTRAINT "red_team_verifications_subject_kind_check" CHECK ((subject_kind IN ('forecast', 'tax', 'payroll', 'payment-package', 'statement', 'annual-return')))
);

CREATE TABLE "reports" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "period_start" TEXT NOT NULL,
  "period_end" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "generated_by" TEXT,
  "generation_source" TEXT DEFAULT 'manual' NOT NULL,
  "generated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "reports_organization_id_kind_period_start_period_end_key" UNIQUE (organization_id, kind, period_start, period_end),
  CONSTRAINT "reports_pkey" PRIMARY KEY (id),
  CONSTRAINT "reports_generated_by_fkey" FOREIGN KEY (generated_by) REFERENCES users(id),
  CONSTRAINT "reports_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "reports_check" CHECK ((period_end >= period_start)),
  CONSTRAINT "reports_generation_source_check" CHECK ((generation_source IN ('manual', 'cron'))),
  CONSTRAINT "reports_kind_check" CHECK ((kind IN ('summary', 'monthly')))
);

CREATE TABLE "representation_snapshots" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "krs_number" TEXT,
  "register" TEXT,
  "entity_name" TEXT,
  "legal_form" TEXT,
  "body_name" TEXT,
  "representation_method" TEXT,
  "members" TEXT DEFAULT '[]' NOT NULL,
  "prokurenci" TEXT DEFAULT '[]' NOT NULL,
  "extract_date" TEXT,
  "fetched_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "evidence" TEXT DEFAULT '{}' NOT NULL,
  "created_by" TEXT,
  CONSTRAINT "representation_snapshots_pkey" PRIMARY KEY (id),
  CONSTRAINT "representation_snapshots_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "representation_snapshots_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "representation_snapshots_register_check" CHECK (((register IS NULL) OR (register IN ('P', 'S')))),
  CONSTRAINT "representation_snapshots_source_check" CHECK ((source IN ('krs', 'manual')))
);

CREATE TABLE "retention_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "mode" TEXT NOT NULL,
  "initiated_by" TEXT,
  "trigger" TEXT DEFAULT 'manual' NOT NULL,
  "summary" TEXT DEFAULT '{}' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "retention_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "retention_runs_initiated_by_fkey" FOREIGN KEY (initiated_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT "retention_runs_mode_check" CHECK ((mode IN ('dry_run', 'execute'))),
  CONSTRAINT "retention_runs_trigger_check" CHECK ((trigger IN ('manual', 'scheduler')))
);

CREATE TABLE "reverification_runs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "trigger" TEXT DEFAULT 'manual' NOT NULL,
  "results" TEXT DEFAULT '[]' NOT NULL,
  "alerts_count" INTEGER DEFAULT 0 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "reverification_runs_pkey" PRIMARY KEY (id),
  CONSTRAINT "reverification_runs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "reverification_runs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "reverification_runs_trigger_check" CHECK ((trigger IN ('manual', 'scheduler')))
);

CREATE TABLE "sales_invoice_advances" (
  "organization_id" TEXT NOT NULL,
  "settlement_invoice_id" TEXT NOT NULL,
  "advance_invoice_id" TEXT NOT NULL,
  "allocated_net_minor" INTEGER NOT NULL,
  "allocated_vat_minor" INTEGER NOT NULL,
  "allocated_gross_minor" INTEGER NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sales_invoice_advances_pkey" PRIMARY KEY (settlement_invoice_id, advance_invoice_id),
  CONSTRAINT "sales_invoice_advances_advance_invoice_id_fkey" FOREIGN KEY (advance_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "sales_invoice_advances_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_invoice_advances_settlement_invoice_id_fkey" FOREIGN KEY (settlement_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id)
);

CREATE TABLE "sales_invoice_lines" (
  "invoice_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "unit" TEXT,
  "quantity_milli" INTEGER NOT NULL,
  "unit_net_minor" INTEGER NOT NULL,
  "vat_rate" TEXT NOT NULL,
  "net_minor" INTEGER NOT NULL,
  "vat_minor" INTEGER NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "product_id" TEXT,
  "order_line_id" TEXT,
  CONSTRAINT "sales_invoice_lines_pkey" PRIMARY KEY (invoice_id, ordinal),
  CONSTRAINT "sales_invoice_lines_invoice_id_fkey" FOREIGN KEY (invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "sales_invoice_lines_order_line_id_fkey" FOREIGN KEY (order_line_id, organization_id) REFERENCES sales_order_lines(id, organization_id),
  CONSTRAINT "sales_invoice_lines_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "sales_invoice_lines_quantity_milli_check" CHECK ((quantity_milli >= 0)),
  CONSTRAINT "sales_invoice_lines_unit_net_minor_check" CHECK ((unit_net_minor >= 0)),
  CONSTRAINT "sales_invoice_lines_vat_rate_check" CHECK (((vat_rate = 'zw') OR ((vat_rate GLOB '[0-9]' OR vat_rate GLOB '[0-9][.][0-9]' OR vat_rate GLOB '[0-9][0-9]' OR vat_rate GLOB '[0-9][0-9][.][0-9]'))))
);

CREATE TABLE "sales_invoices" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "issue_year" INTEGER NOT NULL,
  "sequence" INTEGER,
  "seller_name" TEXT NOT NULL,
  "seller_nip" TEXT,
  "seller_address_line1" TEXT,
  "seller_address_line2" TEXT,
  "buyer_name" TEXT NOT NULL,
  "buyer_nip" TEXT,
  "buyer_address_line1" TEXT,
  "buyer_address_line2" TEXT,
  "issue_date" TEXT NOT NULL,
  "sale_date" TEXT,
  "payment_due_date" TEXT,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "exemption_basis" TEXT,
  "net_minor" INTEGER NOT NULL,
  "vat_minor" INTEGER NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "ksef_number" TEXT,
  "ksef_session_reference" TEXT,
  "ksef_invoice_reference" TEXT,
  "ksef_status_code" INTEGER,
  "ksef_status_description" TEXT,
  "xml_document_id" TEXT,
  "upo_document_id" TEXT,
  "last_error" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "source" TEXT DEFAULT 'saldo' NOT NULL,
  "import_document_id" TEXT,
  "fx_rate_micro" INTEGER,
  "fx_rate_date" TEXT,
  "fx_table_no" TEXT,
  "base_net_minor" INTEGER,
  "base_vat_minor" INTEGER,
  "base_gross_minor" INTEGER,
  "jpk_gtu_codes" TEXT DEFAULT '{}' NOT NULL,
  "jpk_procedure_codes" TEXT DEFAULT '{}' NOT NULL,
  "jpk_document_code" TEXT,
  "jpk_ksef_marker" TEXT,
  "jpk_counterparty_country" TEXT,
  "document_type" TEXT DEFAULT 'invoice' NOT NULL,
  "correction_of_invoice_id" TEXT,
  "correction_root_invoice_id" TEXT,
  "correction_reason" TEXT,
  "correction_type" INTEGER,
  "correction_direction" TEXT,
  "correction_path" TEXT,
  "correction_before" TEXT,
  "corrected_number" TEXT,
  "corrected_issue_date" TEXT,
  "corrected_ksef_number" TEXT,
  "vat_settlement_date" TEXT,
  "buyer_confirmation_date" TEXT,
  "order_id" TEXT,
  "advance_received_date" TEXT,
  "order_total_net_minor" INTEGER,
  "order_total_vat_minor" INTEGER,
  "order_total_gross_minor" INTEGER,
  "prior_advance_net_minor" INTEGER DEFAULT 0 NOT NULL,
  "prior_advance_vat_minor" INTEGER DEFAULT 0 NOT NULL,
  "prior_advance_gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "amount_due_minor" INTEGER,
  "advance_snapshot" TEXT,
  "correction_target_kind" TEXT,
  "buyer_country" TEXT,
  "vat_treatment" TEXT DEFAULT 'domestic' NOT NULL,
  "oss_country" TEXT,
  "oss_rate_bps" INTEGER,
  "counterparty_id" TEXT,
  CONSTRAINT "sales_invoices_organization_id_number_key" UNIQUE (organization_id, number),
  CONSTRAINT "sales_invoices_pkey" PRIMARY KEY (id),
  CONSTRAINT "sales_invoices_correction_of_invoice_id_fkey" FOREIGN KEY (correction_of_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "sales_invoices_correction_root_invoice_id_fkey" FOREIGN KEY (correction_root_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "sales_invoices_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "sales_invoices_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "sales_invoices_import_document_id_fkey" FOREIGN KEY (import_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "sales_invoices_order_id_fkey" FOREIGN KEY (order_id, organization_id) REFERENCES sales_orders(id, organization_id),
  CONSTRAINT "sales_invoices_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_invoices_upo_document_id_fkey" FOREIGN KEY (upo_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "sales_invoices_xml_document_id_fkey" FOREIGN KEY (xml_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "sales_invoices_amounts_check" CHECK ((((document_type = 'invoice') AND (net_minor > 0) AND (vat_minor >= 0) AND (gross_minor > 0)) OR ((document_type = 'advance') AND (net_minor >= 0) AND (vat_minor >= 0) AND (gross_minor > 0)) OR (document_type IN ('correction', 'settlement')))),
  CONSTRAINT "sales_invoices_correction_direction_check" CHECK (((correction_direction IS NULL) OR (correction_direction IN ('in_minus', 'in_plus', 'mixed', 'formal')))),
  CONSTRAINT "sales_invoices_correction_link_check" CHECK ((((document_type IN ('invoice', 'advance', 'settlement')) AND (correction_of_invoice_id IS NULL)) OR ((document_type = 'correction') AND (correction_of_invoice_id IS NOT NULL) AND (correction_root_invoice_id IS NOT NULL) AND (correction_path IS NOT NULL)))),
  CONSTRAINT "sales_invoices_correction_path_check" CHECK (((correction_path IS NULL) OR (correction_path IN ('ksef', 'offline')))),
  CONSTRAINT "sales_invoices_correction_target_kind_check" CHECK (((correction_target_kind IS NULL) OR (correction_target_kind IN ('invoice', 'advance', 'settlement')))),
  CONSTRAINT "sales_invoices_correction_type_check" CHECK (((correction_type IS NULL) OR (correction_type IN (1, 2, 3)))),
  CONSTRAINT "sales_invoices_currency_supported" CHECK ((currency IN ('PLN', 'EUR', 'USD'))),
  CONSTRAINT "sales_invoices_document_type_check" CHECK ((document_type IN ('invoice', 'correction', 'advance', 'settlement'))),
  CONSTRAINT "sales_invoices_fx_rate_micro_check" CHECK (((fx_rate_micro IS NULL) OR (fx_rate_micro > 0))),
  CONSTRAINT "sales_invoices_jpk_counterparty_country_check" CHECK (((jpk_counterparty_country IS NULL) OR ((jpk_counterparty_country GLOB '[A-Z][A-Z]')))),
  CONSTRAINT "sales_invoices_jpk_document_code_check" CHECK (((jpk_document_code IS NULL) OR (jpk_document_code IN ('RO', 'WEW', 'FP')))),
  CONSTRAINT "sales_invoices_jpk_ksef_marker_check" CHECK (((jpk_ksef_marker IS NULL) OR (jpk_ksef_marker IN ('OFF', 'BFK', 'DI')))),
  CONSTRAINT "sales_invoices_oss_rate_bps_check" CHECK (((oss_rate_bps IS NULL) OR ((oss_rate_bps >= 0) AND (oss_rate_bps <= 10000)))),
  CONSTRAINT "sales_invoices_source_check" CHECK ((source IN ('saldo', 'csv-import'))),
  CONSTRAINT "sales_invoices_status_check" CHECK ((status IN ('draft', 'sending', 'sent', 'accepted', 'rejected', 'error', 'needs_reconciliation', 'imported', 'issued_offline'))),
  CONSTRAINT "sales_invoices_vat_treatment_check" CHECK ((vat_treatment IN ('domestic', 'wsto_pl', 'oss', 'wdt', 'export')))
);

CREATE TABLE "sales_offer_lines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "offer_id" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "product_id" TEXT,
  "name" TEXT NOT NULL,
  "unit" TEXT,
  "quantity_milli" INTEGER NOT NULL,
  "unit_net_minor" INTEGER NOT NULL,
  "discount_bps" INTEGER DEFAULT 0 NOT NULL,
  "vat_rate" TEXT NOT NULL,
  "net_before_discount_minor" INTEGER NOT NULL,
  "line_discount_minor" INTEGER DEFAULT 0 NOT NULL,
  "overall_discount_minor" INTEGER DEFAULT 0 NOT NULL,
  "net_minor" INTEGER NOT NULL,
  "vat_minor" INTEGER NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "unit_cost_minor" INTEGER,
  CONSTRAINT "sales_offer_lines_offer_id_ordinal_key" UNIQUE (offer_id, ordinal),
  CONSTRAINT "sales_offer_lines_pkey" PRIMARY KEY (id),
  CONSTRAINT "sales_offer_lines_offer_id_fkey" FOREIGN KEY (offer_id, organization_id) REFERENCES sales_offers(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "sales_offer_lines_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_offer_lines_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "sales_offer_lines_discount_bps_check" CHECK (((discount_bps >= 0) AND (discount_bps <= 10000))),
  CONSTRAINT "sales_offer_lines_quantity_milli_check" CHECK ((quantity_milli > 0)),
  CONSTRAINT "sales_offer_lines_unit_net_minor_check" CHECK ((unit_net_minor >= 0)),
  CONSTRAINT "sales_offer_lines_vat_rate_check" CHECK ((vat_rate IN ('23', '8', '5', '0', 'zw')))
);

CREATE TABLE "sales_offer_versions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "offer_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "snapshot" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sales_offer_versions_offer_id_version_key" UNIQUE (offer_id, version),
  CONSTRAINT "sales_offer_versions_pkey" PRIMARY KEY (id),
  CONSTRAINT "sales_offer_versions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "sales_offer_versions_offer_id_fkey" FOREIGN KEY (offer_id, organization_id) REFERENCES sales_offers(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "sales_offer_versions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "sales_offers" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "counterparty_id" TEXT,
  "opportunity_id" TEXT,
  "buyer_name" TEXT NOT NULL,
  "buyer_nip" TEXT,
  "buyer_address_line1" TEXT,
  "buyer_address_line2" TEXT,
  "buyer_email" TEXT,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "valid_until" TEXT NOT NULL,
  "payment_terms_days" INTEGER,
  "payment_terms" TEXT,
  "delivery_terms" TEXT,
  "overall_discount_bps" INTEGER DEFAULT 0 NOT NULL,
  "net_before_discount_minor" INTEGER DEFAULT 0 NOT NULL,
  "discount_minor" INTEGER DEFAULT 0 NOT NULL,
  "net_minor" INTEGER DEFAULT 0 NOT NULL,
  "vat_minor" INTEGER DEFAULT 0 NOT NULL,
  "gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "exemption_basis" TEXT,
  "note" TEXT,
  "margin_warnings" TEXT DEFAULT '[]' NOT NULL,
  "sent_at" TEXT,
  "viewed_at" TEXT,
  "accepted_at" TEXT,
  "rejected_at" TEXT,
  "rejection_reason" TEXT,
  "acceptance_name" TEXT,
  "acceptance_email" TEXT,
  "acceptance_ip" TEXT,
  "acceptance_user_agent" TEXT,
  "token_hash" TEXT,
  "token_expires_at" TEXT,
  "reminder_sent_at" TEXT,
  "converted_order_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sales_offers_organization_id_number_key" UNIQUE (organization_id, number),
  CONSTRAINT "sales_offers_pkey" PRIMARY KEY (id),
  CONSTRAINT "sales_offers_converted_order_id_fkey" FOREIGN KEY (converted_order_id, organization_id) REFERENCES sales_orders(id, organization_id),
  CONSTRAINT "sales_offers_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "sales_offers_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "sales_offers_opportunity_id_fkey" FOREIGN KEY (opportunity_id, organization_id) REFERENCES crm_opportunities(id, organization_id),
  CONSTRAINT "sales_offers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_offers_currency_check" CHECK ((currency IN ('PLN', 'EUR', 'USD'))),
  CONSTRAINT "sales_offers_overall_discount_bps_check" CHECK (((overall_discount_bps >= 0) AND (overall_discount_bps <= 10000))),
  CONSTRAINT "sales_offers_payment_terms_days_check" CHECK (((payment_terms_days IS NULL) OR ((payment_terms_days >= 0) AND (payment_terms_days <= 365)))),
  CONSTRAINT "sales_offers_status_check" CHECK ((status IN ('draft', 'sent', 'viewed', 'accepted', 'rejected', 'expired'))),
  CONSTRAINT "sales_offers_version_check" CHECK ((version >= 1))
);

CREATE TABLE "sales_order_fulfillments" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "order_line_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "quantity_milli" INTEGER NOT NULL,
  "movement_id" TEXT,
  "invoice_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sales_order_fulfillments_pkey" PRIMARY KEY (id),
  CONSTRAINT "sales_order_fulfillments_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "sales_order_fulfillments_invoice_id_fkey" FOREIGN KEY (invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "sales_order_fulfillments_movement_id_fkey" FOREIGN KEY (movement_id, organization_id) REFERENCES stock_movements(id, organization_id),
  CONSTRAINT "sales_order_fulfillments_order_id_fkey" FOREIGN KEY (order_id, organization_id) REFERENCES sales_orders(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "sales_order_fulfillments_order_line_id_fkey" FOREIGN KEY (order_line_id, organization_id) REFERENCES sales_order_lines(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "sales_order_fulfillments_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_order_fulfillments_kind_check" CHECK ((kind IN ('wz', 'invoice'))),
  CONSTRAINT "sales_order_fulfillments_quantity_milli_check" CHECK ((quantity_milli > 0))
);

CREATE TABLE "sales_order_lines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "product_id" TEXT,
  "name" TEXT NOT NULL,
  "unit" TEXT,
  "quantity_milli" INTEGER NOT NULL,
  "unit_net_minor" INTEGER NOT NULL,
  "vat_rate" TEXT NOT NULL,
  "net_minor" INTEGER NOT NULL,
  "vat_minor" INTEGER NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "discount_bps" INTEGER DEFAULT 0 NOT NULL,
  "delivered_quantity_milli" INTEGER DEFAULT 0 NOT NULL,
  "invoiced_quantity_milli" INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT "sales_order_lines_order_id_ordinal_key" UNIQUE (order_id, ordinal),
  CONSTRAINT "sales_order_lines_pkey" PRIMARY KEY (id),
  CONSTRAINT "sales_order_lines_order_id_fkey" FOREIGN KEY (order_id, organization_id) REFERENCES sales_orders(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "sales_order_lines_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_order_lines_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "sales_order_lines_delivered_quantity_milli_check" CHECK ((delivered_quantity_milli >= 0)),
  CONSTRAINT "sales_order_lines_discount_bps_check" CHECK (((discount_bps >= 0) AND (discount_bps <= 10000))),
  CONSTRAINT "sales_order_lines_invoiced_quantity_milli_check" CHECK ((invoiced_quantity_milli >= 0)),
  CONSTRAINT "sales_order_lines_quantity_milli_check" CHECK ((quantity_milli > 0)),
  CONSTRAINT "sales_order_lines_unit_net_minor_check" CHECK ((unit_net_minor > 0)),
  CONSTRAINT "sales_order_lines_vat_rate_check" CHECK ((vat_rate IN ('23', '8', '5', '0', 'zw')))
);

CREATE TABLE "sales_orders" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "buyer_name" TEXT NOT NULL,
  "buyer_nip" TEXT,
  "buyer_address_line1" TEXT,
  "buyer_address_line2" TEXT,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "status" TEXT DEFAULT 'confirmed' NOT NULL,
  "net_minor" INTEGER NOT NULL,
  "vat_minor" INTEGER NOT NULL,
  "gross_minor" INTEGER NOT NULL,
  "exemption_basis" TEXT,
  "note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "counterparty_id" TEXT,
  "offer_id" TEXT,
  "opportunity_id" TEXT,
  "buyer_email" TEXT,
  "payment_terms_days" INTEGER,
  "delivery_terms" TEXT,
  "expected_delivery_date" TEXT,
  "overall_discount_bps" INTEGER DEFAULT 0 NOT NULL,
  "discount_minor" INTEGER DEFAULT 0 NOT NULL,
  CONSTRAINT "sales_orders_organization_id_number_key" UNIQUE (organization_id, number),
  CONSTRAINT "sales_orders_pkey" PRIMARY KEY (id),
  CONSTRAINT "sales_orders_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "sales_orders_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "sales_orders_offer_id_fkey" FOREIGN KEY (offer_id, organization_id) REFERENCES sales_offers(id, organization_id),
  CONSTRAINT "sales_orders_opportunity_id_fkey" FOREIGN KEY (opportunity_id, organization_id) REFERENCES crm_opportunities(id, organization_id),
  CONSTRAINT "sales_orders_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_orders_gross_minor_check" CHECK ((gross_minor > 0)),
  CONSTRAINT "sales_orders_net_minor_check" CHECK ((net_minor > 0)),
  CONSTRAINT "sales_orders_overall_discount_bps_check" CHECK (((overall_discount_bps >= 0) AND (overall_discount_bps <= 10000))),
  CONSTRAINT "sales_orders_payment_terms_days_check" CHECK (((payment_terms_days IS NULL) OR ((payment_terms_days >= 0) AND (payment_terms_days <= 365)))),
  CONSTRAINT "sales_orders_status_check" CHECK ((status IN ('draft', 'confirmed', 'partially_delivered', 'completed', 'cancelled'))),
  CONSTRAINT "sales_orders_vat_minor_check" CHECK ((vat_minor >= 0))
);

CREATE TABLE "sales_settings" (
  "organization_id" TEXT NOT NULL,
  "min_margin_bps" INTEGER DEFAULT 0 NOT NULL,
  "margin_mode" TEXT DEFAULT 'warn' NOT NULL,
  "offer_validity_days" INTEGER DEFAULT 14 NOT NULL,
  "reminder_days_before" INTEGER DEFAULT 3 NOT NULL,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sales_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "sales_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sales_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "sales_settings_margin_mode_check" CHECK ((margin_mode IN ('warn', 'block'))),
  CONSTRAINT "sales_settings_min_margin_bps_check" CHECK (((min_margin_bps >= 0) AND (min_margin_bps <= 10000))),
  CONSTRAINT "sales_settings_offer_validity_days_check" CHECK (((offer_validity_days >= 1) AND (offer_validity_days <= 365))),
  CONSTRAINT "sales_settings_reminder_days_before_check" CHECK (((reminder_days_before >= 0) AND (reminder_days_before <= 90)))
);

CREATE TABLE "send_operations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT,
  "mailbox_message_id" TEXT,
  "case_id" TEXT,
  "recipient" TEXT NOT NULL,
  "document_hash" TEXT,
  "channel" TEXT NOT NULL,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "external_id" TEXT,
  "confirmation" TEXT,
  "error" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "completed_at" TEXT,
  CONSTRAINT "send_operations_pkey" PRIMARY KEY (id),
  CONSTRAINT "send_operations_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "send_operations_mailbox_message_id_fkey" FOREIGN KEY (mailbox_message_id, organization_id) REFERENCES mailbox_messages(id, organization_id),
  CONSTRAINT "send_operations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "send_operations_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "send_operations_channel_check" CHECK ((channel IN ('email', 'e-delivery', 'post', 'manual'))),
  CONSTRAINT "send_operations_status_check" CHECK ((status IN ('prepared', 'sending', 'sent', 'delivered', 'failed', 'manual_confirmed', 'blocked_no_integration')))
);

CREATE TABLE "sessions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "user_id" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "last_seen_at" TEXT,
  "user_agent" TEXT,
  "ip_address" TEXT,
  CONSTRAINT "sessions_token_hash_key" UNIQUE (token_hash),
  CONSTRAINT "sessions_pkey" PRIMARY KEY (id),
  CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE "shop_connections" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "shop_url" TEXT,
  "external_shop_id" TEXT,
  "status" TEXT DEFAULT 'not_configured' NOT NULL,
  "encrypted_credentials" TEXT,
  "credential_hint" TEXT,
  "settings" TEXT DEFAULT '{}' NOT NULL,
  "last_sync_at" TEXT,
  "last_error" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "shop_connections_organization_id_platform_name_key" UNIQUE (organization_id, platform, name),
  CONSTRAINT "shop_connections_pkey" PRIMARY KEY (id),
  CONSTRAINT "shop_connections_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "shop_connections_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "shop_connections_platform_check" CHECK ((platform IN ('allegro', 'shopify', 'woocommerce'))),
  CONSTRAINT "shop_connections_status_check" CHECK ((status IN ('not_configured', 'configured', 'connected', 'error', 'disabled')))
);

CREATE TABLE "shop_order_lines" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "external_id" TEXT,
  "sku" TEXT,
  "product_id" TEXT,
  "name" TEXT NOT NULL,
  "quantity_milli" INTEGER NOT NULL,
  "unit_gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "vat_rate" TEXT,
  "tax_rate_bps" INTEGER,
  CONSTRAINT "shop_order_lines_order_id_ordinal_key" UNIQUE (order_id, ordinal),
  CONSTRAINT "shop_order_lines_pkey" PRIMARY KEY (id),
  CONSTRAINT "shop_order_lines_order_id_fkey" FOREIGN KEY (order_id, organization_id) REFERENCES shop_orders(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "shop_order_lines_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "shop_order_lines_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "shop_order_lines_quantity_milli_check" CHECK ((quantity_milli > 0)),
  CONSTRAINT "shop_order_lines_tax_rate_bps_check" CHECK (((tax_rate_bps IS NULL) OR ((tax_rate_bps >= 0) AND (tax_rate_bps <= 10000)))),
  CONSTRAINT "shop_order_lines_vat_rate_check" CHECK (((vat_rate IS NULL) OR (vat_rate IN ('23', '8', '5', '0', 'zw'))))
);

CREATE TABLE "shop_order_refunds" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "reason" TEXT,
  "occurred_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "shop_order_refunds_order_id_external_id_key" UNIQUE (order_id, external_id),
  CONSTRAINT "shop_order_refunds_pkey" PRIMARY KEY (id),
  CONSTRAINT "shop_order_refunds_order_id_fkey" FOREIGN KEY (order_id, organization_id) REFERENCES shop_orders(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "shop_order_refunds_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "shop_order_refunds_amount_minor_check" CHECK ((amount_minor > 0))
);

CREATE TABLE "shop_orders" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  "external_number" TEXT,
  "status" TEXT DEFAULT 'new' NOT NULL,
  "payment_status" TEXT,
  "fulfillment_status" TEXT,
  "buyer_name" TEXT,
  "buyer_email" TEXT,
  "buyer_tax_id" TEXT,
  "buyer_country" TEXT,
  "shipping_country" TEXT,
  "shipping_address" TEXT,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "ordered_at" TEXT,
  "paid_at" TEXT,
  "items_gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "shipping_gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "discount_gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "total_gross_minor" INTEGER DEFAULT 0 NOT NULL,
  "commission_minor" INTEGER DEFAULT 0 NOT NULL,
  "payout_minor" INTEGER,
  "refunded_minor" INTEGER DEFAULT 0 NOT NULL,
  "invoice_id" TEXT,
  "automation_status" TEXT DEFAULT 'pending' NOT NULL,
  "automation_error" TEXT,
  "raw" TEXT DEFAULT '{}' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "counterparty_id" TEXT,
  CONSTRAINT "shop_orders_connection_id_external_id_key" UNIQUE (connection_id, external_id),
  CONSTRAINT "shop_orders_pkey" PRIMARY KEY (id),
  CONSTRAINT "shop_orders_connection_id_fkey" FOREIGN KEY (connection_id, organization_id) REFERENCES shop_connections(id, organization_id),
  CONSTRAINT "shop_orders_counterparty_id_fkey" FOREIGN KEY (counterparty_id, organization_id) REFERENCES counterparties(id, organization_id),
  CONSTRAINT "shop_orders_invoice_id_fkey" FOREIGN KEY (invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "shop_orders_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "shop_orders_automation_status_check" CHECK ((automation_status IN ('pending', 'done', 'blocked', 'skipped'))),
  CONSTRAINT "shop_orders_commission_minor_check" CHECK ((commission_minor >= 0)),
  CONSTRAINT "shop_orders_platform_check" CHECK ((platform IN ('allegro', 'shopify', 'woocommerce'))),
  CONSTRAINT "shop_orders_refunded_minor_check" CHECK ((refunded_minor >= 0)),
  CONSTRAINT "shop_orders_status_check" CHECK ((status IN ('new', 'paid', 'fulfilled', 'cancelled', 'refunded', 'partially_refunded')))
);

CREATE TABLE "shop_product_mappings" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "product_id" TEXT NOT NULL,
  "external_product_id" TEXT NOT NULL,
  "external_variant_id" TEXT,
  "sku" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "shop_product_mappings_connection_id_external_product_id_ext_key" UNIQUE (connection_id, external_product_id, external_variant_id),
  CONSTRAINT "shop_product_mappings_pkey" PRIMARY KEY (id),
  CONSTRAINT "shop_product_mappings_connection_id_fkey" FOREIGN KEY (connection_id, organization_id) REFERENCES shop_connections(id, organization_id),
  CONSTRAINT "shop_product_mappings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "shop_product_mappings_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id)
);

CREATE TABLE "shop_sync_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT,
  "direction" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "external_id" TEXT,
  "status" TEXT NOT NULL,
  "error" TEXT,
  "payload" TEXT DEFAULT '{}' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "shop_sync_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "shop_sync_events_connection_id_fkey" FOREIGN KEY (connection_id, organization_id) REFERENCES shop_connections(id, organization_id),
  CONSTRAINT "shop_sync_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "shop_sync_events_direction_check" CHECK ((direction IN ('inbound', 'outbound'))),
  CONSTRAINT "shop_sync_events_status_check" CHECK ((status IN ('ok', 'error', 'duplicate', 'ignored')))
);

CREATE TABLE "sign_envelopes" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "contract_id" TEXT NOT NULL,
  "case_id" TEXT,
  "provider" TEXT DEFAULT 'autosignly' NOT NULL,
  "provider_document_id" TEXT,
  "level" TEXT NOT NULL,
  "status" TEXT DEFAULT 'prepared' NOT NULL,
  "signers" TEXT DEFAULT '[]' NOT NULL,
  "cost_minor" INTEGER DEFAULT 0 NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "signed_document_id" TEXT,
  "evidence_id" TEXT,
  "idempotency_key" TEXT NOT NULL,
  "error" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sign_envelopes_organization_id_idempotency_key_key" UNIQUE (organization_id, idempotency_key),
  CONSTRAINT "sign_envelopes_provider_document_id_key" UNIQUE (provider_document_id),
  CONSTRAINT "sign_envelopes_pkey" PRIMARY KEY (id),
  CONSTRAINT "sign_envelopes_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "sign_envelopes_contract_id_fkey" FOREIGN KEY (contract_id, organization_id) REFERENCES contracts(id, organization_id),
  CONSTRAINT "sign_envelopes_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "sign_envelopes_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sign_envelopes_signed_document_id_fkey" FOREIGN KEY (signed_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "sign_envelopes_check" CHECK (((status <> 'signed') OR (signed_document_id IS NOT NULL))),
  CONSTRAINT "sign_envelopes_cost_minor_check" CHECK ((cost_minor >= 0)),
  CONSTRAINT "sign_envelopes_currency_check" CHECK ((currency = 'PLN')),
  CONSTRAINT "sign_envelopes_level_check" CHECK ((level IN ('SES', 'SES_SMS', 'QES'))),
  CONSTRAINT "sign_envelopes_provider_check" CHECK ((provider = 'autosignly')),
  CONSTRAINT "sign_envelopes_status_check" CHECK ((status IN ('prepared', 'sent', 'in_progress', 'signed', 'cancelled', 'error', 'needs_attention', 'unknown')))
);

CREATE TABLE "sign_webhook_events" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "provider" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "organization_id" TEXT,
  "envelope_id" TEXT,
  "event_type" TEXT NOT NULL,
  "payload" TEXT DEFAULT '{}' NOT NULL,
  "processed_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sign_webhook_events_event_id_key" UNIQUE (event_id),
  CONSTRAINT "sign_webhook_events_pkey" PRIMARY KEY (id),
  CONSTRAINT "sign_webhook_events_envelope_id_fkey" FOREIGN KEY (envelope_id, organization_id) REFERENCES sign_envelopes(id, organization_id),
  CONSTRAINT "sign_webhook_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sign_webhook_events_provider_check" CHECK ((provider IN ('autosignly', 'justsend')))
);

CREATE TABLE "sms_consents" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "phone_encrypted" TEXT NOT NULL,
  "phone_masked" TEXT NOT NULL,
  "consented_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "revoked_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "sms_consents_organization_id_user_id_key" UNIQUE (organization_id, user_id),
  CONSTRAINT "sms_consents_pkey" PRIMARY KEY (id),
  CONSTRAINT "sms_consents_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sms_consents_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE "sms_messages" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT,
  "notification_id" TEXT,
  "msisdn_masked" TEXT NOT NULL,
  "msisdn_hash" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "variant" TEXT NOT NULL,
  "segments" INTEGER DEFAULT 1 NOT NULL,
  "cost_minor" INTEGER DEFAULT 0 NOT NULL,
  "status" TEXT DEFAULT 'queued' NOT NULL,
  "provider_message_id" TEXT,
  "error" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "idempotency_key" TEXT,
  CONSTRAINT "sms_messages_provider_message_id_key" UNIQUE (provider_message_id),
  CONSTRAINT "sms_messages_pkey" PRIMARY KEY (id),
  CONSTRAINT "sms_messages_notification_id_fkey" FOREIGN KEY (notification_id, organization_id) REFERENCES notifications(id, organization_id),
  CONSTRAINT "sms_messages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "sms_messages_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "sms_messages_cost_minor_check" CHECK ((cost_minor >= 0)),
  CONSTRAINT "sms_messages_segments_check" CHECK ((segments >= 0)),
  CONSTRAINT "sms_messages_status_check" CHECK ((status IN ('queued', 'sent', 'delivered', 'undelivered', 'expired', 'rejected', 'failed', 'not_configured'))),
  CONSTRAINT "sms_messages_variant_check" CHECK ((variant IN ('BASIC', 'UNIQUE', 'DYNAMIC')))
);

CREATE TABLE "statement_account_mappings" (
  "organization_id" TEXT NOT NULL,
  "account_code" TEXT NOT NULL,
  "position_code" TEXT NOT NULL,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "statement_account_mappings_pkey" PRIMARY KEY (organization_id, account_code),
  CONSTRAINT "statement_account_mappings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "statement_account_mappings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id)
);

CREATE TABLE "statement_year_closings" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "fiscal_year" INTEGER NOT NULL,
  "status" TEXT DEFAULT 'planned' NOT NULL,
  "result_minor" INTEGER DEFAULT 0 NOT NULL,
  "payload" TEXT NOT NULL,
  "journal_entry_id" TEXT,
  "created_by" TEXT,
  "posted_by" TEXT,
  "posted_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "statement_year_closings_organization_id_fiscal_year_key" UNIQUE (organization_id, fiscal_year),
  CONSTRAINT "statement_year_closings_pkey" PRIMARY KEY (id),
  CONSTRAINT "statement_year_closings_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "statement_year_closings_journal_entry_id_fkey" FOREIGN KEY (journal_entry_id, organization_id) REFERENCES journal_entries(id, organization_id) ON DELETE SET NULL,
  CONSTRAINT "statement_year_closings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "statement_year_closings_posted_by_fkey" FOREIGN KEY (posted_by) REFERENCES users(id),
  CONSTRAINT "statement_year_closings_fiscal_year_check" CHECK (((fiscal_year >= 2000) AND (fiscal_year <= 2100))),
  CONSTRAINT "statement_year_closings_status_check" CHECK ((status IN ('planned', 'posted')))
);

CREATE TABLE "stock_balances" (
  "organization_id" TEXT NOT NULL,
  "warehouse_id" TEXT NOT NULL,
  "product_id" TEXT NOT NULL,
  "quantity_milli" INTEGER DEFAULT 0 NOT NULL,
  "value_minor" INTEGER DEFAULT 0 NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "stock_balances_pkey" PRIMARY KEY (organization_id, warehouse_id, product_id),
  CONSTRAINT "stock_balances_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "stock_balances_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "stock_balances_warehouse_id_fkey" FOREIGN KEY (warehouse_id, organization_id) REFERENCES warehouses(id, organization_id)
);

CREATE TABLE "stock_layers" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "warehouse_id" TEXT NOT NULL,
  "product_id" TEXT NOT NULL,
  "movement_id" TEXT NOT NULL,
  "received_on" TEXT NOT NULL,
  "quantity_remaining_milli" INTEGER NOT NULL,
  "unit_cost_minor" INTEGER NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "stock_layers_pkey" PRIMARY KEY (id),
  CONSTRAINT "stock_layers_movement_id_fkey" FOREIGN KEY (movement_id, organization_id) REFERENCES stock_movements(id, organization_id),
  CONSTRAINT "stock_layers_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "stock_layers_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "stock_layers_warehouse_id_fkey" FOREIGN KEY (warehouse_id, organization_id) REFERENCES warehouses(id, organization_id),
  CONSTRAINT "stock_layers_quantity_remaining_milli_check" CHECK ((quantity_remaining_milli >= 0)),
  CONSTRAINT "stock_layers_unit_cost_minor_check" CHECK ((unit_cost_minor >= 0))
);

CREATE TABLE "stock_movements" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "warehouse_id" TEXT NOT NULL,
  "product_id" TEXT NOT NULL,
  "movement_type" TEXT NOT NULL,
  "document_number" TEXT NOT NULL,
  "occurred_on" TEXT NOT NULL,
  "quantity_milli" INTEGER NOT NULL,
  "unit_cost_minor" INTEGER DEFAULT 0 NOT NULL,
  "value_minor" INTEGER NOT NULL,
  "source_type" TEXT,
  "source_id" TEXT,
  "source_document_id" TEXT,
  "transfer_group_id" TEXT,
  "note" TEXT,
  "proposal_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "stock_movements_pkey" PRIMARY KEY (id),
  CONSTRAINT "stock_movements_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "stock_movements_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "stock_movements_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "stock_movements_proposal_id_fkey" FOREIGN KEY (proposal_id, organization_id) REFERENCES posting_proposals(id, organization_id),
  CONSTRAINT "stock_movements_source_document_id_fkey" FOREIGN KEY (source_document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "stock_movements_warehouse_id_fkey" FOREIGN KEY (warehouse_id, organization_id) REFERENCES warehouses(id, organization_id),
  CONSTRAINT "stock_movements_movement_type_check" CHECK ((movement_type IN ('PZ', 'WZ', 'RW', 'PW', 'MM', 'COUNT'))),
  CONSTRAINT "stock_movements_quantity_milli_check" CHECK ((quantity_milli <> 0)),
  CONSTRAINT "stock_movements_source_type_check" CHECK (((source_type IS NULL) OR (source_type IN ('purchase-document', 'sales-invoice', 'manual', 'transfer', 'count')))),
  CONSTRAINT "stock_movements_unit_cost_minor_check" CHECK ((unit_cost_minor >= 0))
);

CREATE TABLE "stock_reservations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "order_line_id" TEXT NOT NULL,
  "warehouse_id" TEXT NOT NULL,
  "product_id" TEXT NOT NULL,
  "quantity_milli" INTEGER NOT NULL,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "stock_reservations_pkey" PRIMARY KEY (id),
  CONSTRAINT "stock_reservations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "stock_reservations_order_id_fkey" FOREIGN KEY (order_id, organization_id) REFERENCES sales_orders(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "stock_reservations_order_line_id_fkey" FOREIGN KEY (order_line_id, organization_id) REFERENCES sales_order_lines(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "stock_reservations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "stock_reservations_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "stock_reservations_warehouse_id_fkey" FOREIGN KEY (warehouse_id, organization_id) REFERENCES warehouses(id, organization_id),
  CONSTRAINT "stock_reservations_quantity_milli_check" CHECK ((quantity_milli > 0)),
  CONSTRAINT "stock_reservations_status_check" CHECK ((status IN ('active', 'released', 'consumed')))
);

CREATE TABLE "stock_sync_queue" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "product_id" TEXT,
  "sku" TEXT NOT NULL,
  "external_product_id" TEXT,
  "quantity_milli" INTEGER NOT NULL,
  "status" TEXT DEFAULT 'queued' NOT NULL,
  "attempts" INTEGER DEFAULT 0 NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "last_error" TEXT,
  "payload" TEXT DEFAULT '{}' NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "stock_sync_queue_organization_id_idempotency_key_key" UNIQUE (organization_id, idempotency_key),
  CONSTRAINT "stock_sync_queue_pkey" PRIMARY KEY (id),
  CONSTRAINT "stock_sync_queue_connection_id_fkey" FOREIGN KEY (connection_id, organization_id) REFERENCES shop_connections(id, organization_id),
  CONSTRAINT "stock_sync_queue_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "stock_sync_queue_product_id_fkey" FOREIGN KEY (product_id, organization_id) REFERENCES products(id, organization_id),
  CONSTRAINT "stock_sync_queue_quantity_milli_check" CHECK ((quantity_milli >= 0)),
  CONSTRAINT "stock_sync_queue_status_check" CHECK ((status IN ('queued', 'sent', 'failed', 'conflict', 'blocked')))
);

CREATE TABLE "subprocessors" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "country" TEXT DEFAULT 'do uzupełnienia' NOT NULL,
  "dpa_status" TEXT DEFAULT 'to_complete' NOT NULL,
  "data_categories" TEXT DEFAULT '' NOT NULL,
  "optional" INTEGER DEFAULT 0 NOT NULL,
  "active" INTEGER DEFAULT 1 NOT NULL,
  "notes" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "subprocessors_name_key" UNIQUE (name),
  CONSTRAINT "subprocessors_pkey" PRIMARY KEY (id),
  CONSTRAINT "subprocessors_dpa_status_check" CHECK ((dpa_status IN ('signed', 'pending', 'to_complete', 'not_applicable')))
);

CREATE TABLE "subscriptions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "plan_kind" TEXT NOT NULL,
  "plan_id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "stripe_subscription_id" TEXT,
  "stripe_price_id" TEXT,
  "price_net_minor" INTEGER NOT NULL,
  "price_gross_minor" INTEGER,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "current_period_start" TEXT,
  "current_period_end" TEXT,
  "trial_end" TEXT,
  "cancel_at_period_end" INTEGER DEFAULT 0 NOT NULL,
  "canceled_at" TEXT,
  "past_due_since" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "price_basis" TEXT DEFAULT 'net' NOT NULL,
  "price_version" TEXT DEFAULT 'legacy-net' NOT NULL,
  "last_stripe_event_at" TEXT,
  CONSTRAINT "subscriptions_organization_id_key" UNIQUE (organization_id),
  CONSTRAINT "subscriptions_stripe_subscription_id_key" UNIQUE (stripe_subscription_id),
  CONSTRAINT "subscriptions_pkey" PRIMARY KEY (id),
  CONSTRAINT "subscriptions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT "subscriptions_currency_check" CHECK ((currency = 'PLN')),
  CONSTRAINT "subscriptions_plan_id_check" CHECK ((plan_id IN ('personal-pro', 'jdg-pro', 'spolka-pro', 'ngo-pro'))),
  CONSTRAINT "subscriptions_plan_kind_check" CHECK ((plan_kind IN ('personal', 'jdg', 'company', 'ngo'))),
  CONSTRAINT "subscriptions_price_basis_check" CHECK ((price_basis IN ('gross', 'net'))),
  CONSTRAINT "subscriptions_price_gross_minor_check" CHECK (((price_gross_minor IS NULL) OR (price_gross_minor > 0))),
  CONSTRAINT "subscriptions_price_net_minor_check" CHECK ((price_net_minor > 0)),
  CONSTRAINT "subscriptions_status_check" CHECK ((status IN ('trialing', 'active', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid', 'paused')))
);

CREATE TABLE "tax_losses" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "loss_year" INTEGER NOT NULL,
  "source" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "deducted_minor" INTEGER DEFAULT 0 NOT NULL,
  "one_off_used" INTEGER DEFAULT 0 NOT NULL,
  "note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "tax_losses_organization_id_loss_year_source_key" UNIQUE (organization_id, loss_year, source),
  CONSTRAINT "tax_losses_pkey" PRIMARY KEY (id),
  CONSTRAINT "tax_losses_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "tax_losses_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "tax_losses_amount_minor_check" CHECK ((amount_minor > 0)),
  CONSTRAINT "tax_losses_check" CHECK (((deducted_minor >= 0) AND (deducted_minor <= amount_minor))),
  CONSTRAINT "tax_losses_loss_year_check" CHECK (((loss_year >= 2000) AND (loss_year <= 2100))),
  CONSTRAINT "tax_losses_source_check" CHECK ((source IN ('other', 'capital', 'business')))
);

CREATE TABLE "tax_obligations" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "period_start" TEXT NOT NULL,
  "period_end" TEXT NOT NULL,
  "statutory_due_date" TEXT NOT NULL,
  "due_date" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "note" TEXT,
  "rule_id" TEXT NOT NULL,
  "status" TEXT DEFAULT 'upcoming' NOT NULL,
  "estimated_amount_minor" INTEGER,
  "amount_complete" INTEGER DEFAULT 0 NOT NULL,
  "completed_at" TEXT,
  "completed_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "actual_amount_minor" INTEGER,
  CONSTRAINT "tax_obligations_organization_id_kind_period_key" UNIQUE (organization_id, kind, period),
  CONSTRAINT "tax_obligations_pkey" PRIMARY KEY (id),
  CONSTRAINT "tax_obligations_completed_by_fkey" FOREIGN KEY (completed_by) REFERENCES users(id),
  CONSTRAINT "tax_obligations_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "tax_obligations_actual_amount_minor_check" CHECK (((actual_amount_minor IS NULL) OR (actual_amount_minor >= 0))),
  CONSTRAINT "tax_obligations_estimated_amount_minor_check" CHECK (((estimated_amount_minor IS NULL) OR (estimated_amount_minor >= 0))),
  CONSTRAINT "tax_obligations_kind_check" CHECK ((kind IN ('vat-jpk', 'vat-jpk-evidence', 'pit-advance', 'cit-advance', 'zus', 'pit-annual', 'cit-annual', 'zus-health-annual', 'pit-payer-advance', 'pit-4r', 'pit-11', 'pfron-wn-d'))),
  CONSTRAINT "tax_obligations_status_check" CHECK ((status IN ('upcoming', 'due', 'overdue', 'done')))
);

CREATE TABLE "tax_settings" (
  "organization_id" TEXT NOT NULL,
  "income_tax_form" TEXT NOT NULL,
  "ryczalt_rate_bps" INTEGER,
  "vat_payer" INTEGER DEFAULT 1 NOT NULL,
  "vat_period" TEXT DEFAULT 'monthly' NOT NULL,
  "income_tax_period" TEXT DEFAULT 'monthly' NOT NULL,
  "cit_small_taxpayer" INTEGER DEFAULT 0 NOT NULL,
  "zus_variant" TEXT DEFAULT 'full' NOT NULL,
  "zus_sickness_insurance" INTEGER DEFAULT 1 NOT NULL,
  "zus_employer" INTEGER DEFAULT 0 NOT NULL,
  "business_start_date" TEXT,
  "updated_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "jpk_tax_office_code" TEXT,
  "jpk_contact_email" TEXT,
  "jpk_contact_phone" TEXT,
  "jpk_first_name" TEXT,
  "jpk_last_name" TEXT,
  "jpk_birth_date" TEXT,
  CONSTRAINT "tax_settings_pkey" PRIMARY KEY (organization_id),
  CONSTRAINT "tax_settings_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "tax_settings_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT "tax_settings_income_tax_form_check" CHECK ((income_tax_form IN ('pit-scale', 'pit-flat', 'ryczalt', 'cit'))),
  CONSTRAINT "tax_settings_income_tax_period_check" CHECK ((income_tax_period IN ('monthly', 'quarterly'))),
  CONSTRAINT "tax_settings_jpk_tax_office_code_check" CHECK (((jpk_tax_office_code IS NULL) OR ((jpk_tax_office_code GLOB '[0-9][0-9][0-9][0-9]')))),
  CONSTRAINT "tax_settings_ryczalt_rate_bps_check" CHECK (((ryczalt_rate_bps IS NULL) OR (ryczalt_rate_bps IN (1700, 1500, 1400, 1250, 1200, 1000, 850, 550, 300, 200)))),
  CONSTRAINT "tax_settings_vat_period_check" CHECK ((vat_period IN ('monthly', 'quarterly'))),
  CONSTRAINT "tax_settings_zus_variant_check" CHECK ((zus_variant IN ('full', 'preferential', 'startup-relief', 'not-applicable')))
);

CREATE TABLE "team_show_links" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "expires_at" TEXT NOT NULL,
  "revoked_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "team_show_links_token_hash_key" UNIQUE (token_hash),
  CONSTRAINT "team_show_links_pkey" PRIMARY KEY (id),
  CONSTRAINT "team_show_links_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "team_show_links_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "time_entries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "task_id" TEXT,
  "employee_id" TEXT,
  "user_id" TEXT,
  "entry_date" TEXT NOT NULL,
  "minutes" INTEGER DEFAULT 0 NOT NULL,
  "timer_started_at" TEXT,
  "billable" INTEGER DEFAULT 1 NOT NULL,
  "hourly_rate_minor" INTEGER,
  "cost_rate_minor" INTEGER,
  "status" TEXT DEFAULT 'draft' NOT NULL,
  "approved_by" TEXT,
  "approved_at" TEXT,
  "invoice_id" TEXT,
  "note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "time_entries_id_organization_id_key" UNIQUE (id, organization_id),
  CONSTRAINT "time_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "time_entries_approved_by_fkey" FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT "time_entries_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "time_entries_employee_id_organization_id_fkey" FOREIGN KEY (employee_id, organization_id) REFERENCES employees(id, organization_id),
  CONSTRAINT "time_entries_invoice_id_organization_id_fkey" FOREIGN KEY (invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "time_entries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "time_entries_project_id_organization_id_fkey" FOREIGN KEY (project_id, organization_id) REFERENCES projects(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "time_entries_task_id_organization_id_fkey" FOREIGN KEY (task_id, organization_id) REFERENCES project_tasks(id, organization_id),
  CONSTRAINT "time_entries_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT "time_entries_check" CHECK (((status = 'approved') = (approved_at IS NOT NULL))),
  CONSTRAINT "time_entries_check1" CHECK (((timer_started_at IS NOT NULL) OR (minutes > 0))),
  CONSTRAINT "time_entries_cost_rate_minor_check" CHECK (((cost_rate_minor IS NULL) OR (cost_rate_minor >= 0))),
  CONSTRAINT "time_entries_hourly_rate_minor_check" CHECK (((hourly_rate_minor IS NULL) OR (hourly_rate_minor >= 0))),
  CONSTRAINT "time_entries_minutes_check" CHECK ((minutes >= 0)),
  CONSTRAINT "time_entries_status_check" CHECK ((status IN ('draft', 'submitted', 'approved', 'rejected')))
);

CREATE TABLE "transaction_matches" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "transaction_id" TEXT NOT NULL,
  "sales_invoice_id" TEXT,
  "document_id" TEXT,
  "score" INTEGER NOT NULL,
  "reasons" TEXT DEFAULT '[]' NOT NULL,
  "status" TEXT DEFAULT 'proposed' NOT NULL,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "transaction_matches_pkey" PRIMARY KEY (id),
  CONSTRAINT "transaction_matches_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "transaction_matches_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "transaction_matches_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "transaction_matches_sales_invoice_id_fkey" FOREIGN KEY (sales_invoice_id, organization_id) REFERENCES sales_invoices(id, organization_id),
  CONSTRAINT "transaction_matches_transaction_id_fkey" FOREIGN KEY (transaction_id, organization_id) REFERENCES bank_transactions(id, organization_id),
  CONSTRAINT "transaction_matches_check" CHECK (((sales_invoice_id IS NULL) <> (document_id IS NULL))),
  CONSTRAINT "transaction_matches_score_check" CHECK (((score >= 0) AND (score <= 100))),
  CONSTRAINT "transaction_matches_status_check" CHECK ((status IN ('proposed', 'confirmed', 'rejected')))
);

CREATE TABLE "trip_costs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "trip_id" TEXT NOT NULL,
  "cost_kind" TEXT NOT NULL,
  "cost_date" TEXT NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "currency" TEXT DEFAULT 'PLN' NOT NULL,
  "document_id" TEXT,
  "note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "trip_costs_pkey" PRIMARY KEY (id),
  CONSTRAINT "trip_costs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "trip_costs_document_id_fkey" FOREIGN KEY (document_id) REFERENCES documents(id),
  CONSTRAINT "trip_costs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "trip_costs_trip_id_fkey" FOREIGN KEY (trip_id) REFERENCES business_trips(id),
  CONSTRAINT "trip_costs_amount_minor_check" CHECK ((amount_minor >= 0)),
  CONSTRAINT "trip_costs_cost_kind_check" CHECK ((cost_kind IN ('hotel', 'transport', 'other')))
);

CREATE TABLE "tuning_proposals" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "parameter_key" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL,
  "finding_type" TEXT NOT NULL,
  "current_value" INTEGER NOT NULL,
  "proposed_value" INTEGER NOT NULL,
  "rationale" TEXT NOT NULL,
  "backtest" TEXT DEFAULT '{}' NOT NULL,
  "status" TEXT DEFAULT 'proposed' NOT NULL,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "tuning_proposals_pkey" PRIMARY KEY (id),
  CONSTRAINT "tuning_proposals_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "tuning_proposals_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "tuning_proposals_current_value_check" CHECK (((current_value >= '-15') AND (current_value <= 15))),
  CONSTRAINT "tuning_proposals_proposed_value_check" CHECK (((proposed_value >= '-15') AND (proposed_value <= 15))),
  CONSTRAINT "tuning_proposals_status_check" CHECK ((status IN ('proposed', 'approved', 'rejected')))
);

CREATE TABLE "tutorial_progress" (
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "skipped_steps" TEXT DEFAULT '[]' NOT NULL,
  "dismissed_at" TEXT,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "tutorial_progress_pkey" PRIMARY KEY (organization_id, user_id),
  CONSTRAINT "tutorial_progress_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "tutorial_progress_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE "twin_snapshots" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "taken_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "health_score" INTEGER,
  "payload" TEXT NOT NULL,
  "created_by" TEXT,
  CONSTRAINT "twin_snapshots_pkey" PRIMARY KEY (id),
  CONSTRAINT "twin_snapshots_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "twin_snapshots_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "twin_snapshots_health_score_check" CHECK (((health_score IS NULL) OR ((health_score >= 0) AND (health_score <= 100))))
);

CREATE TABLE "user_active_organization" (
  "user_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "user_active_organization_pkey" PRIMARY KEY (user_id),
  CONSTRAINT "user_active_organization_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "user_active_organization_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE "user_letter_template_versions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "template_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "variables" TEXT DEFAULT '[]' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "user_letter_template_versions_template_id_version_key" UNIQUE (template_id, version),
  CONSTRAINT "user_letter_template_versions_pkey" PRIMARY KEY (id),
  CONSTRAINT "user_letter_template_versions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "user_letter_template_versions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "user_letter_template_versions_template_id_fkey" FOREIGN KEY (template_id, organization_id) REFERENCES user_letter_templates(id, organization_id)
);

CREATE TABLE "user_letter_templates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "variables" TEXT DEFAULT '[]' NOT NULL,
  "version" INTEGER DEFAULT 1 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "user_letter_templates_organization_id_name_key" UNIQUE (organization_id, name),
  CONSTRAINT "user_letter_templates_pkey" PRIMARY KEY (id),
  CONSTRAINT "user_letter_templates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "user_letter_templates_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "user_view_preferences" (
  "organization_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "view_key" TEXT NOT NULL,
  "expanded" INTEGER DEFAULT 0 NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "user_view_preferences_pkey" PRIMARY KEY (organization_id, user_id, view_key),
  CONSTRAINT "user_view_preferences_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "user_view_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE "users" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "email" TEXT COLLATE NOCASE NOT NULL,
  "display_name" TEXT NOT NULL,
  "password_hash" TEXT,
  "email_verified_at" TEXT,
  "mfa_enabled" INTEGER DEFAULT 0 NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "session_idle_timeout_minutes" INTEGER,
  "password_changed_at" TEXT,
  "deletion_requested_at" TEXT,
  "deletion_scheduled_for" TEXT,
  "deleted_at" TEXT,
  "anonymized_at" TEXT,
  "preferred_locale" TEXT,
  CONSTRAINT "users_email_key" UNIQUE (email),
  CONSTRAINT "users_pkey" PRIMARY KEY (id),
  CONSTRAINT "users_preferred_locale_check" CHECK (((preferred_locale IS NULL) OR (preferred_locale IN ('pl-PL', 'en-GB')))),
  CONSTRAINT "users_session_idle_timeout_minutes_check" CHECK (((session_idle_timeout_minutes IS NULL) OR ((session_idle_timeout_minutes >= 15) AND (session_idle_timeout_minutes <= 10080))))
);

CREATE TABLE "vehicle_costs" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "vehicle_id" TEXT NOT NULL,
  "document_id" TEXT NOT NULL,
  "cost_kind" TEXT NOT NULL,
  "assignment_status" TEXT DEFAULT 'proposed' NOT NULL,
  "assignment_basis" TEXT,
  "liters" TEXT,
  "proposal_id" TEXT,
  "created_by" TEXT,
  "decided_by" TEXT,
  "decided_at" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "vehicle_costs_organization_id_document_id_vehicle_id_key" UNIQUE (organization_id, document_id, vehicle_id),
  CONSTRAINT "vehicle_costs_pkey" PRIMARY KEY (id),
  CONSTRAINT "vehicle_costs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "vehicle_costs_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT "vehicle_costs_document_id_fkey" FOREIGN KEY (document_id) REFERENCES documents(id),
  CONSTRAINT "vehicle_costs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "vehicle_costs_proposal_id_fkey" FOREIGN KEY (proposal_id) REFERENCES posting_proposals(id),
  CONSTRAINT "vehicle_costs_vehicle_id_fkey" FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  CONSTRAINT "vehicle_costs_assignment_status_check" CHECK ((assignment_status IN ('proposed', 'confirmed', 'rejected'))),
  CONSTRAINT "vehicle_costs_cost_kind_check" CHECK ((cost_kind IN ('fuel', 'service', 'insurance', 'tires', 'other')))
);

CREATE TABLE "vehicles" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "registration_number" TEXT NOT NULL,
  "make" TEXT,
  "model" TEXT,
  "vehicle_kind" TEXT DEFAULT 'passenger_car' NOT NULL,
  "engine_capacity_cm3" INTEGER,
  "ownership" TEXT NOT NULL,
  "usage_mode" TEXT NOT NULL,
  "vat26_filed" INTEGER DEFAULT 0 NOT NULL,
  "vat26_filed_on" TEXT,
  "mileage_log_kept" INTEGER DEFAULT 0 NOT NULL,
  "fuel_consumption_norm_l100km" TEXT,
  "assigned_employee_id" TEXT,
  "status" TEXT DEFAULT 'active' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "vehicles_organization_id_registration_number_key" UNIQUE (organization_id, registration_number),
  CONSTRAINT "vehicles_pkey" PRIMARY KEY (id),
  CONSTRAINT "vehicles_assigned_employee_id_fkey" FOREIGN KEY (assigned_employee_id) REFERENCES employees(id),
  CONSTRAINT "vehicles_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "vehicles_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "vehicles_engine_capacity_cm3_check" CHECK (((engine_capacity_cm3 IS NULL) OR (engine_capacity_cm3 > 0))),
  CONSTRAINT "vehicles_fuel_consumption_norm_l100km_check" CHECK (((fuel_consumption_norm_l100km IS NULL) OR (fuel_consumption_norm_l100km > (0)))),
  CONSTRAINT "vehicles_ownership_check" CHECK ((ownership IN ('owned', 'leasing', 'rental', 'lent', 'employee_private'))),
  CONSTRAINT "vehicles_status_check" CHECK ((status IN ('active', 'archived'))),
  CONSTRAINT "vehicles_usage_mode_check" CHECK ((usage_mode IN ('business_only', 'mixed', 'private_with_log'))),
  CONSTRAINT "vehicles_vehicle_kind_check" CHECK ((vehicle_kind IN ('passenger_car', 'truck', 'motorcycle', 'moped', 'other')))
);

CREATE TABLE "warehouse_import_batches" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "preset" TEXT NOT NULL,
  "file_name" TEXT NOT NULL,
  "file_format" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "total_rows" INTEGER DEFAULT 0 NOT NULL,
  "valid_rows" INTEGER DEFAULT 0 NOT NULL,
  "report" TEXT DEFAULT '[]' NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "warehouse_import_batches_pkey" PRIMARY KEY (id),
  CONSTRAINT "warehouse_import_batches_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "warehouse_import_batches_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "warehouse_import_batches_file_format_check" CHECK ((file_format IN ('csv', 'xlsx'))),
  CONSTRAINT "warehouse_import_batches_preset_check" CHECK ((preset IN ('base', 'subiekt', 'optima', 'generic'))),
  CONSTRAINT "warehouse_import_batches_status_check" CHECK ((status IN ('validated', 'applied', 'rejected')))
);

CREATE TABLE "warehouses" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "is_default" INTEGER DEFAULT 0 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "warehouses_organization_id_code_key" UNIQUE (organization_id, code),
  CONSTRAINT "warehouses_pkey" PRIMARY KEY (id),
  CONSTRAINT "warehouses_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "warehouses_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "webhook_deliveries" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "endpoint_id" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "status" TEXT DEFAULT 'pending' NOT NULL,
  "attempts" INTEGER DEFAULT 0 NOT NULL,
  "next_attempt_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "last_status_code" INTEGER,
  "last_error" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "delivered_at" TEXT,
  CONSTRAINT "webhook_deliveries_endpoint_id_event_id_key" UNIQUE (endpoint_id, event_id),
  CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY (id),
  CONSTRAINT "webhook_deliveries_endpoint_id_fkey" FOREIGN KEY (endpoint_id, organization_id) REFERENCES webhook_endpoints(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT "webhook_deliveries_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "webhook_deliveries_status_check" CHECK ((status IN ('pending', 'delivered', 'failed', 'dead')))
);

CREATE TABLE "webhook_endpoints" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "secret_encrypted" TEXT NOT NULL,
  "events" TEXT NOT NULL,
  "enabled" INTEGER DEFAULT 1 NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY (id),
  CONSTRAINT "webhook_endpoints_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "webhook_endpoints_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "webhook_endpoints_events_check" CHECK ((json_array_length(events) > 0))
);

CREATE TABLE "weekly_value_reports" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "week_start" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "weekly_value_reports_organization_id_week_start_key" UNIQUE (organization_id, week_start),
  CONSTRAINT "weekly_value_reports_pkey" PRIMARY KEY (id),
  CONSTRAINT "weekly_value_reports_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE TABLE "zus_contributions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "year" INTEGER NOT NULL,
  "base_minor" INTEGER DEFAULT 0 NOT NULL,
  "pension_contribution_minor" INTEGER DEFAULT 0 NOT NULL,
  "estimated" INTEGER DEFAULT 0 NOT NULL,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "document_id" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "zus_contributions_organization_id_year_source_key" UNIQUE (organization_id, year, source),
  CONSTRAINT "zus_contributions_pkey" PRIMARY KEY (id),
  CONSTRAINT "zus_contributions_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "zus_contributions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "zus_contributions_source_check" CHECK ((source IN ('manual', 'document', 'pit11', 'payroll'))),
  CONSTRAINT "zus_contributions_year_check" CHECK (((year >= 1999) AND (year <= 2100)))
);

CREATE TABLE "zus_decisions" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT DEFAULT 'other' NOT NULL,
  "reference" TEXT,
  "decision_date" TEXT,
  "delivery_date" TEXT,
  "delivery_confirmed" INTEGER DEFAULT 0 NOT NULL,
  "appeal_deadline" TEXT,
  "analysis" TEXT,
  "document_id" TEXT,
  "case_id" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "zus_decisions_pkey" PRIMARY KEY (id),
  CONSTRAINT "zus_decisions_case_id_fkey" FOREIGN KEY (case_id, organization_id) REFERENCES cases(id, organization_id),
  CONSTRAINT "zus_decisions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "zus_decisions_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "zus_decisions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "zus_decisions_kind_check" CHECK ((kind IN ('pension', 'disability', 'allowance', 'recalculation', 'refusal', 'other')))
);

CREATE TABLE "zus_estimates" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "input" TEXT NOT NULL,
  "result" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "zus_estimates_pkey" PRIMARY KEY (id),
  CONSTRAINT "zus_estimates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "zus_estimates_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id)
);

CREATE TABLE "zus_periods" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "start_date" TEXT NOT NULL,
  "end_date" TEXT,
  "payer_name" TEXT,
  "document_id" TEXT,
  "source" TEXT DEFAULT 'manual' NOT NULL,
  "note" TEXT,
  "created_by" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "zus_periods_pkey" PRIMARY KEY (id),
  CONSTRAINT "zus_periods_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT "zus_periods_document_id_fkey" FOREIGN KEY (document_id, organization_id) REFERENCES documents(id, organization_id),
  CONSTRAINT "zus_periods_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "zus_periods_check" CHECK (((end_date IS NULL) OR (end_date >= start_date))),
  CONSTRAINT "zus_periods_kind_check" CHECK ((kind IN ('employment', 'self_employment', 'mandate', 'unemployment', 'childcare', 'education', 'military', 'other_contributory', 'non_contributory', 'gap'))),
  CONSTRAINT "zus_periods_source_check" CHECK ((source IN ('manual', 'document', 'pit11', 'payroll')))
);

CREATE TABLE "zus_profiles" (
  "id" TEXT DEFAULT (lower(printf('%s-%s-4%s-%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2), hex(randomblob(6))))) NOT NULL,
  "organization_id" TEXT NOT NULL,
  "sex" TEXT,
  "birth_date" TEXT,
  "account_capital_minor" INTEGER DEFAULT 0 NOT NULL,
  "initial_capital_minor" INTEGER DEFAULT 0 NOT NULL,
  "subaccount_minor" INTEGER DEFAULT 0 NOT NULL,
  "capital_as_of" TEXT,
  "capital_source" TEXT,
  "created_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  "updated_at" TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT "zus_profiles_organization_id_key" UNIQUE (organization_id),
  CONSTRAINT "zus_profiles_pkey" PRIMARY KEY (id),
  CONSTRAINT "zus_profiles_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT "zus_profiles_sex_check" CHECK ((sex IN ('female', 'male')))
);

CREATE INDEX "agent_experiences_organization_agent_idx" ON agent_experiences (organization_id, agent_id, created_at DESC);
CREATE INDEX "agent_experiences_organization_kind_idx" ON agent_experiences (organization_id, kind, outcome);
CREATE UNIQUE INDEX "agent_findings_open_dedupe_unique" ON agent_findings (organization_id, dedupe_key) WHERE (status IN ('open', 'acknowledged'));
CREATE INDEX "agent_findings_org_sev_idx" ON agent_findings (organization_id, status, severity, created_at DESC);
CREATE INDEX "agent_findings_organization_status_idx" ON agent_findings (organization_id, status, created_at DESC);
CREATE UNIQUE INDEX "agent_runs_id_org_unique" ON agent_runs (id, organization_id);
CREATE INDEX "agent_runs_organization_started_idx" ON agent_runs (organization_id, started_at DESC);
CREATE INDEX "ai_budget_reservations_active_idx" ON ai_budget_reservations (organization_id, status, expires_at);
CREATE UNIQUE INDEX "ai_model_policy_active_idx" ON ai_model_policy_approvals (provider, lower(model_id), sensitivity) WHERE (revoked_at IS NULL);
CREATE INDEX "ai_model_policy_lookup_idx" ON ai_model_policy_approvals (provider, lower(model_id)) WHERE (revoked_at IS NULL);
CREATE INDEX "ai_usage_organization_created_idx" ON ai_usage (organization_id, created_at DESC);
CREATE INDEX "alert_events_created_idx" ON alert_events (created_at DESC);
CREATE INDEX "alert_events_dedupe_idx" ON alert_events (dedupe_key, created_at DESC);
CREATE INDEX "annual_tax_adjustments_org_idx" ON annual_tax_adjustments (organization_id, form, tax_year);
CREATE UNIQUE INDEX "annual_tax_returns_id_org_unique" ON annual_tax_returns (id, organization_id);
CREATE INDEX "annual_tax_returns_org_idx" ON annual_tax_returns (organization_id, tax_year DESC, form, version DESC);
CREATE INDEX "api_idempotency_created_idx" ON api_idempotency (created_at);
CREATE UNIQUE INDEX "api_keys_id_org_unique" ON api_keys (id, organization_id);
CREATE INDEX "api_keys_org_idx" ON api_keys (organization_id, created_at DESC);
CREATE INDEX "auth_audit_events_organization_idx" ON auth_audit_events (organization_id, created_at DESC) WHERE (organization_id IS NOT NULL);
CREATE INDEX "auth_audit_events_user_idx" ON auth_audit_events (user_id, created_at DESC);
CREATE INDEX "auth_tokens_lookup_idx" ON auth_tokens (purpose, email, created_at DESC);
CREATE INDEX "auth_tokens_organization_idx" ON auth_tokens (organization_id, purpose, expires_at) WHERE (organization_id IS NOT NULL);
CREATE INDEX "auth_tokens_user_idx" ON auth_tokens (user_id, purpose, created_at DESC) WHERE (user_id IS NOT NULL);
CREATE INDEX "automation_takeovers_user_idx" ON automation_takeovers (created_by, created_at DESC);
CREATE INDEX "backup_runs_started_idx" ON backup_runs (started_at DESC);
CREATE INDEX "backup_runs_status_finished_idx" ON backup_runs (status, finished_at DESC);
CREATE UNIQUE INDEX "bank_accounts_id_org_unique" ON bank_accounts (id, organization_id);
CREATE UNIQUE INDEX "bank_accounts_organization_iban_unique" ON bank_accounts (organization_id, iban_hash) WHERE (iban_hash IS NOT NULL);
CREATE INDEX "bank_accounts_organization_idx" ON bank_accounts (organization_id, created_at);
CREATE INDEX "bank_category_corrections_org_idx" ON bank_category_corrections (organization_id, created_at DESC);
CREATE UNIQUE INDEX "bank_category_rules_id_org_unique" ON bank_category_rules (id, organization_id);
CREATE INDEX "bank_category_rules_org_idx" ON bank_category_rules (organization_id, status);
CREATE INDEX "bank_connections_due_sync_idx" ON bank_connections (status, next_sync_at) WHERE (status = 'active');
CREATE UNIQUE INDEX "bank_connections_id_org_unique" ON bank_connections (id, organization_id);
CREATE INDEX "bank_connections_organization_idx" ON bank_connections (organization_id, created_at DESC);
CREATE INDEX "bank_sync_runs_connection_idx" ON bank_sync_runs (connection_id, started_at DESC);
CREATE UNIQUE INDEX "bank_transactions_account_cross_source_unique" ON bank_transactions (account_id, cross_source_hash) WHERE (cross_source_hash IS NOT NULL);
CREATE INDEX "bank_transactions_account_date_idx" ON bank_transactions (account_id, booking_date DESC);
CREATE UNIQUE INDEX "bank_transactions_account_dedupe_unique" ON bank_transactions (account_id, dedupe_hash);
CREATE UNIQUE INDEX "bank_transactions_id_org_unique" ON bank_transactions (id, organization_id);
CREATE INDEX "bank_transactions_organization_category_idx" ON bank_transactions (organization_id, category);
CREATE INDEX "bank_transactions_organization_date_idx" ON bank_transactions (organization_id, booking_date DESC);
CREATE INDEX "base_stock_conflicts_org_idx" ON base_stock_conflicts (organization_id, status, created_at DESC);
CREATE INDEX "base_sync_runs_org_idx" ON base_sync_runs (organization_id, created_at DESC);
CREATE INDEX "billing_dispute_steps_dispute_idx" ON billing_dispute_steps (dispute_id, sort_order);
CREATE INDEX "billing_disputes_status_idx" ON billing_disputes (internal_status, evidence_due_date);
CREATE INDEX "billing_events_organization_idx" ON billing_events (organization_id, processed_at DESC) WHERE (organization_id IS NOT NULL);
CREATE INDEX "billing_invoices_organization_idx" ON billing_invoices (organization_id, created_at DESC);
CREATE INDEX "briefings_organization_date_idx" ON briefings (organization_id, briefing_date DESC);
CREATE INDEX "budget_account_mappings_center_idx" ON budget_account_mappings (organization_id, cost_center_id, category);
CREATE INDEX "budget_actual_entries_center_idx" ON budget_actual_entries (organization_id, cost_center_id, category);
CREATE UNIQUE INDEX "budget_actual_entries_document_unique" ON budget_actual_entries (document_id) WHERE (document_id IS NOT NULL);
CREATE INDEX "budget_actual_entries_org_category_idx" ON budget_actual_entries (organization_id, category, entry_date DESC);
CREATE INDEX "budget_actual_entries_org_date_idx" ON budget_actual_entries (organization_id, entry_date DESC);
CREATE INDEX "budget_expense_checks_org_idx" ON budget_expense_checks (organization_id, budget_id, created_at DESC);
CREATE INDEX "budget_lines_budget_idx" ON budget_lines (organization_id, budget_id, category, month);
CREATE INDEX "budget_lines_center_idx" ON budget_lines (organization_id, cost_center_id, category);
CREATE INDEX "budgets_org_year_idx" ON budgets (organization_id, fiscal_year, status);
CREATE INDEX "business_trips_org_idx" ON business_trips (organization_id, starts_at DESC);
CREATE INDEX "case_alerts_org_idx" ON case_alerts (organization_id, status, scheduled_for);
CREATE INDEX "case_checklist_case_idx" ON case_checklist_items (case_id, sort_order);
CREATE INDEX "case_deadlines_case_idx" ON case_deadlines (case_id, due_date);
CREATE UNIQUE INDEX "case_deadlines_id_org_unique" ON case_deadlines (id, organization_id);
CREATE INDEX "case_deadlines_org_due_idx" ON case_deadlines (organization_id, status, due_date);
CREATE INDEX "case_documents_org_idx" ON case_documents (organization_id, case_id);
CREATE INDEX "case_events_case_idx" ON case_events (case_id, created_at);
CREATE INDEX "case_steps_case_idx" ON case_steps (case_id, sort_order, created_at);
CREATE UNIQUE INDEX "cases_id_org_unique" ON cases (id, organization_id);
CREATE INDEX "cases_org_status_idx" ON cases (organization_id, status, updated_at DESC);
CREATE INDEX "cases_procedure_idx" ON cases (organization_id, procedure_id);
CREATE INDEX "chase_reply_templates_user_idx" ON chase_reply_templates (user_id, created_at DESC);
CREATE INDEX "chat_conversations_user_idx" ON chat_conversations (organization_id, user_id, updated_at DESC);
CREATE INDEX "chat_messages_conversation_idx" ON chat_messages (conversation_id, created_at);
CREATE UNIQUE INDEX "collection_cases_id_org_unique" ON collection_cases (id, organization_id);
CREATE INDEX "collection_cases_org_status_idx" ON collection_cases (organization_id, status);
CREATE INDEX "collection_charges_case_idx" ON collection_charges (organization_id, case_id, status);
CREATE UNIQUE INDEX "collection_charges_compensation_uq" ON collection_charges (organization_id, sales_invoice_id) WHERE ((kind = 'compensation') AND (status <> 'cancelled'));
CREATE INDEX "collection_payments_case_idx" ON collection_payments (organization_id, case_id, paid_on);
CREATE INDEX "collection_promises_case_idx" ON collection_promises (organization_id, case_id, status);
CREATE INDEX "collection_reminders_due_idx" ON collection_reminders (organization_id, status, scheduled_for);
CREATE UNIQUE INDEX "collection_sequences_counterparty_uq" ON collection_sequences (organization_id, counterparty_id) WHERE (counterparty_id IS NOT NULL);
CREATE UNIQUE INDEX "collection_sequences_org_default_uq" ON collection_sequences (organization_id) WHERE (counterparty_id IS NULL);
CREATE INDEX "command_proposals_org_idx" ON command_proposals (organization_id, status, created_at DESC);
CREATE UNIQUE INDEX "command_tasks_id_org_unique" ON command_tasks (id, organization_id);
CREATE INDEX "command_tasks_org_idx" ON command_tasks (organization_id, status, due_date);
CREATE INDEX "company_formations_org_idx" ON company_formations (organization_id, created_at DESC);
CREATE INDEX "consent_records_user_idx" ON consent_records (user_id, document_kind, created_at DESC);
CREATE UNIQUE INDEX "contract_obligations_org_dedupe_unique" ON contract_obligations (organization_id, dedupe_key);
CREATE INDEX "contract_obligations_org_due_idx" ON contract_obligations (organization_id, status, due_date);
CREATE INDEX "contract_risks_org_idx" ON contract_risks (organization_id, contract_id, level);
CREATE INDEX "contracts_expiry_idx" ON contracts (organization_id, status, end_date);
CREATE UNIQUE INDEX "contracts_id_org_unique" ON contracts (id, organization_id);
CREATE INDEX "contracts_org_counterparty_idx" ON contracts (organization_id, counterparty_id);
CREATE INDEX "contracts_org_status_idx" ON contracts (organization_id, status, end_date);
CREATE INDEX "cookie_consent_records_user_idx" ON cookie_consent_records (user_id, created_at DESC);
CREATE INDEX "core_brain_calls_org_idx" ON core_brain_calls (organization_id, created_at DESC);
CREATE INDEX "core_brain_proposals_org_idx" ON core_brain_proposals (organization_id, status, created_at DESC);
CREATE INDEX "core_brain_tasks_case_idx" ON core_brain_tasks (case_id) WHERE (case_id IS NOT NULL);
CREATE INDEX "core_brain_tasks_org_idx" ON core_brain_tasks (organization_id, status, created_at DESC);
CREATE INDEX "cost_centers_org_idx" ON cost_centers (organization_id, is_active, kind);
CREATE UNIQUE INDEX "counterparties_id_org_unique" ON counterparties (id, organization_id);
CREATE INDEX "counterparties_org_idx" ON counterparties (organization_id, kind, name) WHERE (merged_into_id IS NULL);
CREATE UNIQUE INDEX "counterparties_org_nip_uq" ON counterparties (organization_id, nip) WHERE ((nip IS NOT NULL) AND (merged_into_id IS NULL));
CREATE UNIQUE INDEX "counterparties_org_vat_eu_uq" ON counterparties (organization_id, vat_eu) WHERE ((vat_eu IS NOT NULL) AND (merged_into_id IS NULL));
CREATE INDEX "counterparty_bank_accounts_idx" ON counterparty_bank_accounts (organization_id, counterparty_id);
CREATE INDEX "counterparty_change_alerts_org_idx" ON counterparty_change_alerts (organization_id, status, created_at DESC);
CREATE INDEX "counterparty_contacts_idx" ON counterparty_contacts (organization_id, counterparty_id);
CREATE INDEX "counterparty_registry_fetches_cp_idx" ON counterparty_registry_fetches (organization_id, counterparty_id, created_at DESC) WHERE (counterparty_id IS NOT NULL);
CREATE INDEX "counterparty_registry_fetches_idx" ON counterparty_registry_fetches (organization_id, nip, created_at DESC);
CREATE INDEX "counterparty_verifications_idx" ON counterparty_verifications (organization_id, counterparty_id, created_at DESC);
CREATE INDEX "counterparty_watches_org_idx" ON counterparty_watches (organization_id);
CREATE INDEX "crm_activities_counterparty_idx" ON crm_activities (organization_id, counterparty_id, created_at DESC);
CREATE INDEX "crm_activities_org_idx" ON crm_activities (organization_id, status, due_at);
CREATE UNIQUE INDEX "crm_opportunities_id_org_unique" ON crm_opportunities (id, organization_id);
CREATE INDEX "crm_opportunities_org_idx" ON crm_opportunities (organization_id, stage, expected_close_date);
CREATE INDEX "data_export_jobs_organization_idx" ON data_export_jobs (organization_id, created_at DESC) WHERE (organization_id IS NOT NULL);
CREATE INDEX "data_export_jobs_status_idx" ON data_export_jobs (status, created_at);
CREATE INDEX "data_export_jobs_user_idx" ON data_export_jobs (user_id, created_at DESC) WHERE (user_id IS NOT NULL);
CREATE UNIQUE INDEX "decision_packages_open_dedupe_unique" ON decision_packages (organization_id, dedupe_key) WHERE (status = 'proposed');
CREATE INDEX "decision_packages_organization_status_idx" ON decision_packages (organization_id, status, created_at DESC);
CREATE INDEX "deletion_requests_due_idx" ON deletion_requests (status, scheduled_for);
CREATE UNIQUE INDEX "deletion_requests_pending_organization_unique" ON deletion_requests (organization_id) WHERE ((scope = 'organization') AND (status IN ('pending', 'processing')));
CREATE UNIQUE INDEX "deletion_requests_pending_user_unique" ON deletion_requests (user_id) WHERE ((scope = 'user') AND (status IN ('pending', 'processing')));
CREATE INDEX "depreciation_entries_organization_period_idx" ON depreciation_entries (organization_id, period, track);
CREATE INDEX "detection_events_org_idx" ON detection_events (organization_id, status, detected_at DESC);
CREATE INDEX "disability_certificates_employee_idx" ON employee_disability_certificates (employee_id, status);
CREATE UNIQUE INDEX "disability_certificates_id_org_unique" ON employee_disability_certificates (id, organization_id);
CREATE INDEX "disability_certificates_org_idx" ON employee_disability_certificates (organization_id, status, valid_to);
CREATE INDEX "document_extractions_organization_status_idx" ON document_extractions (organization_id, status, created_at);
CREATE UNIQUE INDEX "documents_id_org_unique" ON documents (id, organization_id);
CREATE UNIQUE INDEX "documents_organization_ksef_number_unique" ON documents (organization_id, ksef_number) WHERE (ksef_number IS NOT NULL);
CREATE INDEX "documents_organization_received_idx" ON documents (organization_id, received_at DESC);
CREATE INDEX "documents_organization_status_idx" ON documents (organization_id, status);
CREATE INDEX "donation_allocations_project_idx" ON donation_allocations (project_id);
CREATE UNIQUE INDEX "donations_id_org_unique" ON donations (id, organization_id);
CREATE INDEX "donations_organization_date_idx" ON donations (organization_id, donation_date DESC);
CREATE INDEX "employee_absences_org_idx" ON employee_absences (organization_id, start_date);
CREATE UNIQUE INDEX "employees_id_org_unique" ON employees (id, organization_id);
CREATE INDEX "employees_org_idx" ON employees (organization_id, status);
CREATE INDEX "employment_contracts_employee_idx" ON employment_contracts (employee_id);
CREATE UNIQUE INDEX "employment_contracts_id_org_unique" ON employment_contracts (id, organization_id);
CREATE INDEX "employment_contracts_org_idx" ON employment_contracts (organization_id, status, start_date);
CREATE INDEX "escalation_events_dedupe_idx" ON escalation_events (organization_id, dedupe_key, created_at DESC);
CREATE INDEX "escalation_events_org_idx" ON escalation_events (organization_id, created_at DESC);
CREATE INDEX "family_assets_org_idx" ON family_assets (organization_id, contribution_date);
CREATE UNIQUE INDEX "family_beneficiaries_id_org_unique" ON family_beneficiaries (id, organization_id);
CREATE INDEX "family_beneficiaries_org_idx" ON family_beneficiaries (organization_id, status);
CREATE INDEX "family_benefits_org_idx" ON family_benefits (organization_id, benefit_date DESC);
CREATE UNIQUE INDEX "financial_statements_id_org_unique" ON financial_statements (id, organization_id);
CREATE INDEX "financial_statements_org_idx" ON financial_statements (organization_id, fiscal_year DESC, version DESC);
CREATE INDEX "financing_redirect_clicks_org_idx" ON financing_redirect_clicks (organization_id, created_at DESC);
CREATE INDEX "fixed_asset_events_asset_idx" ON fixed_asset_events (organization_id, asset_id, event_date);
CREATE UNIQUE INDEX "fixed_asset_inventories_id_org_unique" ON fixed_asset_inventories (id, organization_id);
CREATE INDEX "fixed_asset_inventory_items_inventory_idx" ON fixed_asset_inventory_items (organization_id, inventory_id);
CREATE UNIQUE INDEX "fixed_assets_id_org_unique" ON fixed_assets (id, organization_id);
CREATE INDEX "fixed_assets_organization_status_idx" ON fixed_assets (organization_id, status, commissioned_date);
CREATE INDEX "fixed_assets_source_document_idx" ON fixed_assets (organization_id, source_document_id) WHERE (source_document_id IS NOT NULL);
CREATE INDEX "fuel_card_transactions_vehicle_idx" ON fuel_card_transactions (organization_id, vehicle_id, transacted_at);
CREATE INDEX "fx_differences_organization_idx" ON fx_differences (organization_id, created_at DESC);
CREATE INDEX "fx_rates_effective_idx" ON fx_rates (effective_date DESC);
CREATE INDEX "gdpr_breach_incidents_org_idx" ON gdpr_breach_incidents (organization_id, detected_at DESC);
CREATE UNIQUE INDEX "governance_bodies_id_org_unique" ON governance_bodies (id, organization_id);
CREATE INDEX "governance_bodies_org_idx" ON governance_bodies (organization_id, kind);
CREATE INDEX "governance_conflicts_org_idx" ON governance_conflicts (organization_id, status, declared_date DESC);
CREATE INDEX "governance_loans_org_idx" ON governance_shareholder_loans (organization_id, status, due_date);
CREATE UNIQUE INDEX "governance_meetings_id_org_unique" ON governance_meetings (id, organization_id);
CREATE INDEX "governance_meetings_org_idx" ON governance_meetings (organization_id, status, meeting_date DESC);
CREATE INDEX "governance_members_body_idx" ON governance_members (body_id, status);
CREATE INDEX "governance_members_org_idx" ON governance_members (organization_id, status, term_end);
CREATE INDEX "governance_members_term_idx" ON governance_members (organization_id, status, term_end);
CREATE INDEX "governance_obligations_org_idx" ON governance_obligations (organization_id, status, due_date);
CREATE UNIQUE INDEX "governance_resolutions_id_org_unique" ON governance_resolutions (id, organization_id);
CREATE INDEX "governance_resolutions_org_idx" ON governance_resolutions (organization_id, status, adopted_date DESC);
CREATE INDEX "governance_shareholders_org_idx" ON governance_shareholders (organization_id, status);
CREATE INDEX "governance_statute_org_idx" ON governance_statute_versions (organization_id, effective_from DESC);
CREATE INDEX "governance_volunteers_org_idx" ON governance_volunteers (organization_id, status, end_date);
CREATE INDEX "grant_application_items_app_idx" ON grant_application_items (application_id, sort);
CREATE UNIQUE INDEX "grant_applications_id_org_unique" ON grant_applications (id, organization_id);
CREATE INDEX "grant_applications_org_idx" ON grant_applications (organization_id, status, created_at DESC);
CREATE UNIQUE INDEX "grant_budget_lines_id_org_unique" ON grant_budget_lines (id, organization_id);
CREATE INDEX "grant_budget_lines_project_idx" ON grant_budget_lines (project_id, ordinal);
CREATE INDEX "grant_calls_org_deadline_idx" ON grant_calls (organization_id, status, deadline);
CREATE UNIQUE INDEX "grant_calls_org_external_unique" ON grant_calls (organization_id, source_id, external_ref) WHERE (external_ref IS NOT NULL);
CREATE INDEX "grant_deadlines_organization_due_idx" ON grant_deadlines (organization_id, status, due_date);
CREATE INDEX "grant_feed_candidates_org_idx" ON grant_feed_candidates (organization_id, status, fetched_at DESC);
CREATE UNIQUE INDEX "grant_feed_candidates_org_link_unique" ON grant_feed_candidates (organization_id, source_id, link);
CREATE INDEX "grant_feed_runs_org_idx" ON grant_feed_runs (organization_id, created_at DESC);
CREATE INDEX "grant_matches_org_score_idx" ON grant_matches (organization_id, score DESC);
CREATE UNIQUE INDEX "grant_projects_id_org_unique" ON grant_projects (id, organization_id);
CREATE INDEX "grant_projects_organization_idx" ON grant_projects (organization_id, status, period_end);
CREATE INDEX "grant_tranches_project_idx" ON grant_tranches (project_id, planned_date);
CREATE INDEX "household_bills_org_due_idx" ON household_bills (organization_id, active, next_due_date);
CREATE INDEX "household_budget_plans_org_month_idx" ON household_budget_plans (organization_id, month);
CREATE INDEX "household_category_rules_org_idx" ON household_category_rules (organization_id);
CREATE INDEX "household_debts_org_idx" ON household_debts (organization_id, status);
CREATE UNIQUE INDEX "household_entries_bank_transaction_unique" ON household_entries (bank_transaction_id) WHERE (bank_transaction_id IS NOT NULL);
CREATE INDEX "household_entries_org_category_idx" ON household_entries (organization_id, category, entry_date DESC);
CREATE INDEX "household_entries_org_date_idx" ON household_entries (organization_id, entry_date DESC);
CREATE INDEX "household_goals_org_idx" ON household_goals (organization_id, kind);
CREATE INDEX "household_subscriptions_org_renewal_idx" ON household_subscriptions (organization_id, status, next_renewal_date);
CREATE INDEX "hr_lifecycle_flows_org_idx" ON hr_lifecycle_flows (organization_id, created_at DESC);
CREATE INDEX "job_runs_job_started_idx" ON job_runs (job_id, created_at DESC);
CREATE INDEX "job_runs_status_idx" ON job_runs (status, created_at DESC);
CREATE UNIQUE INDEX "journal_entries_id_org_unique" ON journal_entries (id, organization_id);
CREATE INDEX "journal_entries_organization_period_idx" ON journal_entries (organization_id, period, created_at);
CREATE INDEX "journal_lines_organization_account_idx" ON journal_lines (organization_id, account_code);
CREATE INDEX "jpk_files_organization_period_idx" ON jpk_files (organization_id, period DESC, correction_no DESC);
CREATE UNIQUE INDEX "learning_parameters_active_unique" ON learning_parameters (organization_id, parameter_key) WHERE active;
CREATE INDEX "learning_proposals_org_idx" ON learning_proposals (organization_id, stage, created_at DESC);
CREATE UNIQUE INDEX "learning_rule_proposals_open_unique" ON learning_rule_proposals (organization_id, dedupe_key) WHERE (status = 'proposed');
CREATE INDEX "learning_rule_proposals_org_idx" ON learning_rule_proposals (organization_id, status, created_at DESC);
CREATE UNIQUE INDEX "legal_acts_id_org_unique" ON legal_acts (id, organization_id);
CREATE UNIQUE INDEX "legal_acts_org_dedupe_unique" ON legal_acts (organization_id, dedupe_key);
CREATE INDEX "legal_acts_org_entry_idx" ON legal_acts (organization_id, entry_into_force_date);
CREATE INDEX "legal_changes_effective_idx" ON legal_changes (effective_date);
CREATE UNIQUE INDEX "legal_changes_global_dedupe_unique" ON legal_changes (dedupe_key) WHERE (organization_id IS NULL);
CREATE UNIQUE INDEX "legal_changes_org_dedupe_unique" ON legal_changes (organization_id, dedupe_key) WHERE (organization_id IS NOT NULL);
CREATE UNIQUE INDEX "legal_documents_current_unique" ON legal_documents (kind) WHERE is_current;
CREATE UNIQUE INDEX "legal_holds_active_unique" ON legal_holds (organization_id, category) WHERE (status = 'active');
CREATE INDEX "legal_holds_organization_idx" ON legal_holds (organization_id, status, retain_until);
CREATE UNIQUE INDEX "legal_tasks_org_dedupe_unique" ON legal_tasks (organization_id, dedupe_key);
CREATE INDEX "legal_tasks_org_due_idx" ON legal_tasks (organization_id, status, due_date);
CREATE INDEX "lifecycle_artifacts_process_idx" ON lifecycle_artifacts (process_id, artifact_kind, created_at DESC);
CREATE INDEX "lifecycle_filings_process_idx" ON lifecycle_filings (process_id, status);
CREATE UNIQUE INDEX "lifecycle_processes_active_kind_idx" ON lifecycle_processes (organization_id, kind) WHERE (status = 'active');
CREATE INDEX "lifecycle_processes_org_idx" ON lifecycle_processes (organization_id, status, created_at DESC);
CREATE INDEX "lifecycle_stages_process_idx" ON lifecycle_stages (process_id, sort_order);
CREATE INDEX "mailbox_case_idx" ON mailbox_messages (case_id, created_at);
CREATE UNIQUE INDEX "mailbox_messages_id_org_unique" ON mailbox_messages (id, organization_id);
CREATE INDEX "mailbox_org_idx" ON mailbox_messages (organization_id, created_at DESC);
CREATE INDEX "mandate_usage_mandate_period_idx" ON mandate_usage (mandate_id, period, status);
CREATE UNIQUE INDEX "mandates_id_org_unique" ON mandates (id, organization_id);
CREATE INDEX "mandates_organization_status_idx" ON mandates (organization_id, status, created_at DESC);
CREATE INDEX "memberships_user_idx" ON memberships (user_id);
CREATE UNIQUE INDEX "memory_records_dedupe_idx" ON memory_records (organization_id, dedupe_hash) WHERE (status = 'active');
CREATE UNIQUE INDEX "memory_records_id_org_unique" ON memory_records (id, organization_id);
CREATE INDEX "memory_records_org_idx" ON memory_records (organization_id, status, importance DESC, created_at DESC);
CREATE UNIQUE INDEX "memory_records_seed_idx" ON memory_records (organization_id, seed_key) WHERE (seed_key IS NOT NULL);
CREATE INDEX "memory_records_topic_idx" ON memory_records (organization_id, lower(topic), status);
CREATE UNIQUE INDEX "mfa_recovery_codes_user_hash_unique" ON mfa_recovery_codes (user_id, code_hash);
CREATE INDEX "mfa_recovery_codes_user_idx" ON mfa_recovery_codes (user_id);
CREATE INDEX "mileage_entries_org_period_idx" ON mileage_entries (organization_id, vehicle_id, entry_date);
CREATE INDEX "month_close_packages_org_idx" ON month_close_packages (organization_id, period DESC);
CREATE INDEX "mutation_idempotency_claimed_idx" ON mutation_idempotency (claimed_at);
CREATE INDEX "ngo_dues_org_idx" ON ngo_dues (organization_id, period_year, member_name);
CREATE INDEX "notification_digests_user_idx" ON notification_digests (organization_id, user_id, digest_date DESC);
CREATE INDEX "notifications_dedupe_idx" ON notifications (organization_id, user_id, dedupe_key, created_at DESC);
CREATE UNIQUE INDEX "notifications_id_org_unique" ON notifications (id, organization_id);
CREATE INDEX "notifications_user_idx" ON notifications (organization_id, user_id, status, created_at DESC);
CREATE INDEX "office_document_requests_user_idx" ON office_document_requests (requested_by, status, period);
CREATE INDEX "offline_queue_items_user_idx" ON offline_queue_items (user_id, synced_at DESC);
CREATE INDEX "onboarding_imports_organization_idx" ON onboarding_imports (organization_id, created_at DESC);
CREATE INDEX "opening_balance_lines_set_idx" ON opening_balance_lines (set_id);
CREATE INDEX "opening_balance_sets_org_idx" ON opening_balance_sets (organization_id, created_at DESC);
CREATE INDEX "operator_schedules_due_idx" ON operator_schedules (next_run_at) WHERE enabled;
CREATE INDEX "operator_tasks_due_idx" ON operator_tasks (status, scheduled_for) WHERE (status = 'queued');
CREATE INDEX "operator_tasks_organization_created_idx" ON operator_tasks (organization_id, created_at DESC);
CREATE INDEX "operator_tasks_priority_idx" ON operator_tasks (status, priority DESC, scheduled_for) WHERE (status = 'queued');
CREATE UNIQUE INDEX "organizations_nip_unique" ON organizations (nip) WHERE (nip IS NOT NULL);
CREATE INDEX "oss_records_org_idx" ON oss_records (organization_id, quarter, country, treatment);
CREATE INDEX "ownership_transfers_email_idx" ON organization_ownership_transfers (to_email, status);
CREATE INDEX "ownership_transfers_org_idx" ON organization_ownership_transfers (organization_id, status, created_at DESC);
CREATE INDEX "payment_packages_org_recipient_idx" ON payment_packages (organization_id, status, lower(recipient_name), amount_minor);
CREATE INDEX "payment_packages_organization_status_idx" ON payment_packages (organization_id, status, created_at DESC);
CREATE INDEX "payroll_items_org_idx" ON payroll_items (organization_id, run_id);
CREATE UNIQUE INDEX "payroll_runs_id_org_unique" ON payroll_runs (id, organization_id);
CREATE UNIQUE INDEX "pcafe_operations_active_dedupe_unique" ON pcafe_operations (organization_id, dedupe_key) WHERE (status IN ('planned', 'checked', 'awaiting_approval', 'approved', 'executing', 'needs_reconciliation'));
CREATE UNIQUE INDEX "pcafe_operations_id_org_unique" ON pcafe_operations (id, organization_id);
CREATE INDEX "pcafe_operations_mandate_idx" ON pcafe_operations (mandate_id, created_at DESC);
CREATE INDEX "pcafe_operations_mandate_status_idx" ON pcafe_operations (mandate_id, status, created_at DESC);
CREATE INDEX "pcafe_operations_organization_status_idx" ON pcafe_operations (organization_id, status, created_at DESC);
CREATE INDEX "personal_income_sources_return_idx" ON personal_income_sources (return_id, created_at);
CREATE INDEX "personal_reliefs_return_idx" ON personal_reliefs (return_id, created_at);
CREATE UNIQUE INDEX "personal_tax_returns_id_org_unique" ON personal_tax_returns (id, organization_id);
CREATE INDEX "personal_tax_returns_org_idx" ON personal_tax_returns (organization_id, tax_year DESC, form);
CREATE INDEX "pfron_packages_org_idx" ON pfron_packages (organization_id, period, status);
CREATE INDEX "pfron_subsidy_calc_org_idx" ON pfron_subsidy_calculations (organization_id, period);
CREATE INDEX "platform_announcements_active_idx" ON platform_announcements (active, starts_at DESC) WHERE active;
CREATE INDEX "platform_audit_log_created_idx" ON platform_audit_log (created_at DESC);
CREATE INDEX "platform_audit_log_target_idx" ON platform_audit_log (target_type, target_id, created_at DESC);
CREATE UNIQUE INDEX "posting_proposals_active_source_unique" ON posting_proposals (organization_id, source_key) WHERE (status IN ('proposed', 'approved', 'posted'));
CREATE UNIQUE INDEX "posting_proposals_id_org_unique" ON posting_proposals (id, organization_id);
CREATE INDEX "posting_proposals_organization_period_idx" ON posting_proposals (organization_id, period, status);
CREATE INDEX "posting_proposals_organization_status_idx" ON posting_proposals (organization_id, status, created_at DESC);
CREATE INDEX "powers_of_attorney_org_idx" ON powers_of_attorney (organization_id, status, valid_to);
CREATE INDEX "price_list_items_product_idx" ON price_list_items (organization_id, product_id);
CREATE UNIQUE INDEX "price_lists_id_org_unique" ON price_lists (id, organization_id);
CREATE INDEX "price_lists_org_idx" ON price_lists (organization_id, active, name);
CREATE INDEX "privacy_requests_status_idx" ON privacy_requests (status, due_at);
CREATE INDEX "privacy_requests_user_idx" ON privacy_requests (user_id, created_at DESC);
CREATE UNIQUE INDEX "products_id_org_unique" ON products (id, organization_id);
CREATE INDEX "products_org_idx" ON products (organization_id, active, name);
CREATE INDEX "project_cost_allocations_document_idx" ON project_cost_allocations (document_id) WHERE (document_id IS NOT NULL);
CREATE INDEX "project_cost_allocations_organization_idx" ON project_cost_allocations (organization_id, created_at DESC);
CREATE INDEX "project_cost_allocations_project_idx" ON project_cost_allocations (project_id, eligibility_status, cost_date);
CREATE INDEX "project_costs_project_idx" ON project_costs (organization_id, project_id, kind, entry_date DESC);
CREATE INDEX "project_milestones_project_idx" ON project_milestones (organization_id, project_id, due_date);
CREATE INDEX "project_rates_project_idx" ON project_rates (organization_id, project_id);
CREATE INDEX "project_tasks_assignee_idx" ON project_tasks (organization_id, assignee_employee_id, status);
CREATE INDEX "project_tasks_project_idx" ON project_tasks (organization_id, project_id, status, due_date);
CREATE INDEX "projects_counterparty_idx" ON projects (organization_id, counterparty_id);
CREATE INDEX "projects_org_status_idx" ON projects (organization_id, status, start_date DESC);
CREATE INDEX "purchase_invoice_data_corrected_idx" ON purchase_invoice_data (organization_id, seller_nip, corrected_invoice_number);
CREATE INDEX "purchase_invoice_data_org_due_idx" ON purchase_invoice_data (organization_id, payment_due_date) WHERE (payment_due_date IS NOT NULL);
CREATE INDEX "purchase_invoice_data_organization_issue_idx" ON purchase_invoice_data (organization_id, issue_date);
CREATE INDEX "purchase_invoice_data_organization_status_idx" ON purchase_invoice_data (organization_id, extraction_status);
CREATE INDEX "purchase_invoice_data_review_idx" ON purchase_invoice_data (organization_id, review_status, document_type);
CREATE INDEX "push_subscriptions_user_idx" ON push_subscriptions (user_id);
CREATE INDEX "rate_limit_windows_expires_idx" ON rate_limit_windows (expires_at);
CREATE INDEX "red_team_verifications_org_status_idx" ON red_team_verifications (organization_id, status, checked_at DESC);
CREATE INDEX "red_team_verifications_org_subject_idx" ON red_team_verifications (organization_id, subject_kind, subject_id, checked_at DESC);
CREATE INDEX "reports_organization_generated_idx" ON reports (organization_id, generated_at DESC);
CREATE INDEX "representation_snapshots_org_idx" ON representation_snapshots (organization_id, fetched_at DESC);
CREATE INDEX "reverification_runs_org_idx" ON reverification_runs (organization_id, period DESC);
CREATE INDEX "sales_invoice_advances_advance_idx" ON sales_invoice_advances (organization_id, advance_invoice_id);
CREATE INDEX "sales_invoices_correction_of_idx" ON sales_invoices (organization_id, correction_of_invoice_id);
CREATE INDEX "sales_invoices_correction_root_idx" ON sales_invoices (organization_id, correction_root_invoice_id, created_at);
CREATE INDEX "sales_invoices_counterparty_idx" ON sales_invoices (organization_id, counterparty_id) WHERE (counterparty_id IS NOT NULL);
CREATE UNIQUE INDEX "sales_invoices_id_org_unique" ON sales_invoices (id, organization_id);
CREATE UNIQUE INDEX "sales_invoices_numbering_unique" ON sales_invoices (organization_id, issue_year, document_type, sequence) WHERE (sequence IS NOT NULL);
CREATE INDEX "sales_invoices_order_idx" ON sales_invoices (organization_id, order_id, created_at);
CREATE INDEX "sales_invoices_organization_created_idx" ON sales_invoices (organization_id, created_at DESC);
CREATE INDEX "sales_invoices_organization_status_idx" ON sales_invoices (organization_id, status);
CREATE INDEX "sales_invoices_vat_settlement_idx" ON sales_invoices (organization_id, vat_settlement_date);
CREATE INDEX "sales_offer_lines_offer_idx" ON sales_offer_lines (organization_id, offer_id, ordinal);
CREATE UNIQUE INDEX "sales_offers_id_org_unique" ON sales_offers (id, organization_id);
CREATE INDEX "sales_offers_org_idx" ON sales_offers (organization_id, status, valid_until);
CREATE UNIQUE INDEX "sales_offers_token_idx" ON sales_offers (token_hash) WHERE (token_hash IS NOT NULL);
CREATE INDEX "sales_order_fulfillments_order_idx" ON sales_order_fulfillments (organization_id, order_id, created_at);
CREATE UNIQUE INDEX "sales_order_lines_id_org_unique" ON sales_order_lines (id, organization_id);
CREATE INDEX "sales_order_lines_order_idx" ON sales_order_lines (organization_id, order_id, ordinal);
CREATE INDEX "sales_orders_backlog_idx" ON sales_orders (organization_id, status, expected_delivery_date);
CREATE UNIQUE INDEX "sales_orders_id_org_unique" ON sales_orders (id, organization_id);
CREATE INDEX "sales_orders_offer_idx" ON sales_orders (organization_id, offer_id) WHERE (offer_id IS NOT NULL);
CREATE INDEX "sales_orders_org_idx" ON sales_orders (organization_id, status, created_at DESC);
CREATE INDEX "send_operations_org_idx" ON send_operations (organization_id, created_at DESC);
CREATE INDEX "sessions_expires_idx" ON sessions (expires_at);
CREATE INDEX "sessions_user_idx" ON sessions (user_id);
CREATE UNIQUE INDEX "shop_connections_id_org_unique" ON shop_connections (id, organization_id);
CREATE INDEX "shop_connections_org_idx" ON shop_connections (organization_id, platform, status);
CREATE INDEX "shop_order_lines_order_idx" ON shop_order_lines (organization_id, order_id, ordinal);
CREATE UNIQUE INDEX "shop_orders_id_org_unique" ON shop_orders (id, organization_id);
CREATE INDEX "shop_orders_org_idx" ON shop_orders (organization_id, ordered_at DESC, created_at DESC);
CREATE INDEX "shop_orders_status_idx" ON shop_orders (organization_id, status, automation_status);
CREATE INDEX "shop_product_mappings_org_idx" ON shop_product_mappings (organization_id, connection_id, product_id);
CREATE INDEX "shop_sync_events_org_idx" ON shop_sync_events (organization_id, created_at DESC);
CREATE UNIQUE INDEX "sign_envelopes_id_org_unique" ON sign_envelopes (id, organization_id);
CREATE INDEX "sign_envelopes_org_contract_idx" ON sign_envelopes (organization_id, contract_id, created_at DESC);
CREATE INDEX "sign_envelopes_org_status_idx" ON sign_envelopes (organization_id, status, created_at DESC);
CREATE INDEX "sign_webhook_events_envelope_idx" ON sign_webhook_events (envelope_id, created_at DESC);
CREATE INDEX "sms_messages_org_created_idx" ON sms_messages (organization_id, created_at DESC);
CREATE UNIQUE INDEX "sms_messages_org_idempotency_unique" ON sms_messages (organization_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX "sms_messages_org_user_idx" ON sms_messages (organization_id, user_id, created_at DESC);
CREATE INDEX "statement_year_closings_org_idx" ON statement_year_closings (organization_id, fiscal_year DESC);
CREATE INDEX "stock_layers_fifo_idx" ON stock_layers (organization_id, warehouse_id, product_id, received_on, created_at) WHERE (quantity_remaining_milli > 0);
CREATE UNIQUE INDEX "stock_movements_id_org_unique" ON stock_movements (id, organization_id);
CREATE INDEX "stock_movements_org_idx" ON stock_movements (organization_id, occurred_on DESC, created_at DESC);
CREATE INDEX "stock_movements_product_idx" ON stock_movements (organization_id, warehouse_id, product_id, occurred_on);
CREATE INDEX "stock_movements_source_idx" ON stock_movements (organization_id, source_type, source_id);
CREATE INDEX "stock_reservations_order_idx" ON stock_reservations (organization_id, order_id, status);
CREATE INDEX "stock_reservations_product_idx" ON stock_reservations (organization_id, warehouse_id, product_id, status);
CREATE INDEX "stock_sync_queue_org_idx" ON stock_sync_queue (organization_id, status, created_at);
CREATE INDEX "subscriptions_status_idx" ON subscriptions (status);
CREATE INDEX "tax_losses_org_idx" ON tax_losses (organization_id, loss_year);
CREATE INDEX "tax_obligations_organization_due_idx" ON tax_obligations (organization_id, due_date);
CREATE INDEX "tax_obligations_organization_status_idx" ON tax_obligations (organization_id, status, due_date);
CREATE INDEX "team_show_links_org_idx" ON team_show_links (organization_id, created_at DESC);
CREATE INDEX "time_entries_employee_idx" ON time_entries (organization_id, employee_id, entry_date DESC);
CREATE INDEX "time_entries_invoice_idx" ON time_entries (organization_id, invoice_id) WHERE (invoice_id IS NOT NULL);
CREATE INDEX "time_entries_project_idx" ON time_entries (organization_id, project_id, entry_date DESC);
CREATE INDEX "time_entries_status_idx" ON time_entries (organization_id, status, billable);
CREATE UNIQUE INDEX "transaction_matches_document_unique" ON transaction_matches (transaction_id, document_id) WHERE (document_id IS NOT NULL);
CREATE INDEX "transaction_matches_organization_status_idx" ON transaction_matches (organization_id, status, score DESC);
CREATE UNIQUE INDEX "transaction_matches_sales_unique" ON transaction_matches (transaction_id, sales_invoice_id) WHERE (sales_invoice_id IS NOT NULL);
CREATE INDEX "trip_costs_trip_idx" ON trip_costs (trip_id, cost_date);
CREATE UNIQUE INDEX "tuning_proposals_id_org_unique" ON tuning_proposals (id, organization_id);
CREATE UNIQUE INDEX "tuning_proposals_open_unique" ON tuning_proposals (organization_id, parameter_key) WHERE (status = 'proposed');
CREATE INDEX "tuning_proposals_organization_status_idx" ON tuning_proposals (organization_id, status, created_at DESC);
CREATE INDEX "twin_snapshots_organization_taken_idx" ON twin_snapshots (organization_id, taken_at DESC);
CREATE UNIQUE INDEX "user_letter_templates_id_org_unique" ON user_letter_templates (id, organization_id);
CREATE INDEX "user_letter_templates_org_idx" ON user_letter_templates (organization_id, updated_at DESC);
CREATE INDEX "vehicle_costs_org_vehicle_idx" ON vehicle_costs (organization_id, vehicle_id, assignment_status);
CREATE INDEX "vehicles_org_idx" ON vehicles (organization_id, status);
CREATE INDEX "warehouse_import_batches_org_idx" ON warehouse_import_batches (organization_id, created_at DESC);
CREATE UNIQUE INDEX "warehouses_id_org_unique" ON warehouses (id, organization_id);
CREATE INDEX "warehouses_org_idx" ON warehouses (organization_id, is_default DESC, code);
CREATE INDEX "webhook_deliveries_due_idx" ON webhook_deliveries (status, next_attempt_at);
CREATE INDEX "webhook_deliveries_org_idx" ON webhook_deliveries (organization_id, created_at DESC);
CREATE UNIQUE INDEX "webhook_endpoints_id_org_unique" ON webhook_endpoints (id, organization_id);
CREATE INDEX "webhook_endpoints_org_idx" ON webhook_endpoints (organization_id, enabled);
CREATE INDEX "zus_contributions_org_idx" ON zus_contributions (organization_id, year);
CREATE INDEX "zus_decisions_org_idx" ON zus_decisions (organization_id, created_at DESC);
CREATE INDEX "zus_estimates_org_idx" ON zus_estimates (organization_id, created_at DESC);
CREATE INDEX "zus_periods_org_idx" ON zus_periods (organization_id, start_date);
