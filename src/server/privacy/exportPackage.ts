import { createHash } from "node:crypto";
import type { Pool } from "pg";
import {
  createZip,
  scrubForExport,
  toCsv,
  type ZipEntry,
} from "../../domain/privacy.ts";
import { getDocumentStorage } from "../documents/storage.ts";
import { d1BackendSelected } from "../db.ts";

/**
 * GDPR export package builder (P0-9). JSON per area + CSV registers +
 * document files with an Evidence ID manifest + README with checksums.
 * Queries select explicit columns and every value passes scrubForExport:
 * no password/token hashes, encrypted credentials, provider secrets,
 * hosted-invoice URLs or full IBANs (never stored) can leave in a ZIP.
 */

export interface ExportPackage {
  readonly zip: Buffer;
  readonly sha256: string;
  readonly manifest: Record<string, unknown>;
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

async function rows(
  pool: Pool,
  sql: string,
  params: unknown[],
): Promise<Record<string, unknown>[]> {
  const result = await pool.query(sql, params);
  return result.rows as Record<string, unknown>[];
}

function jsonEntry(name: string, value: unknown): ZipEntry {
  return {
    name,
    data: Buffer.from(
      `${JSON.stringify(scrubForExport(value), null, 2)}\n`,
      "utf8",
    ),
  };
}

function csvEntry(
  name: string,
  headers: readonly string[],
  data: readonly Record<string, unknown>[],
  keys: readonly string[],
): ZipEntry {
  return {
    name,
    data: Buffer.from(
      toCsv(headers, data.map((row) => keys.map((key) => row[key]))),
      "utf8",
    ),
  };
}

function safeFileName(name: string | null, fallback: string): string {
  const cleaned = (name ?? fallback)
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function readme(input: {
  scope: "organization" | "user";
  generatedAt: Date;
  entries: readonly { name: string; sha256: string; sizeBytes: number }[];
  missingFiles: readonly string[];
}): string {
  const lines = [
    "SALDO — eksport danych (RODO)",
    "=============================",
    "",
    `Zakres: ${input.scope === "organization" ? "organizacja" : "konto użytkownika"}`,
    `Wygenerowano: ${input.generatedAt.toISOString()}`,
    "",
    "Zawartość: JSON per obszar (data/*.json), rejestry CSV (csv/*.csv),",
    "pliki dokumentów (documents/) oraz manifest.json z sumami SHA-256.",
    "Kwoty są w groszach (minor units), chyba że pole mówi inaczej.",
    "",
    "Minimalizacja: pakiet nie zawiera haseł ani ich hashy, tokenów,",
    "kluczy API, zaszyfrowanych poświadczeń KSeF/banku, sekretów MFA,",
    "kodów odzyskiwania ani danych karty płatniczej. Pełne numery IBAN",
    "nie są przechowywane przez SALDO (wyłącznie forma maskowana), więc",
    "eksport zawiera wyłącznie formę maskowaną.",
    "",
  ];
  if (input.missingFiles.length > 0) {
    lines.push(
      "UWAGA: nie udało się odczytać z magazynu następujących dokumentów",
      "(metadane są w manifeście; skontaktuj się z obsługą SALDO):",
      ...input.missingFiles.map((item) => `- ${item}`),
      "",
    );
  }
  lines.push("Pliki i sumy kontrolne SHA-256:");
  for (const entry of input.entries) {
    lines.push(`- ${entry.name} (${entry.sizeBytes} B) ${entry.sha256}`);
  }
  lines.push("");
  return lines.join("\n");
}

function finishPackage(
  scope: "organization" | "user",
  entries: ZipEntry[],
  missingFiles: string[],
  counts: Record<string, number>,
): ExportPackage {
  const generatedAt = new Date();
  const manifestEntries = entries.map((entry) => ({
    name: entry.name,
    sizeBytes: entry.data.length,
    sha256: sha256(entry.data),
  }));
  const manifest = {
    format: "saldo-gdpr-export/1",
    scope,
    generatedAt: generatedAt.toISOString(),
    counts,
    missingFiles,
    files: manifestEntries,
  };
  const all: ZipEntry[] = [
    {
      name: "README.txt",
      data: Buffer.from(
        readme({ scope, generatedAt, entries: manifestEntries, missingFiles }),
        "utf8",
      ),
    },
    jsonEntry("manifest.json", manifest),
    ...entries,
  ];
  const zip = createZip(all, generatedAt);
  return { zip, sha256: sha256(zip), manifest };
}

/**
 * Podpisujący bez numerów telefonów — fragment SQL zależny od backendu:
 * PostgreSQL rozwija jsonb (jsonb_array_elements + operator -), D1 nie
 * ma tych operatorów, więc ta sama semantyka idzie przez json_each +
 * json_remove (port D1, docs/D1_PORT.md). Wybór zapada przy starcie
 * procesu (SALDO_DB_BACKEND / binding), jak cały wybór backendu w db.ts.
 */
const SIGNERS_AGGREGATE = d1BackendSelected()
  ? `json_group_array(json_remove(s.value, '$.phone')), '[]')
                    from json_each(signers) s`
  : `jsonb_agg(s - 'phone'), '[]'::jsonb)
                    from jsonb_array_elements(signers) s`;

const ORG_AREAS: readonly {
  file: string;
  sql: string;
}[] = [
  {
    file: "data/organization.json",
    sql: `select id, kind, tax_regime, legal_name, nip, address_line1, address_line2, base_currency, locale,
                 created_at, deletion_requested_at, deletion_scheduled_for
            from organizations where id = $1`,
  },
  {
    file: "data/members.json",
    sql: `select m.user_id, u.email, u.display_name, m.role, m.created_at,
                 m.invited_by, u.email_verified_at, u.mfa_enabled
            from memberships m join users u on u.id = m.user_id
           where m.organization_id = $1 order by m.created_at`,
  },
  {
    file: "data/documents.json",
    sql: `select id, evidence_id, kind, original_filename, mime_type, size_bytes,
                 status, sha256, source, uploaded_by, ksef_number, received_at
            from documents where organization_id = $1 order by received_at`,
  },
  {
    file: "data/sales-invoices.json",
    sql: `select id, number, issue_year, sequence, seller_name, seller_nip,
                 seller_address_line1, seller_address_line2, buyer_name,
                 buyer_nip, buyer_address_line1, buyer_address_line2,
                 issue_date, sale_date, payment_due_date, currency,
                 exemption_basis, net_minor, vat_minor, gross_minor, status, source, import_document_id,
                 ksef_number, ksef_status_code, ksef_status_description,
                 xml_document_id, upo_document_id, created_by, created_at, updated_at,
                 document_type, correction_of_invoice_id,
                 correction_root_invoice_id, correction_reason, correction_type,
                 correction_direction, correction_path, correction_before,
                 corrected_number, corrected_issue_date, corrected_ksef_number,
                 vat_settlement_date, buyer_confirmation_date
            from sales_invoices where organization_id = $1 order by created_at`,
  },
  {
    file: "data/sales-invoice-lines.json",
    sql: `select invoice_id, ordinal, name, unit, quantity_milli,
                 unit_net_minor, vat_rate, net_minor, vat_minor, gross_minor
            from sales_invoice_lines where organization_id = $1
           order by invoice_id, ordinal`,
  },
  {
    file: "data/purchase-invoices.json",
    sql: `select document_id, seller_name, seller_nip, buyer_name, buyer_nip,
                 invoice_number, issue_date, sale_date, currency, net_minor,
                 vat_minor, gross_minor, vat_breakdown, extraction_status,
                 extraction_error, parser_version, extracted_at,
                 document_type, correction_reason, correction_type,
                 corrected_invoice_number, corrected_issue_date,
                 corrected_ksef_number, original_document_id, review_status,
                 received_date, vat_settlement_date, reviewed_by, reviewed_at
            from purchase_invoice_data where organization_id = $1`,
  },
  {
    file: "data/document-extractions.json",
    sql: `select id, document_id, status, method, fields, issues,
                 duplicate_of_document_id, parser_version, confirmed_by,
                 confirmed_at, created_at, updated_at
            from document_extractions where organization_id = $1`,
  },
  {
    file: "data/accounts.json",
    sql: `select code, name, kind, is_system, is_active, created_at
            from accounts where organization_id = $1 order by code`,
  },
  {
    file: "data/accounting-periods.json",
    sql: `select period, closed_at, closed_by, created_at
            from accounting_periods where organization_id = $1 order by period`,
  },
  {
    file: "data/journal-entries.json",
    sql: `select id, period, description, currency, status, reverses_entry_id,
                 created_by, created_at, entry_date, source_type, source_id,
                 posted_at, reversed_by_entry_id
            from journal_entries where organization_id = $1 order by created_at`,
  },
  {
    file: "data/journal-lines.json",
    sql: `select entry_id, account_code, debit_minor, credit_minor
            from journal_lines where organization_id = $1`,
  },
  {
    file: "data/journal-evidence.json",
    sql: `select je.entry_id, je.document_id, d.evidence_id
            from journal_entry_evidence je
            join journal_entries e on e.id = je.entry_id
            join documents d on d.id = je.document_id
           where e.organization_id = $1`,
  },
  {
    file: "data/posting-proposals.json",
    sql: `select id, source_type, source_id, period, entry_date, description,
                 lines, justification, evidence, confidence, counterparty_key,
                 counterparty_label, cost_account_code, status, journal_entry_id,
                 decided_by, decided_at, rejection_reason, created_at, updated_at
            from posting_proposals where organization_id = $1 order by created_at`,
  },
  {
    file: "data/posting-rules.json",
    sql: `select counterparty_key, counterparty_label, cost_account_code,
                 created_by, created_at, updated_at
            from posting_rules where organization_id = $1`,
  },
  {
    file: "data/tax.json",
    sql: `select income_tax_form, ryczalt_rate_bps, vat_payer, vat_period,
                 income_tax_period, cit_small_taxpayer, zus_variant,
                 zus_sickness_insurance, zus_employer, business_start_date,
                 updated_by, created_at, updated_at
            from tax_settings where organization_id = $1`,
  },
  {
    file: "data/tax-obligations.json",
    sql: `select id, kind, period, period_start, period_end, statutory_due_date,
                 due_date, title, note, rule_id, status, estimated_amount_minor,
                 amount_complete, actual_amount_minor, completed_at, completed_by,
                 created_at, updated_at
            from tax_obligations where organization_id = $1 order by due_date`,
  },
  {
    file: "data/banking-connections.json",
    sql: `select id, provider, provider_name, status, consent_expires_at,
                 last_sync_at, last_error, created_by, created_at, updated_at
            from bank_connections where organization_id = $1`,
  },
  {
    file: "data/bank-accounts.json",
    sql: `select id, connection_id, iban_masked, name, nature, currency,
                 balance_minor, available_balance_minor, balance_updated_at,
                 created_at, updated_at
            from bank_accounts where organization_id = $1`,
  },
  {
    file: "data/bank-transactions.json",
    sql: `select id, account_id, booking_date, value_date, amount_minor,
                 currency, counterparty_name, counterparty_account_masked,
                 title, category, match_status, source, source_document_id,
                 created_at
            from bank_transactions where organization_id = $1
           order by booking_date, created_at`,
  },
  {
    file: "data/transaction-matches.json",
    sql: `select id, transaction_id, sales_invoice_id, document_id, score,
                 reasons, status, decided_by, decided_at, created_at
            from transaction_matches where organization_id = $1`,
  },
  {
    file: "data/ksef-connection.json",
    sql: `select nip, environment, status, last_verified_at, last_sync_at,
                 last_error, created_by, created_at, updated_at
            from ksef_connections where organization_id = $1`,
  },
  {
    file: "data/ai-usage.json",
    sql: `select id, actor_user_id, task_class, sensitivity, provider, model_id,
                 prompt_tokens, completion_tokens, cost_micro_usd, status,
                 latency_ms, error, created_at
            from ai_usage where organization_id = $1 order by created_at`,
  },
  {
    file: "data/twin-snapshots.json",
    sql: `select id, taken_at, health_score, payload, created_by
            from twin_snapshots where organization_id = $1 order by taken_at`,
  },
  {
    file: "data/agent-runs.json",
    sql: `select id, agent_id, trigger, status, findings_count,
                 new_findings_count, cost_micro_usd, error, started_at,
                 finished_at, created_by
            from agent_runs where organization_id = $1 order by started_at`,
  },
  {
    file: "data/agent-findings.json",
    sql: `select id, run_id, agent_id, type, severity, title, description,
                 evidence, recommendation, status, priority, priority_note,
                 experience_refs, ai_explanation, created_at, updated_at,
                 decided_by, decided_at
            from agent_findings where organization_id = $1 order by created_at`,
  },
  {
    file: "data/agent-experiences.json",
    sql: `select id, agent_id, kind, subject_key, problem, assumptions, action,
                 predicted, actual, outcome, effectiveness, cost_micro_usd,
                 source_refs, reliability, verification_status, version,
                 created_at, updated_at, verified_at
            from agent_experiences where organization_id = $1 order by created_at`,
  },
  {
    file: "data/briefings.json",
    sql: `select id, briefing_date, timezone, status, headline, content,
                 markdown, delivery_channel, delivery_error, generated_at,
                 delivered_at
            from briefings where organization_id = $1 order by briefing_date`,
  },
  {
    file: "data/reports.json",
    sql: `select id, kind, period_start, period_end, payload, generated_by,
                 generation_source, generated_at
            from reports where organization_id = $1 order by generated_at`,
  },
  {
    file: "data/decision-packages.json",
    sql: `select id, run_id, topic, problem, options, red_team, guardian,
                 ceo_recommendation, recommended_option_id, priorities,
                 conflicts, finding_ids, status, decision_reason, decided_by,
                 decided_at, created_at, updated_at
            from decision_packages where organization_id = $1 order by created_at`,
  },
  {
    file: "data/red-team-verifications.json",
    sql: `select id, subject_kind, subject_id, label, status, claimed_minor,
                 recalculated_minor, difference_minor, issues, evidence,
                 checked_by, checked_at
            from red_team_verifications where organization_id = $1
            order by checked_at`,
  },
  {
    file: "data/ngo-projects.json",
    sql: `select id, name, grantor, contract_number, period_start, period_end,
                 grant_amount_minor, own_contribution_required_minor,
                 own_contribution_required_bps, indirect_cost_limit_bps, status,
                 created_by, created_at, updated_at
            from grant_projects where organization_id = $1`,
  },
  {
    file: "data/grant-calls.json",
    sql: `select id, title, grantor, deadline, status, eligibility_notes,
                 regulation_url, max_amount_minor, created_by, created_at, updated_at
            from grant_calls where organization_id = $1`,
  },
  {
    file: "data/ngo-budget-lines.json",
    sql: `select id, project_id, category, name, limit_minor, is_indirect,
                 ordinal, created_at, updated_at
            from grant_budget_lines where organization_id = $1`,
  },
  {
    file: "data/ngo-tranches.json",
    sql: `select id, project_id, label, planned_date, planned_amount_minor,
                 received_date, received_amount_minor, transaction_id,
                 created_at, updated_at
            from grant_tranches where organization_id = $1`,
  },
  {
    file: "data/ngo-allocations.json",
    sql: `select id, project_id, budget_line_id, source_type, document_id,
                 journal_entry_id, transaction_id, allocated_minor,
                 funding_source, cost_date, description, declared_category,
                 eligibility_status, eligibility_reasons, eligibility_warnings,
                 created_by, created_at
            from project_cost_allocations where organization_id = $1`,
  },
  {
    file: "data/ngo-donations.json",
    sql: `select id, donor_name, anonymous, amount_minor, donation_date,
                 purpose, restricted, transaction_id, created_by, created_at,
                 updated_at
            from donations where organization_id = $1 order by donation_date`,
  },
  {
    file: "data/ngo-donation-allocations.json",
    sql: `select id, donation_id, project_id, amount_minor, created_by, created_at
            from donation_allocations where organization_id = $1`,
  },
  {
    file: "data/ngo-deadlines.json",
    sql: `select id, project_id, title, kind, due_date, status, completed_at,
                 completed_by, created_at, updated_at
            from grant_deadlines where organization_id = $1`,
  },
  {
    file: "data/billing-subscription.json",
    sql: `select plan_kind, plan_id, status, price_net_minor, price_gross_minor,
                 currency, current_period_start, current_period_end, trial_end,
                 cancel_at_period_end, canceled_at, past_due_since, created_at,
                 updated_at
            from subscriptions where organization_id = $1`,
  },
  {
    file: "data/billing-invoices.json",
    sql: `select number, status, currency, net_minor, vat_minor, gross_minor,
                 amount_paid_minor, period_start, period_end, issued_at,
                 paid_at, created_at, updated_at
            from billing_invoices where organization_id = $1 order by created_at`,
  },
  {
    file: "data/audit-events.json",
    sql: `select sequence, actor, action, subject, details, previous_hash, hash,
                 occurred_at
            from audit_events where organization_id = $1 order by sequence`,
  },
  {
    file: "data/legal-profile.json",
    sql: `select fiscal_year_end_month, opp_status, updated_by, created_at, updated_at
            from legal_profiles where organization_id = $1`,
  },
  {
    file: "data/legal-changes.json",
    sql: `select id, dedupe_key, title, description, legal_basis, source_name,
                 source_url, effective_date, applies_to, impact, origin,
                 created_by, created_at
            from legal_changes where organization_id = $1`,
  },
  {
    file: "data/operator-tasks.json",
    sql: `select id, kind, payload, status, scheduled_for, attempts,
                 max_attempts, result, error, steps, created_by_kind,
                 created_at, finished_at
            from operator_tasks where organization_id = $1 order by created_at`,
  },
  {
    file: "data/consents.json",
    sql: `select id, user_id, document_kind, document_version, granted, source,
                 created_at
            from consent_records where organization_id = $1 order by created_at`,
  },
  {
    file: "data/onboarding.json",
    sql: `select current_step, skipped, checklist_hidden_at,
                 welcome_email_status, welcome_email_at,
                 opening_balance_minor, opening_balance_date,
                 activation_completed_at, created_at, updated_at
            from onboarding_state where organization_id = $1`,
  },
  {
    file: "data/onboarding-imports.json",
    sql: `select id, kind, mode, document_id, original_filename, rows_total,
                 rows_imported, rows_skipped_duplicate, rows_error, mapping,
                 errors, created_by, created_at
            from onboarding_imports where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/autonomy-settings.json",
    sql: `select enabled, paused_until, pause_reason, updated_at
            from autonomy_settings where organization_id = $1`,
  },
  {
    file: "data/mandates.json",
    sql: `select id, name, actions, single_limit_minor, monthly_limit_minor,
                 counterparty_allow, counterparty_deny, window_json,
                 min_confidence, valid_from, valid_to, status,
                 suspend_reason, created_at, updated_at
            from mandates where organization_id = $1 order by created_at`,
  },
  {
    file: "data/pcafe-operations.json",
    sql: `select id, mandate_id, action, status, subject_type, subject_id,
                 amount_minor, counterparty_nip, counterparty_label,
                 confidence, plan, evidence, simulation, guardian, approval,
                 package_hash, result, evaluation, error, attempts,
                 created_by_kind, created_at, updated_at
            from pcafe_operations where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/payment-packages.json",
    sql: `select id, operation_id, recipient_name, recipient_nip,
                 iban_masked, amount_minor, currency, title, due_date,
                 status, decided_at, created_at, updated_at
            from payment_packages where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/jpk-files.json",
    sql: `select id, kind, period, declaration_period, structure_version,
                 correction_no, correction_reason, status, checksum,
                 document_id, upo_document_id, validation, declaration,
                 sales_count, purchase_count, output_vat_minor,
                 input_vat_minor, payable_minor, excess_minor,
                 submitted_at, created_at
            from jpk_files where organization_id = $1
           order by period, correction_no`,
  },
  {
    file: "data/fixed-assets.json",
    sql: `select id, inventory_number, name, asset_kind, kst_symbol,
                 commissioned_date, acquisition_date, initial_value_minor,
                 source_document_id, source_evidence_id, ot_document_id,
                 location, responsible_person, factory_new, passenger_car,
                 tax_method, tax_rate_bps, tax_coefficient_x100,
                 tax_period_months, one_off_route, rate_justification,
                 book_method, book_rate_bps, book_period_months,
                 book_residual_minor, status, disposed_date,
                 disposal_proceeds_minor, disposal_document_id, created_at
            from fixed_assets where organization_id = $1
           order by commissioned_date, inventory_number`,
  },
  {
    file: "data/depreciation-entries.json",
    sql: `select id, asset_id, track, period, amount_minor,
                 accumulated_minor, net_book_value_minor, proposal_id,
                 created_at
            from depreciation_entries where organization_id = $1
           order by period, asset_id, track`,
  },
  {
    file: "data/fixed-asset-events.json",
    sql: `select id, asset_id, kind, event_date, amount_minor,
                 until_period, description, document_id, created_at
            from fixed_asset_events where organization_id = $1
           order by event_date, created_at`,
  },
  {
    // Employee data minimized: masks only, never ciphertext or hashes.
    file: "data/employees.json",
    sql: `select id, first_name, last_name, pesel_masked,
                 birth_date::text as birth_date, address, email, iban_masked,
                 status, created_at
            from employees where organization_id = $1
           order by last_name, first_name`,
  },
  {
    file: "data/employment-contracts.json",
    sql: `select id, employee_id, kind, position, fte_bps, gross_minor,
                 start_date::text as start_date, end_date::text as end_date,
                 status, created_at
            from employment_contracts where organization_id = $1
           order by start_date`,
  },
  {
    file: "data/payroll-runs.json",
    sql: `select id, period, status, payment_date::text as payment_date,
                 gross_total_minor, net_total_minor, zus_total_minor,
                 pit_total_minor, employer_cost_total_minor, created_at
            from payroll_runs where organization_id = $1 order by period`,
  },
  {
    file: "data/payroll-items.json",
    sql: `select id, run_id, employee_id, contract_id, contract_kind,
                 gross_minor, net_minor, zus_minor, pit_minor,
                 employer_cost_minor, result, created_at
            from payroll_items where organization_id = $1 order by created_at`,
  },
  {
    // API keys/webhooks without secret material (no hashes, no encrypted
    // signing secrets — credentials are never exported).
    file: "data/api-keys.json",
    sql: `select id, name, prefix, scopes, ip_allowlist, expires_at,
                 revoked_at, last_used_at, created_by, created_at
            from api_keys where organization_id = $1 order by created_at`,
  },
  {
    file: "data/webhook-endpoints.json",
    sql: `select id, url, events, enabled, created_by, created_at, updated_at
            from webhook_endpoints where organization_id = $1 order by created_at`,
  },
  {
    file: "data/webhook-deliveries.json",
    sql: `select id, endpoint_id, event_id, event_type, status, attempts,
                 last_status_code, last_error, created_at, delivered_at
            from webhook_deliveries where organization_id = $1 order by created_at`,
  },
  {
    file: "data/financial-statements.json",
    sql: `select id, fiscal_year, variant, pnl_variant, status, version,
                 parent_id, correction_reason, payload, notes, approved_at,
                 filed_at, filing_document_id, created_at
            from financial_statements where organization_id = $1
           order by fiscal_year, version`,
  },
  {
    file: "data/statement-account-mappings.json",
    sql: `select account_code, position_code, created_at, updated_at
            from statement_account_mappings where organization_id = $1
           order by account_code`,
  },
  {
    file: "data/statement-year-closings.json",
    sql: `select id, fiscal_year, status, result_minor, payload,
                 journal_entry_id, posted_at, created_at
            from statement_year_closings where organization_id = $1
           order by fiscal_year`,
  },
  {
    file: "data/annual-tax-returns.json",
    sql: `select id, form, tax_year, status, version, parent_id,
                 correction_reason, payload, approved_at, filed_at,
                 upo_document_id, created_at
            from annual_tax_returns where organization_id = $1
           order by tax_year, form, version`,
  },
  {
    file: "data/annual-tax-adjustments.json",
    sql: `select id, form, tax_year, kind, category, amount_minor,
                 justification, evidence_id, created_at
            from annual_tax_adjustments where organization_id = $1
           order by tax_year, created_at`,
  },
  {
    file: "data/tax-losses.json",
    sql: `select id, loss_year, source, amount_minor, deducted_minor,
                 one_off_used, note, created_at
            from tax_losses where organization_id = $1 order by loss_year`,
  },
  {
    file: "data/products.json",
    sql: `select id, sku, name, unit, vat_rate, sale_price_net_minor,
                 gtu_code, reorder_level_milli, active, created_at
            from products where organization_id = $1 order by sku`,
  },
  {
    file: "data/warehouses.json",
    sql: `select id, code, name, is_default, created_at
            from warehouses where organization_id = $1 order by code`,
  },
  {
    file: "data/stock-balances.json",
    sql: `select warehouse_id, product_id, quantity_milli, value_minor,
                 updated_at
            from stock_balances where organization_id = $1`,
  },
  {
    file: "data/stock-movements.json",
    sql: `select id, warehouse_id, product_id, movement_type,
                 document_number, occurred_on::text as occurred_on,
                 quantity_milli, unit_cost_minor, value_minor, source_type,
                 source_id, note, proposal_id, created_at
            from stock_movements where organization_id = $1
           order by occurred_on, created_at`,
  },
  {
    file: "data/sales-orders.json",
    sql: `select id, number, buyer_name, buyer_nip, currency, status,
                 net_minor, vat_minor, gross_minor, note, created_at
            from sales_orders where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/sales-order-lines.json",
    sql: `select id, order_id, ordinal, product_id, name, unit,
                 quantity_milli, unit_net_minor, vat_rate, net_minor,
                 vat_minor, gross_minor
            from sales_order_lines where organization_id = $1
           order by order_id, ordinal`,
  },
  {
    file: "data/inventory-settings.json",
    sql: `select valuation_method, allow_negative_stock,
                 auto_issue_on_invoice, updated_at
            from inventory_settings where organization_id = $1`,
  },
  {
    file: "data/shop-connections.json",
    sql: `select id, platform, name, shop_url, external_shop_id, status,
                 last_sync_at, last_error, created_at
            from shop_connections where organization_id = $1
           order by platform, name`,
  },
  {
    file: "data/shop-orders.json",
    sql: `select id, connection_id, platform, external_id, external_number,
                 status, buyer_name, buyer_country, shipping_country,
                 currency, ordered_at, total_gross_minor, commission_minor,
                 refunded_minor, invoice_id, automation_status, created_at
            from shop_orders where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/oss-records.json",
    sql: `select id, shop_order_id, invoice_id, country, treatment,
                 sale_date::text as sale_date, quarter, currency, net_minor,
                 vat_minor, gross_minor, net_pln_minor, vat_pln_minor,
                 rate_bps, created_at
            from oss_records where organization_id = $1
           order by sale_date, created_at`,
  },
  {
    file: "data/ecommerce-settings.json",
    sql: `select b2c_document_mode, auto_invoice, auto_wz, ksef_via_mandate,
                 oss_registered, oss_threshold_pln_minor,
                 prior_year_wsto_net_pln_minor, updated_at
            from ecommerce_settings where organization_id = $1`,
  },
  {
    file: "data/counterparties.json",
    sql: `select id, kind, name, nip, vat_eu, regon, krs, legal_form,
                 country, address_line1, address_line2, postal_code, city,
                 email, phone, website, tags, segment, payment_terms_days,
                 credit_limit_minor, credit_limit_mode, vat_status,
                 vat_status_checked_at, source, notes, created_at
            from counterparties where organization_id = $1
             and merged_into_id is null
           order by name`,
  },
  {
    file: "data/counterparty-verifications.json",
    sql: `select id, counterparty_id, source, status,
                 query_date::text as query_date, request_id, detail,
                 created_at
            from counterparty_verifications where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/crm-activities.json",
    sql: `select id, counterparty_id, kind, title, body, due_at, status,
                 completed_at, created_at
            from crm_activities where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/crm-opportunities.json",
    sql: `select id, counterparty_id, title, stage, value_minor, currency,
                 probability_pct, expected_close_date::text as expected_close_date,
                 sales_order_id, sales_invoice_id, lost_reason, created_at
            from crm_opportunities where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/collection-cases.json",
    sql: `select id, sales_invoice_id, counterparty_id, status, pause_reason,
                 paused_until::text as paused_until, dispute_note,
                 bad_debt_relief_status, bad_debt_relief_period,
                 bad_debt_relief_vat_minor, escalated_to, created_at
            from collection_cases where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/collection-reminders.json",
    sql: `select id, case_id, sales_invoice_id, step_offset_days, tone,
                 scheduled_for::text as scheduled_for, status,
                 recipient_email, subject, sent_at, error, skip_reason,
                 created_at
            from collection_reminders where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/collection-charges.json",
    sql: `select id, case_id, sales_invoice_id, kind, amount_minor,
                 paid_minor, period_from::text as period_from,
                 period_to::text as period_to, eur_amount, fx_rate_date,
                 fx_table_no, status, created_at
            from collection_charges where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/collection-payments.json",
    sql: `select id, case_id, sales_invoice_id, amount_minor,
                 paid_on::text as paid_on, source, allocation, note,
                 created_at
            from collection_payments where organization_id = $1
           order by paid_on`,
  },
  {
    file: "data/collection-promises.json",
    sql: `select id, case_id, promised_date::text as promised_date,
                 amount_minor, note, status, created_at
            from collection_promises where organization_id = $1
           order by promised_date`,
  },
  {
    file: "data/sales-offers.json",
    sql: `select id, number, version, counterparty_id, opportunity_id,
                 buyer_name, buyer_nip, buyer_email, currency, status,
                 valid_until::text as valid_until, payment_terms_days,
                 payment_terms, delivery_terms, overall_discount_bps,
                 net_before_discount_minor, discount_minor, net_minor,
                 vat_minor, gross_minor, sent_at, viewed_at, accepted_at,
                 rejected_at, rejection_reason, acceptance_name,
                 acceptance_email, acceptance_ip, converted_order_id,
                 created_at
            from sales_offers where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/sales-offer-lines.json",
    sql: `select id, offer_id, ordinal, product_id, name, unit,
                 quantity_milli, unit_net_minor, discount_bps, vat_rate,
                 net_minor, vat_minor, gross_minor
            from sales_offer_lines where organization_id = $1
           order by offer_id, ordinal`,
  },
  {
    file: "data/price-lists.json",
    sql: `select id, name, segment, currency, active, created_at
            from price_lists where organization_id = $1 order by name`,
  },
  {
    file: "data/price-list-items.json",
    sql: `select id, price_list_id, product_id, unit_net_minor,
                 min_quantity_milli, valid_from::text as valid_from,
                 valid_to::text as valid_to, created_at
            from price_list_items where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/stock-reservations.json",
    sql: `select id, order_id, order_line_id, warehouse_id, product_id,
                 quantity_milli, status, created_at
            from stock_reservations where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/sales-order-fulfillments.json",
    sql: `select id, order_id, order_line_id, kind, quantity_milli,
                 movement_id, invoice_id, created_at
            from sales_order_fulfillments where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/sales-settings.json",
    sql: `select min_margin_bps, margin_mode, offer_validity_days,
                 reminder_days_before, updated_at
            from sales_settings where organization_id = $1`,
  },
  {
    file: "data/cases.json",
    sql: `select id, number, title, category, institution,
                 institution_kind, status, priority, summary,
                 classification, automation_paused, created_at, updated_at,
                 closed_at
            from cases where organization_id = $1 order by created_at`,
  },
  {
    file: "data/case-deadlines.json",
    sql: `select id, case_id, title, due_date::text as due_date, kind,
                 confirmed, source, status, created_at
            from case_deadlines where organization_id = $1
           order by due_date`,
  },
  {
    file: "data/case-steps.json",
    sql: `select id, case_id, title, detail, status, sort_order,
                 due_date::text as due_date, created_at, completed_at
            from case_steps where organization_id = $1
           order by case_id, sort_order`,
  },
  {
    file: "data/case-events.json",
    sql: `select id, case_id, actor, kind, title, detail, created_at
            from case_events where organization_id = $1 order by created_at`,
  },
  {
    file: "data/mailbox-messages.json",
    sql: `select id, case_id, direction, channel, sender, recipient,
                 subject, body, status, external_id, document_hash,
                 evidence_note, created_at, sent_at, received_at
            from mailbox_messages where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/send-operations.json",
    sql: `select id, mailbox_message_id, case_id, recipient, document_hash,
                 channel, status, external_id, confirmation, error,
                 created_at, completed_at
            from send_operations where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/personal-tax-returns.json",
    sql: `select id, tax_year, form, filing_mode, status, version,
                 correction_of, correction_justification, calculation,
                 case_id, filed_at, created_at
            from personal_tax_returns where organization_id = $1
           order by tax_year desc, form, version`,
  },
  {
    file: "data/personal-income-sources.json",
    sql: `select id, return_id, kind, payer_name, revenue_minor,
                 costs_minor, social_minor, health_minor, advances_minor,
                 months, commuting, confirmed, created_at
            from personal_income_sources where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/personal-reliefs.json",
    sql: `select id, return_id, kind, amount_minor, children_months,
                 internet_years_used, self_employed, note, created_at
            from personal_reliefs where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/zus-profile.json",
    sql: `select sex, birth_date::text as birth_date, account_capital_minor,
                 initial_capital_minor, subaccount_minor,
                 capital_as_of::text as capital_as_of, capital_source
            from zus_profiles where organization_id = $1`,
  },
  {
    file: "data/zus-periods.json",
    sql: `select id, kind, start_date::text as start_date,
                 end_date::text as end_date, payer_name, source, note
            from zus_periods where organization_id = $1 order by start_date`,
  },
  {
    file: "data/zus-contributions.json",
    sql: `select id, year, base_minor, pension_contribution_minor,
                 estimated, source
            from zus_contributions where organization_id = $1 order by year`,
  },
  {
    file: "data/zus-estimates.json",
    sql: `select id, input, result, created_at
            from zus_estimates where organization_id = $1 order by created_at`,
  },
  {
    file: "data/zus-decisions.json",
    sql: `select id, kind, reference, decision_date::text as decision_date,
                 delivery_date::text as delivery_date, delivery_confirmed,
                 appeal_deadline::text as appeal_deadline, analysis, case_id
            from zus_decisions where organization_id = $1 order by created_at`,
  },
  {
    file: "data/case-checklist.json",
    sql: `select id, case_id, title, required, status, document_id
            from case_checklist_items where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/letter-templates.json",
    sql: `select id, name, body, variables, version, created_at, updated_at
            from user_letter_templates where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/letter-template-versions.json",
    sql: `select id, template_id, version, name, body, variables, created_at
            from user_letter_template_versions where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/memory-records.json",
    sql: `select id, memory_type, classification, topic, content,
                 source_type, source_reference, confidence,
                 verification_status, importance,
                 valid_from::text as valid_from,
                 valid_until::text as valid_until, status,
                 superseded_by, seed_key, created_at, updated_at
            from memory_records where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/learning-proposals.json",
    sql: `select id, title, problem, cause, proposal, scope, stage,
                 cycle_step, evidence, test_result, metrics,
                 created_at, updated_at
            from learning_proposals where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/command-proposals.json",
    sql: `select id, kind, input_text, intent, category, institution,
                 confidence, evidence, detected_dates, suggested_title,
                 status, created_case_id, created_task_id, created_at
            from command_proposals where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/command-tasks.json",
    sql: `select id, title, detail, due_date::text as due_date, status,
                 source, case_id, created_at, completed_at
            from command_tasks where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/notifications.json",
    sql: `select id, dedupe_key, priority, title, body, href, status,
                 suppressed_reason, channels, created_at, read_at
            from notifications where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/contracts.json",
    sql: `select id, contract_type, title, status, counterparty_id, case_id,
                 parent_contract_id, party_a_name, party_b_name, value_minor,
                 currency, start_date::text as start_date,
                 end_date::text as end_date, notice_period_days,
                 notice_deadline::text as notice_deadline,
                 recurring_amount_minor, recurring_period, payment_day,
                 template_id, template_version, template_data, body,
                 document_id, evidence_id, signed_at, signature_method,
                 version, created_at, updated_at
            from contracts where organization_id = $1 order by created_at`,
  },
  {
    file: "data/contract-versions.json",
    sql: `select id, contract_id, version, snapshot, body, change_note,
                 created_at
            from contract_versions where organization_id = $1
           order by contract_id, version`,
  },
  {
    file: "data/contract-risks.json",
    sql: `select id, contract_id, contract_version, code, level, title,
                 quote, paragraph, recommendation, legal_basis, created_at
            from contract_risks where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/contract-obligations.json",
    sql: `select id, contract_id, kind, title, amount_minor, currency,
                 due_date::text as due_date, recurrence, status, created_at
            from contract_obligations where organization_id = $1
           order by due_date`,
  },
  {
    file: "data/household-budget-plans.json",
    sql: `select id, month::text as month, category, planned_minor,
                 created_at, updated_at
            from household_budget_plans where organization_id = $1
           order by month, category`,
  },
  {
    file: "data/household-entries.json",
    sql: `select id, kind, category, amount_minor, currency,
                 entry_date::text as entry_date, title, source,
                 bank_transaction_id, document_id, category_source,
                 created_at, updated_at
            from household_entries where organization_id = $1
           order by entry_date`,
  },
  {
    file: "data/household-category-rules.json",
    sql: `select id, match_value, category, evidence_count,
                 created_at, updated_at
            from household_category_rules where organization_id = $1
           order by match_value`,
  },
  {
    file: "data/household-bills.json",
    sql: `select id, title, payee, category, amount_minor, currency,
                 next_due_date::text as next_due_date, recurrence, active,
                 last_paid_date::text as last_paid_date, created_at, updated_at
            from household_bills where organization_id = $1
           order by next_due_date`,
  },
  {
    file: "data/household-subscriptions.json",
    sql: `select id, name, amount_minor, previous_amount_minor, currency,
                 period, next_renewal_date::text as next_renewal_date, status,
                 created_at, updated_at
            from household_subscriptions where organization_id = $1
           order by next_renewal_date`,
  },
  {
    file: "data/household-goals.json",
    sql: `select id, name, kind, target_minor, current_minor, currency,
                 deadline::text as deadline, created_at, updated_at
            from household_goals where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/household-debts.json",
    sql: `select id, name, lender, balance_minor, installment_minor, currency,
                 due_day, interest_rate_bps, end_date::text as end_date, status,
                 created_at, updated_at
            from household_debts where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/governance-profile.json",
    sql: `select * from governance_profiles where organization_id = $1
           order by organization_id`,
  },
  {
    file: "data/governance-bodies.json",
    sql: `select * from governance_bodies where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/governance-members.json",
    sql: `select * from governance_members where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/governance-shareholders.json",
    sql: `select * from governance_shareholders where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/governance-meetings.json",
    sql: `select * from governance_meetings where organization_id = $1
           order by meeting_date`,
  },
  {
    file: "data/governance-resolutions.json",
    sql: `select * from governance_resolutions where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/governance-obligations.json",
    sql: `select * from governance_obligations where organization_id = $1
           order by due_date`,
  },
  {
    file: "data/governance-statute-versions.json",
    sql: `select * from governance_statute_versions where organization_id = $1
           order by version`,
  },
  {
    file: "data/governance-activity-accounts.json",
    sql: `select * from governance_activity_accounts where organization_id = $1
           order by account_code`,
  },
  {
    file: "data/governance-volunteers.json",
    sql: `select * from governance_volunteers where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/governance-conflicts.json",
    sql: `select * from governance_conflicts where organization_id = $1
           order by declared_date`,
  },
  {
    file: "data/governance-shareholder-loans.json",
    sql: `select * from governance_shareholder_loans where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/cost-centers.json",
    sql: `select * from cost_centers where organization_id = $1
           order by code`,
  },
  {
    file: "data/budgets.json",
    sql: `select * from budgets where organization_id = $1
           order by fiscal_year, version`,
  },
  {
    file: "data/budget-lines.json",
    sql: `select * from budget_lines where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/budget-account-mappings.json",
    sql: `select * from budget_account_mappings where organization_id = $1
           order by account_code`,
  },
  {
    file: "data/budget-actual-entries.json",
    sql: `select * from budget_actual_entries where organization_id = $1
           order by entry_date`,
  },
  {
    file: "data/budget-expense-checks.json",
    sql: `select * from budget_expense_checks where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/projects.json",
    sql: `select * from projects where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/project-milestones.json",
    sql: `select * from project_milestones where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/project-tasks.json",
    sql: `select * from project_tasks where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/project-rates.json",
    sql: `select * from project_rates where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/time-entries.json",
    sql: `select * from time_entries where organization_id = $1
           order by entry_date`,
  },
  {
    file: "data/project-costs.json",
    sql: `select * from project_costs where organization_id = $1
           order by entry_date`,
  },
  {
    file: "data/detection-events.json",
    sql: `select * from detection_events where organization_id = $1
           order by detected_at`,
  },
  {
    file: "data/sign-envelopes.json",
    sql: `select id, contract_id, case_id, provider, provider_document_id,
                 level, status,
                 (select coalesce(${SIGNERS_AGGREGATE}) as signers,
                 cost_minor, currency,
                 signed_document_id, evidence_id, error,
                 created_at, updated_at
            from sign_envelopes where organization_id = $1
           order by created_at`,
  },
  {
    // SMS history with masked numbers only; consent phone stays
    // encrypted in the database and never enters the export.
    file: "data/sms-messages.json",
    sql: `select id, user_id, notification_id, msisdn_masked, content,
                 variant, segments, cost_minor, status,
                 provider_message_id, error, created_at, updated_at
            from sms_messages where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/sms-consents.json",
    sql: `select id, user_id, phone_masked, consented_at, revoked_at,
                 created_at, updated_at
            from sms_consents where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/legal-acts.json",
    sql: `select id, eli, display_address, title, act_type, status_text,
                 stage, source, source_name, source_url,
                 announcement_date::text as announcement_date,
                 entry_into_force_date::text as entry_into_force_date,
                 keywords, description, transitional_notes, created_at
            from legal_acts where organization_id = $1 order by created_at`,
  },
  {
    file: "data/identity-profiles.json",
    sql: `select id, subject_kind, full_name, pesel_masked, nip, regon, krs,
                 addresses, source, verification_method, verified_at, notes
            from identity_profiles where organization_id = $1`,
  },
  {
    file: "data/powers-of-attorney.json",
    sql: `select id, grantor, attorney_name, scope, scope_codes,
                 valid_from::text as valid_from,
                 valid_to::text as valid_to, status, evidence_id, created_at
            from powers_of_attorney where organization_id = $1
           order by created_at`,
  },
  {
    file: "data/legal-holds.json",
    sql: `select id, category, legal_basis, retain_until, status, notes,
                 created_at, released_at
            from legal_holds where organization_id = $1`,
  },
];

export async function buildOrganizationExport(
  pool: Pool,
  organizationId: string,
): Promise<ExportPackage> {
  const entries: ZipEntry[] = [];
  const counts: Record<string, number> = {};
  const areaData = new Map<string, Record<string, unknown>[]>();
  for (const area of ORG_AREAS) {
    const data = await rows(pool, area.sql, [organizationId]);
    areaData.set(area.file, data);
    counts[area.file] = data.length;
    entries.push(jsonEntry(area.file, data));
  }

  const documents = areaData.get("data/documents.json") ?? [];
  entries.push(
    csvEntry(
      "csv/documents.csv",
      ["evidence_id", "kind", "original_filename", "mime_type", "size_bytes", "status", "sha256", "source", "received_at"],
      documents,
      ["evidence_id", "kind", "original_filename", "mime_type", "size_bytes", "status", "sha256", "source", "received_at"],
    ),
    csvEntry(
      "csv/sales-invoices.csv",
      ["number", "issue_date", "buyer_name", "buyer_nip", "net_minor", "vat_minor", "gross_minor", "status", "ksef_number"],
      areaData.get("data/sales-invoices.json") ?? [],
      ["number", "issue_date", "buyer_name", "buyer_nip", "net_minor", "vat_minor", "gross_minor", "status", "ksef_number"],
    ),
    csvEntry(
      "csv/journal-lines.csv",
      ["entry_id", "account_code", "debit_minor", "credit_minor"],
      areaData.get("data/journal-lines.json") ?? [],
      ["entry_id", "account_code", "debit_minor", "credit_minor"],
    ),
    csvEntry(
      "csv/bank-transactions.csv",
      ["booking_date", "amount_minor", "currency", "counterparty_name", "counterparty_account_masked", "title", "category", "match_status"],
      areaData.get("data/bank-transactions.json") ?? [],
      ["booking_date", "amount_minor", "currency", "counterparty_name", "counterparty_account_masked", "title", "category", "match_status"],
    ),
    csvEntry(
      "csv/tax-obligations.csv",
      ["kind", "period", "due_date", "title", "status", "estimated_amount_minor", "actual_amount_minor"],
      areaData.get("data/tax-obligations.json") ?? [],
      ["kind", "period", "due_date", "title", "status", "estimated_amount_minor", "actual_amount_minor"],
    ),
    csvEntry(
      "csv/members.csv",
      ["email", "display_name", "role", "created_at", "email_verified_at", "mfa_enabled"],
      areaData.get("data/members.json") ?? [],
      ["email", "display_name", "role", "created_at", "email_verified_at", "mfa_enabled"],
    ),
  );

  // Document files with Evidence ID manifest.
  const storage = getDocumentStorage();
  const fileRows = await rows(
    pool,
    `select id, evidence_id, original_filename, storage_key, sha256, size_bytes
       from documents where organization_id = $1 order by received_at`,
    [organizationId],
  );
  const maxBytes = Number(process.env.PRIVACY_EXPORT_MAX_BYTES ?? "") || 512 * 1024 * 1024;
  const declaredBytes = fileRows.reduce(
    (sum, row) => sum + Number(row.size_bytes ?? 0),
    0,
  );
  if (declaredBytes > maxBytes) {
    throw new Error(
      `Eksport przekracza limit rozmiaru pakietu (${declaredBytes} B > ${maxBytes} B). Skontaktuj się z obsługą SALDO w sprawie eksportu partiami.`,
    );
  }
  const missingFiles: string[] = [];
  const documentManifest: Record<string, unknown>[] = [];
  for (const doc of fileRows) {
    const evidenceId = String(doc.evidence_id);
    const entryName = `documents/${evidenceId}-${safeFileName(
      doc.original_filename as string | null,
      "dokument",
    )}`;
    try {
      const bytes = await storage.get(String(doc.storage_key));
      const actualSha = sha256(bytes);
      entries.push({ name: entryName, data: bytes });
      documentManifest.push({
        evidenceId,
        documentId: doc.id,
        file: entryName,
        sizeBytes: bytes.length,
        sha256: doc.sha256,
        checksumMatches: actualSha === doc.sha256,
      });
    } catch {
      missingFiles.push(`${evidenceId} (${String(doc.original_filename ?? "bez nazwy")})`);
      documentManifest.push({
        evidenceId,
        documentId: doc.id,
        file: null,
        sizeBytes: doc.size_bytes,
        sha256: doc.sha256,
        checksumMatches: false,
        missing: true,
      });
    }
  }
  counts["documents/files"] = documentManifest.filter((d) => !d.missing).length;
  entries.push(jsonEntry("documents/manifest.json", documentManifest));

  return finishPackage("organization", entries, missingFiles, counts);
}

export async function buildUserExport(
  pool: Pool,
  userId: string,
): Promise<ExportPackage> {
  const areas: { file: string; sql: string }[] = [
    {
      file: "data/profile.json",
      sql: `select id, email, display_name, email_verified_at, mfa_enabled,
                   session_idle_timeout_minutes, password_changed_at, created_at,
                   updated_at, deletion_requested_at, deletion_scheduled_for
              from users where id = $1`,
    },
    {
      file: "data/memberships.json",
      sql: `select m.organization_id, o.legal_name, o.kind, m.role, m.created_at,
                   m.invited_by
              from memberships m join organizations o on o.id = m.organization_id
             where m.user_id = $1 order by m.created_at`,
    },
    {
      file: "data/consents.json",
      sql: `select id, organization_id, document_kind, document_version, granted,
                   source, ip_address, user_agent, created_at
              from consent_records where user_id = $1 order by created_at`,
    },
    {
      file: "data/cookie-consents.json",
      sql: `select id, policy_version, functional, analytics, marketing,
                   source, created_at
              from cookie_consent_records where user_id = $1 order by created_at`,
    },
    {
      file: "data/privacy-requests.json",
      sql: `select id, organization_id, type, status, note, resolution_note,
                   due_at, resolved_at, created_at
              from privacy_requests where user_id = $1 order by created_at`,
    },
    {
      file: "data/sessions.json",
      sql: `select id, created_at, last_seen_at, expires_at, user_agent, ip_address
              from sessions where user_id = $1 order by created_at`,
    },
    {
      file: "data/auth-audit.json",
      sql: `select id, organization_id, action, subject, details, ip_address,
                   user_agent, created_at
              from auth_audit_events where user_id = $1 order by created_at`,
    },
    {
      file: "data/exports.json",
      sql: `select id, scope, organization_id, status, size_bytes, sha256,
                   expires_at, downloaded_at, created_at, completed_at
              from data_export_jobs where requested_by = $1 order by created_at`,
    },
    {
      // Push subscriptions without secret material: the endpoint is a
      // capability URL and p256dh/auth are keys — never exported.
      file: "data/push-subscriptions.json",
      sql: `select id, user_agent, created_at, last_seen_at
              from push_subscriptions where user_id = $1 order by created_at`,
    },
    {
      file: "data/offline-queue.json",
      sql: `select id, client_mutation_id, kind, body, client_created_at,
                   synced_at
              from offline_queue_items where user_id = $1
             order by synced_at`,
    },
    {
      file: "data/deletion-requests.json",
      sql: `select id, scope, organization_id, status, scheduled_for,
                   cancelled_at, completed_at, report, created_at
              from deletion_requests where requested_by = $1 order by created_at`,
    },
  ];
  const entries: ZipEntry[] = [];
  const counts: Record<string, number> = {};
  for (const area of areas) {
    const data = await rows(pool, area.sql, [userId]);
    counts[area.file] = data.length;
    entries.push(jsonEntry(area.file, data));
  }
  entries.push({
    name: "data/README-organizacje.txt",
    data: Buffer.from(
      "Eksport konta zawiera dane profilu, członkostw, zgód, sesji i audytu konta.\n" +
        "Pełne dane finansowe organizacji eksportuje właściciel organizacji\n" +
        "(ustawienia prywatności -> eksport organizacji).\n",
      "utf8",
    ),
  });
  return finishPackage("user", entries, [], counts);
}
