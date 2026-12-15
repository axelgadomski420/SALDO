import type { Pool, PoolClient } from "pg";
import {
  aggregateKpir,
  aggregateVatRegister,
  agingBuckets,
  chartTemplate,
  groszeToZloty,
  impliedVatRate,
  isValidAccountCode,
  periodResult,
  toCsv,
  trialBalance,
  type AccountKind,
  type KpirRow,
  type OpenItem,
  type VatRateTotal,
  type VatRegisterRow,
} from "@/domain/accounting";
import { postingOutcomeExperience } from "@/domain/experiences";
import { validateJournalEntry, type JournalLine } from "@/domain/ledger";
import type { OrganizationKind, TaxRegime } from "@/domain/organizations";
import {
  bankFeeProposal,
  bankMatchProposal,
  counterpartyKey,
  fxDifferenceProposal,
  linesBalanced,
  publicLawProposal,
  purchaseAdvanceProposal,
  purchaseCorrectionProposal,
  purchaseInvoiceProposal,
  purchaseSettlementProposal,
  reversalLines,
  salesAdvanceProposal,
  salesCorrectionProposal,
  salesInvoiceProposal,
  salesSettlementProposal,
  type ProposalDraft,
} from "@/domain/posting";
import { recordExperience } from "@/server/agents/experiences";
import { appendAudit } from "@/server/audit";
import { organizationContext } from "@/server/tax/service";

/**
 * SALDO ACCOUNTING service: chart of accounts, posting proposals
 * (dekretacja), journal, registers and period closing.
 *
 * A proposal is never a booking. Approval runs the deterministic ledger
 * validation (balance, open period, evidence) inside one transaction and
 * only then creates the journal entry. Corrections are reversing entries;
 * closed periods are never edited.
 */

export class AccountingError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type Queryable = Pool | PoolClient;

interface OrgRow {
  kind: OrganizationKind;
  tax_regime: TaxRegime;
}

async function orgKindRegime(
  db: Queryable,
  organizationId: string,
): Promise<OrgRow> {
  const { rows } = await db.query(
    "select kind, tax_regime from organizations where id = $1",
    [organizationId],
  );
  const row = rows[0] as OrgRow | undefined;
  if (!row) throw new AccountingError("Nie znaleziono organizacji.", 404);
  return row;
}

/* --------------------------- Chart of accounts -------------------------- */

export interface AccountView {
  readonly code: string;
  readonly name: string;
  readonly kind: string;
  readonly isSystem: boolean;
  readonly isActive: boolean;
}

/** Seed the template chart idempotently; existing accounts are untouched. */
export async function seedAccounts(
  db: Queryable,
  organizationId: string,
): Promise<number> {
  const org = await orgKindRegime(db, organizationId);
  const template = chartTemplate(org.kind, org.tax_regime);
  let inserted = 0;
  for (const account of template) {
    const result = await db.query(
      `insert into accounts (organization_id, code, name, kind, is_system)
       values ($1, $2, $3, $4, true)
       on conflict (organization_id, code) do nothing`,
      [organizationId, account.code, account.name, account.kind],
    );
    inserted += result.rowCount ?? 0;
  }
  return inserted;
}

export async function listAccounts(
  pool: Pool,
  organizationId: string,
): Promise<AccountView[]> {
  await seedAccounts(pool, organizationId);
  const { rows } = await pool.query(
    `select code, name, kind, is_system, is_active from accounts
      where organization_id = $1 order by code`,
    [organizationId],
  );
  return rows.map((row) => ({
    code: row.code as string,
    name: row.name as string,
    kind: row.kind as string,
    isSystem: row.is_system as boolean,
    isActive: row.is_active as boolean,
  }));
}

const ACCOUNT_KINDS: readonly string[] = [
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense",
  "settlement",
];

export async function createAccount(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    code: unknown;
    name: unknown;
    kind: unknown;
  },
): Promise<AccountView> {
  const code = typeof input.code === "string" ? input.code.trim() : "";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const kind = typeof input.kind === "string" ? input.kind : "";
  if (!isValidAccountCode(code)) {
    throw new AccountingError(
      "Kod konta musi zaczynać się cyfrą i mieć 2–12 znaków (cyfry, litery, myślnik).",
    );
  }
  if (name.length < 2 || name.length > 200) {
    throw new AccountingError("Podaj nazwę konta (2–200 znaków).");
  }
  if (!ACCOUNT_KINDS.includes(kind)) {
    throw new AccountingError(
      "Rodzaj konta musi być: asset, liability, equity, revenue, expense albo settlement.",
    );
  }
  await seedAccounts(pool, input.organizationId);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into accounts (organization_id, code, name, kind, is_system)
       values ($1, $2, $3, $4, false)
       on conflict (organization_id, code) do nothing
       returning code, name, kind, is_system, is_active`,
      [input.organizationId, code, name, kind as AccountKind],
    );
    if (rows.length === 0) {
      await client.query("rollback");
      throw new AccountingError(`Konto ${code} już istnieje w planie kont.`, 409);
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "accounting.account.created",
      subject: code,
      occurredAt: new Date().toISOString(),
      details: { name, kind },
    });
    await client.query("commit");
    const row = rows[0] as Record<string, unknown>;
    return {
      code: row.code as string,
      name: row.name as string,
      kind: row.kind as string,
      isSystem: row.is_system as boolean,
      isActive: row.is_active as boolean,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------ Proposals ------------------------------ */

export interface ProposalView {
  readonly id: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly period: string;
  readonly entryDate: string;
  readonly description: string;
  readonly lines: readonly JournalLine[];
  readonly justification: string;
  readonly evidence: unknown;
  readonly confidence: number;
  readonly counterpartyLabel: string | null;
  readonly costAccountCode: string | null;
  readonly status: string;
  readonly journalEntryId: string | null;
  readonly rejectionReason: string | null;
  readonly createdAt: string;
}

function toProposalView(row: Record<string, unknown>): ProposalView {
  return {
    id: row.id as string,
    sourceType: row.source_type as string,
    sourceId: row.source_id as string,
    period: row.period as string,
    entryDate:
      row.entry_date instanceof Date
        ? row.entry_date.toISOString().slice(0, 10)
        : String(row.entry_date).slice(0, 10),
    description: row.description as string,
    lines: row.lines as JournalLine[],
    justification: row.justification as string,
    evidence: row.evidence,
    confidence: Number(row.confidence),
    counterpartyLabel: (row.counterparty_label as string | null) ?? null,
    costAccountCode: (row.cost_account_code as string | null) ?? null,
    status: row.status as string,
    journalEntryId: (row.journal_entry_id as string | null) ?? null,
    rejectionReason: (row.rejection_reason as string | null) ?? null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

async function insertProposal(
  db: Queryable,
  organizationId: string,
  draft: ProposalDraft,
): Promise<boolean> {
  if (!linesBalanced(draft.lines)) return false;
  const result = await db.query(
    `insert into posting_proposals
       (organization_id, source_type, source_id, source_key, period,
        entry_date, description, lines, justification, evidence, confidence,
        counterparty_key, counterparty_label, cost_account_code)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     on conflict (organization_id, source_key)
       where status in ('proposed', 'approved', 'posted') do nothing`,
    [
      organizationId,
      draft.sourceType,
      draft.sourceId,
      draft.sourceKey,
      draft.period,
      draft.entryDate,
      draft.description,
      JSON.stringify(draft.lines),
      draft.justification,
      JSON.stringify(draft.evidence),
      draft.confidence,
      draft.counterpartyKey,
      draft.counterpartyLabel,
      draft.costAccountCode,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

async function learnedRules(
  db: Queryable,
  organizationId: string,
): Promise<Map<string, string>> {
  const { rows } = await db.query(
    `select counterparty_key, cost_account_code from posting_rules
      where organization_id = $1`,
    [organizationId],
  );
  return new Map(
    rows.map((row) => [
      row.counterparty_key as string,
      row.cost_account_code as string,
    ]),
  );
}

export interface GenerateResult {
  readonly created: number;
  readonly considered: number;
}

/**
 * Scan confirmed source events and create posting proposals for those
 * without an active one. Idempotent: re-running creates nothing new.
 * Optionally targets one sales invoice explicitly (also a draft — the
 * proposal then carries a visible KSeF warning and lower confidence, and
 * booking remains a human decision).
 */
export async function generateProposals(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    salesInvoiceId?: string | null;
  },
): Promise<GenerateResult> {
  const { organizationId } = input;
  await seedAccounts(pool, organizationId);
  const rules = await learnedRules(pool, organizationId);
  const drafts: ProposalDraft[] = [];

  const sales = await pool.query(
    `select i.id, i.number, i.buyer_name, i.buyer_nip,
            i.issue_date::text as issue_date,
            coalesce(i.base_net_minor, i.net_minor) as net_minor,
            coalesce(i.base_vat_minor, i.vat_minor) as vat_minor,
            coalesce(i.base_gross_minor, i.gross_minor) as gross_minor,
            i.status, i.xml_document_id, i.document_type,
            i.corrected_number, i.correction_direction,
            i.correction_target_kind,
            i.advance_received_date::text as advance_received_date,
            i.sale_date::text as sale_date,
            coalesce(i.order_total_net_minor, i.net_minor) as order_total_net_minor,
            i.prior_advance_net_minor,
            i.vat_settlement_date::text as vat_settlement_date,
            d.evidence_id as xml_evidence_id
       from sales_invoices i
       left join documents d on d.id = i.xml_document_id
      where i.organization_id = $1
        and ($2::uuid is null and (
               (i.document_type in ('invoice', 'advance', 'settlement')
                and i.status in ('sent', 'accepted', 'imported'))
               or (i.document_type = 'correction'
                   and i.status in ('accepted', 'issued_offline', 'imported')
                   and i.vat_settlement_date is not null))
             or i.id = $2)
      order by i.issue_date`,
    [organizationId, input.salesInvoiceId ?? null],
  );
  for (const row of sales.rows as Record<string, unknown>[]) {
    if (row.document_type === "advance") {
      drafts.push(
        salesAdvanceProposal({
          invoiceId: row.id as string,
          number: row.number as string,
          buyerName: row.buyer_name as string,
          buyerNip: (row.buyer_nip as string | null) ?? null,
          receivedDate:
            (row.advance_received_date as string | null) ??
            (row.issue_date as string),
          netMinor: Number(row.net_minor),
          vatMinor: Number(row.vat_minor),
          grossMinor: Number(row.gross_minor),
          xmlDocumentId: (row.xml_document_id as string | null) ?? null,
          xmlEvidenceId: (row.xml_evidence_id as string | null) ?? null,
        }),
      );
      continue;
    }
    if (row.document_type === "settlement") {
      if (
        Number(row.gross_minor) === 0 &&
        Number(row.prior_advance_net_minor ?? 0) === 0
      ) continue;
      drafts.push(
        salesSettlementProposal({
          invoiceId: row.id as string,
          number: row.number as string,
          buyerName: row.buyer_name as string,
          buyerNip: (row.buyer_nip as string | null) ?? null,
          saleDate:
            (row.sale_date as string | null) ?? (row.issue_date as string),
          fullNetMinor: Number(row.order_total_net_minor),
          priorAdvanceNetMinor: Number(row.prior_advance_net_minor ?? 0),
          vatMinor: Number(row.vat_minor),
          amountDueMinor: Number(row.gross_minor),
          xmlDocumentId: (row.xml_document_id as string | null) ?? null,
          xmlEvidenceId: (row.xml_evidence_id as string | null) ?? null,
        }),
      );
      continue;
    }
    if (row.document_type === "correction") {
      // Formal correction (zero difference) has nothing to post.
      if (Number(row.gross_minor) === 0 && Number(row.net_minor) === 0) continue;
      if (row.correction_target_kind === "advance") {
        const draft = salesAdvanceProposal({
          invoiceId: row.id as string,
          number: row.number as string,
          buyerName: row.buyer_name as string,
          buyerNip: (row.buyer_nip as string | null) ?? null,
          receivedDate:
            (row.vat_settlement_date as string | null) ??
            (row.issue_date as string),
          netMinor: Number(row.net_minor),
          vatMinor: Number(row.vat_minor),
          grossMinor: Number(row.gross_minor),
          xmlDocumentId: (row.xml_document_id as string | null) ?? null,
          xmlEvidenceId: (row.xml_evidence_id as string | null) ?? null,
        });
        drafts.push({
          ...draft,
          sourceKey: `sales-advance-correction:${row.id as string}`,
          description: `Korekta faktury zaliczkowej ${row.number as string} do ${(row.corrected_number as string | null) ?? "faktury zaliczkowej"} — ${row.buyer_name as string}`,
        });
        continue;
      }
      drafts.push(
        salesCorrectionProposal({
          invoiceId: row.id as string,
          number: row.number as string,
          correctedNumber: (row.corrected_number as string | null) ?? null,
          buyerName: row.buyer_name as string,
          buyerNip: (row.buyer_nip as string | null) ?? null,
          entryDate:
            (row.vat_settlement_date as string | null) ??
            (row.issue_date as string),
          netMinor: Number(row.net_minor),
          vatMinor: Number(row.vat_minor),
          grossMinor: Number(row.gross_minor),
          direction: (row.correction_direction as string | null) ?? null,
          status: row.status as string,
          xmlDocumentId: (row.xml_document_id as string | null) ?? null,
          xmlEvidenceId: (row.xml_evidence_id as string | null) ?? null,
        }),
      );
      continue;
    }
    drafts.push(
      salesInvoiceProposal({
        invoiceId: row.id as string,
        number: row.number as string,
        buyerName: row.buyer_name as string,
        buyerNip: (row.buyer_nip as string | null) ?? null,
        issueDate: row.issue_date as string,
        netMinor: Number(row.net_minor),
        vatMinor: Number(row.vat_minor),
        grossMinor: Number(row.gross_minor),
        status: row.status as string,
        xmlDocumentId: (row.xml_document_id as string | null) ?? null,
        xmlEvidenceId: (row.xml_evidence_id as string | null) ?? null,
      }),
    );
  }
  if (input.salesInvoiceId && sales.rows.length === 0) {
    throw new AccountingError("Nie znaleziono faktury sprzedażowej.", 404);
  }

  if (!input.salesInvoiceId) {
    const purchases = await pool.query(
      `select p.document_id, d.evidence_id, p.invoice_number, p.seller_name,
              p.seller_nip, p.document_type, p.corrected_invoice_number,
              (case when p.document_type = 'correction'
                    then p.vat_settlement_date
                    else coalesce(p.sale_date, p.issue_date) end)::text as date,
              p.base_net_minor as net_minor, p.base_vat_minor as vat_minor,
              p.base_gross_minor as gross_minor,
              p.full_net_minor,
              (select coalesce(sum(a.base_net_minor), 0)
                 from purchase_invoice_data a
                where a.organization_id = p.organization_id
                  and a.document_type = 'advance'
                  and a.review_status = 'confirmed'
                  and a.seller_nip is not distinct from p.seller_nip) as prior_advance_net_minor,
              exists (select 1 from stock_movements sm
                       where sm.organization_id = p.organization_id
                         and sm.movement_type = 'PZ'
                         and sm.source_type = 'purchase-document'
                         and sm.source_id = p.document_id::text) as has_pz
         from purchase_invoice_data p
         join documents d on d.id = p.document_id
        where p.organization_id = $1 and p.extraction_status = 'extracted'
          and p.review_status = 'confirmed'
          and (case when p.document_type = 'correction'
                    then p.vat_settlement_date
                    when p.document_type in ('advance', 'settlement')
                    then coalesce(p.received_date, p.sale_date, p.issue_date)
                    else coalesce(p.sale_date, p.issue_date) end) is not null
          and p.base_net_minor is not null and p.base_gross_minor is not null
        order by date`,
      [organizationId],
    );
    for (const row of purchases.rows as Record<string, unknown>[]) {
      const key = counterpartyKey(
        (row.seller_nip as string | null) ?? null,
        (row.seller_name as string | null) ?? null,
      );
      if (row.document_type === "correction") {
        if (Number(row.gross_minor) === 0 && Number(row.net_minor) === 0) continue;
        drafts.push(
          purchaseCorrectionProposal({
            documentId: row.document_id as string,
            evidenceId: row.evidence_id as string,
            invoiceNumber: (row.invoice_number as string | null) ?? null,
            correctedInvoiceNumber:
              (row.corrected_invoice_number as string | null) ?? null,
            sellerName: (row.seller_name as string | null) ?? null,
            sellerNip: (row.seller_nip as string | null) ?? null,
            date: row.date as string,
            netMinor: Number(row.net_minor),
            vatMinor: Number(row.vat_minor ?? 0),
            grossMinor: Number(row.gross_minor),
            learnedAccountCode: key ? (rules.get(key) ?? null) : null,
          }),
        );
        continue;
      }
      if (row.document_type === "advance") {
        drafts.push(
          purchaseAdvanceProposal({
            documentId: row.document_id as string,
            evidenceId: row.evidence_id as string,
            invoiceNumber: (row.invoice_number as string | null) ?? null,
            sellerName: (row.seller_name as string | null) ?? null,
            sellerNip: (row.seller_nip as string | null) ?? null,
            date: row.date as string,
            netMinor: Number(row.net_minor),
            vatMinor: Number(row.vat_minor ?? 0),
            grossMinor: Number(row.gross_minor),
          }),
        );
        continue;
      }
      if (row.document_type === "settlement") {
        const fullNet = Number(row.full_net_minor ?? row.net_minor);
        const priorNet = Math.max(
          0,
          Math.min(Number(row.prior_advance_net_minor ?? 0), fullNet),
        );
        drafts.push(
          purchaseSettlementProposal({
            documentId: row.document_id as string,
            evidenceId: row.evidence_id as string,
            invoiceNumber: (row.invoice_number as string | null) ?? null,
            sellerName: (row.seller_name as string | null) ?? null,
            sellerNip: (row.seller_nip as string | null) ?? null,
            date: row.date as string,
            fullNetMinor: fullNet,
            priorAdvanceNetMinor: priorNet,
            vatMinor: Number(row.vat_minor ?? 0),
            amountDueMinor: Number(row.gross_minor),
            // Goods received on PZ settle through 300, not a cost account.
            costAccountCode: row.has_pz ? "300" : "402",
          }),
        );
        continue;
      }
      drafts.push(
        purchaseInvoiceProposal({
          documentId: row.document_id as string,
          evidenceId: row.evidence_id as string,
          invoiceNumber: (row.invoice_number as string | null) ?? null,
          sellerName: (row.seller_name as string | null) ?? null,
          sellerNip: (row.seller_nip as string | null) ?? null,
          date: row.date as string,
          netMinor: Number(row.net_minor),
          vatMinor: Number(row.vat_minor ?? 0),
          grossMinor: Number(row.gross_minor),
          learnedAccountCode: key ? (rules.get(key) ?? null) : null,
          // PZ already debited Towary/Ma Rozliczenie zakupu: the invoice
          // settles 300 instead of debiting goods/cost a second time.
          costAccountOverride: row.has_pz ? "300" : null,
        }),
      );
    }

    const matches = await pool.query(
      `select m.id, m.transaction_id, m.sales_invoice_id, m.document_id,
              t.booking_date::text as booking_date, t.amount_minor,
              t.currency as tx_currency,
              fx.settled_pln_minor as fx_settled_pln_minor,
              t.counterparty_name, t.title, t.source_document_id,
              sd.evidence_id as statement_evidence_id,
              si.number as sales_number,
              pd.evidence_id as purchase_evidence_id,
              p.invoice_number as purchase_number
         from transaction_matches m
         join bank_transactions t on t.id = m.transaction_id
         left join documents sd on sd.id = t.source_document_id
         left join sales_invoices si on si.id = m.sales_invoice_id
         left join documents pd on pd.id = m.document_id
         left join purchase_invoice_data p on p.document_id = m.document_id
         left join fx_differences fx
           on fx.organization_id = m.organization_id
          and fx.transaction_id = t.id
        where m.organization_id = $1 and m.status = 'confirmed'
        order by t.booking_date`,
      [organizationId],
    );
    const matchedTransactionIds = new Set<string>();
    for (const row of matches.rows as Record<string, unknown>[]) {
      matchedTransactionIds.add(row.transaction_id as string);
      const isSales = row.sales_invoice_id !== null;
      // Foreign-currency payment: book the PLN settlement value from the
      // realized FX difference record, never the foreign minor units as
      // grosze. Without that record (missing NBP rate) skip the proposal.
      const txCurrency = (row.tx_currency as string | null) ?? "PLN";
      if (txCurrency !== "PLN" && row.fx_settled_pln_minor === null) continue;
      const amountPlnMinor =
        txCurrency === "PLN"
          ? Number(row.amount_minor)
          : Math.sign(Number(row.amount_minor)) *
            Math.abs(Number(row.fx_settled_pln_minor));
      drafts.push(
        bankMatchProposal({
          matchId: row.id as string,
          transactionId: row.transaction_id as string,
          bookingDate: row.booking_date as string,
          amountMinor: amountPlnMinor,
          counterpartyName: (row.counterparty_name as string | null) ?? null,
          title: (row.title as string) ?? "",
          matchedKind: isSales ? "sales-invoice" : "purchase-document",
          matchedLabel: isSales
            ? `Faktura ${row.sales_number as string}`
            : `Faktura zakupowa ${(row.purchase_number as string | null) ?? (row.purchase_evidence_id as string | null) ?? ""}`.trim(),
          matchedDocumentId: (row.document_id as string | null) ?? null,
          matchedEvidenceId:
            (row.purchase_evidence_id as string | null) ?? null,
          statementDocumentId:
            (row.source_document_id as string | null) ?? null,
          statementEvidenceId:
            (row.statement_evidence_id as string | null) ?? null,
        }),
      );
    }

    const categorized = await pool.query(
      `select t.id, t.booking_date::text as booking_date, t.amount_minor,
              t.counterparty_name, t.title, t.category, t.source_document_id,
              sd.evidence_id as statement_evidence_id
         from bank_transactions t
         left join documents sd on sd.id = t.source_document_id
        where t.organization_id = $1
          and t.currency = 'PLN'
          and t.category in ('zus', 'tax_office', 'bank_fees')
        order by t.booking_date`,
      [organizationId],
    );
    for (const row of categorized.rows as Record<string, unknown>[]) {
      if (matchedTransactionIds.has(row.id as string)) continue;
      const common = {
        transactionId: row.id as string,
        bookingDate: row.booking_date as string,
        amountMinor: Number(row.amount_minor),
        counterpartyName: (row.counterparty_name as string | null) ?? null,
        title: (row.title as string) ?? "",
        statementDocumentId: (row.source_document_id as string | null) ?? null,
        statementEvidenceId:
          (row.statement_evidence_id as string | null) ?? null,
      };
      drafts.push(
        row.category === "bank_fees"
          ? bankFeeProposal(common)
          : publicLawProposal({
              ...common,
              category: row.category as "zus" | "tax_office",
            }),
      );
    }

    const fxRows = await pool.query(
      `select f.id, f.transaction_id, f.currency, f.amount_minor,
              f.booked_rate_micro, f.settlement_rate_micro,
              f.difference_pln_minor, f.direction,
              f.debit_account, f.credit_account,
              t.booking_date::text as booking_date
         from fx_differences f
         join bank_transactions t on t.id = f.transaction_id
        where f.organization_id = $1 and f.status = 'proposed'
          and f.direction in ('gain', 'loss')
        order by t.booking_date`,
      [organizationId],
    );
    for (const row of fxRows.rows as Record<string, unknown>[]) {
      drafts.push(
        fxDifferenceProposal({
          fxDifferenceId: row.id as string,
          transactionId: row.transaction_id as string,
          bookingDate: row.booking_date as string,
          currency: row.currency as string,
          amountMinor: Number(row.amount_minor),
          differencePlnMinor: Number(row.difference_pln_minor),
          direction: row.direction as "gain" | "loss",
          debitAccount: row.debit_account as string,
          creditAccount: row.credit_account as string,
          bookedRateMicro: Number(row.booked_rate_micro),
          settlementRateMicro: Number(row.settlement_rate_micro),
        }),
      );
    }
  }

  let created = 0;
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const draft of drafts) {
      if (await insertProposal(client, organizationId, draft)) created += 1;
    }
    await appendAudit(client, {
      organizationId,
      actor: input.actorUserId,
      action: "accounting.proposals.generated",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: { created: String(created), considered: String(drafts.length) },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { created, considered: drafts.length };
}

export async function listProposals(
  pool: Pool,
  organizationId: string,
  status: string | null,
): Promise<ProposalView[]> {
  const { rows } = await pool.query(
    `select * from posting_proposals
      where organization_id = $1 and ($2::text is null or status = $2)
      order by created_at desc limit 300`,
    [organizationId, status],
  );
  return (rows as Record<string, unknown>[]).map(toProposalView);
}

/* ------------------------------ Booking ------------------------------- */

async function ensureOpenPeriod(
  client: PoolClient,
  organizationId: string,
  period: string,
): Promise<void> {
  const { rows } = await client.query(
    `select closed_at from accounting_periods
      where organization_id = $1 and period = $2 for update`,
    [organizationId, period],
  );
  if (rows.length === 0) {
    await client.query(
      `insert into accounting_periods (organization_id, period)
       values ($1, $2) on conflict do nothing`,
      [organizationId, period],
    );
    return;
  }
  if ((rows[0] as { closed_at: string | Date | null }).closed_at !== null) {
    throw new AccountingError(
      `Okres ${period} jest zamknięty — księgowanie jest niemożliwe. Korekty wykonuje się wpisem odwracającym w otwartym okresie.`,
      409,
    );
  }
}

async function insertJournalEntry(
  client: PoolClient,
  input: {
    organizationId: string;
    period: string;
    entryDate: string;
    description: string;
    lines: readonly JournalLine[];
    evidence: readonly { kind: string; id: string }[];
    sourceType: string;
    sourceId: string;
    actorUserId: string;
    reversesEntryId?: string | null;
  },
): Promise<string> {
  const validation = validateJournalEntry(
    {
      organizationId: input.organizationId,
      period: input.period,
      description: input.description,
      currency: "PLN",
      lines: input.lines,
      evidenceIds: input.evidence.map((e) => e.id),
    },
    new Set([input.period]),
  );
  if (!validation.ok) {
    throw new AccountingError(
      `Wpis nie przeszedł walidacji księgowej: ${validation.errors.join("; ")}`,
    );
  }
  const { rows } = await client.query(
    `insert into journal_entries
       (organization_id, period, entry_date, description, currency, status,
        reverses_entry_id, source_type, source_id, created_by, posted_at)
     values ($1,$2,$3,$4,'PLN','posted',$5,$6,$7,$8,now())
     returning id`,
    [
      input.organizationId,
      input.period,
      input.entryDate,
      input.description,
      input.reversesEntryId ?? null,
      input.sourceType,
      input.sourceId,
      input.actorUserId,
    ],
  );
  const entryId = (rows[0] as { id: string }).id;
  for (const line of input.lines) {
    await client.query(
      `insert into journal_lines
         (entry_id, organization_id, account_code, debit_minor, credit_minor)
       values ($1,$2,$3,$4,$5)`,
      [
        entryId,
        input.organizationId,
        line.accountCode,
        line.debitMinor,
        line.creditMinor,
      ],
    );
  }
  const documentIds = new Set(
    input.evidence.filter((e) => e.kind === "document").map((e) => e.id),
  );
  for (const documentId of documentIds) {
    await client.query(
      `insert into journal_entry_evidence (entry_id, document_id)
       values ($1, $2) on conflict do nothing`,
      [entryId, documentId],
    );
  }
  return entryId;
}

export async function approveProposal(
  pool: Pool,
  input: {
    organizationId: string;
    proposalId: string;
    actorUserId: string;
    costAccountCode?: string | null;
  },
): Promise<ProposalView> {
  await seedAccounts(pool, input.organizationId);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select * from posting_proposals
        where organization_id = $1 and id = $2 for update`,
      [input.organizationId, input.proposalId],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      await client.query("rollback");
      throw new AccountingError("Nie znaleziono propozycji dekretacji.", 404);
    }
    if (row.status === "posted") {
      await client.query("rollback");
      throw new AccountingError("Propozycja jest już zaksięgowana.", 409);
    }
    if (row.status !== "proposed") {
      await client.query("rollback");
      throw new AccountingError(
        `Propozycji w statusie ${row.status as string} nie można zatwierdzić.`,
        409,
      );
    }

    let lines = row.lines as JournalLine[];
    const originalCostAccount = (row.cost_account_code as string | null) ?? null;
    let costAccountChanged = false;
    if (
      input.costAccountCode &&
      originalCostAccount &&
      input.costAccountCode !== originalCostAccount
    ) {
      const { rows: accountRows } = await client.query(
        `select code from accounts
          where organization_id = $1 and code = $2 and is_active`,
        [input.organizationId, input.costAccountCode],
      );
      if (accountRows.length === 0) {
        await client.query("rollback");
        throw new AccountingError(
          `Konto ${input.costAccountCode} nie istnieje w planie kont organizacji.`,
        );
      }
      lines = lines.map((line) =>
        line.accountCode === originalCostAccount
          ? { ...line, accountCode: input.costAccountCode as string }
          : line,
      );
      costAccountChanged = true;
    }
    const finalCostAccount = costAccountChanged
      ? (input.costAccountCode as string)
      : originalCostAccount;

    // Every line account must exist in the chart (FK would catch it, but
    // a Polish message beats a constraint error).
    const codes = [...new Set(lines.map((l) => l.accountCode))];
    const { rows: existing } = await client.query(
      `select code from accounts
        where organization_id = $1 and code = any($2::text[])`,
      [input.organizationId, codes],
    );
    if (existing.length !== codes.length) {
      await client.query("rollback");
      throw new AccountingError(
        "Propozycja odwołuje się do konta spoza planu kont organizacji.",
      );
    }

    const period = row.period as string;
    await ensureOpenPeriod(client, input.organizationId, period);
    const evidence = (row.evidence as { kind: string; id: string }[]) ?? [];
    const entryId = await insertJournalEntry(client, {
      organizationId: input.organizationId,
      period,
      entryDate:
        row.entry_date instanceof Date
          ? row.entry_date.toISOString().slice(0, 10)
          : String(row.entry_date).slice(0, 10),
      description: row.description as string,
      lines,
      evidence,
      sourceType: row.source_type as string,
      sourceId: row.source_id as string,
      actorUserId: input.actorUserId,
    });

    const { rows: updated } = await client.query(
      `update posting_proposals
          set status = 'posted', journal_entry_id = $3, lines = $4,
              cost_account_code = $5, decided_by = $6, decided_at = now(),
              updated_at = now()
        where organization_id = $1 and id = $2
        returning *`,
      [
        input.organizationId,
        input.proposalId,
        entryId,
        JSON.stringify(lines),
        finalCostAccount,
        input.actorUserId,
      ],
    );

    // Learned counterparty rule: explicit, visible, deletable.
    const counterpartyKeyValue = (row.counterparty_key as string | null) ?? null;
    if (
      row.source_type === "purchase-invoice" &&
      counterpartyKeyValue &&
      finalCostAccount
    ) {
      await client.query(
        `insert into posting_rules
           (organization_id, counterparty_key, counterparty_label,
            cost_account_code, created_by)
         values ($1,$2,$3,$4,$5)
         on conflict (organization_id, counterparty_key) do update set
           counterparty_label = excluded.counterparty_label,
           cost_account_code = excluded.cost_account_code,
           updated_at = now()`,
        [
          input.organizationId,
          counterpartyKeyValue,
          (row.counterparty_label as string | null) ?? null,
          finalCostAccount,
          input.actorUserId,
        ],
      );
    }

    await recordExperience(
      client,
      input.organizationId,
      postingOutcomeExperience({
        proposalId: input.proposalId,
        sourceType: row.source_type as string,
        description: row.description as string,
        decision: "posted",
        costAccountCode: finalCostAccount,
        costAccountChanged,
      }),
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "accounting.proposal.posted",
      subject: input.proposalId,
      occurredAt: new Date().toISOString(),
      details: { journalEntryId: entryId, period },
    });
    await client.query("commit");
    return toProposalView(updated[0] as Record<string, unknown>);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function rejectProposal(
  pool: Pool,
  input: {
    organizationId: string;
    proposalId: string;
    actorUserId: string;
    reason: string;
  },
): Promise<ProposalView> {
  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new AccountingError("Podaj powód odrzucenia propozycji.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update posting_proposals
          set status = 'rejected', rejection_reason = $3, decided_by = $4,
              decided_at = now(), updated_at = now()
        where organization_id = $1 and id = $2 and status = 'proposed'
        returning *`,
      [input.organizationId, input.proposalId, reason, input.actorUserId],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      await client.query("rollback");
      throw new AccountingError(
        "Nie znaleziono oczekującej propozycji dekretacji.",
        404,
      );
    }
    await recordExperience(
      client,
      input.organizationId,
      postingOutcomeExperience({
        proposalId: input.proposalId,
        sourceType: row.source_type as string,
        description: row.description as string,
        decision: "rejected",
        rejectionReason: reason,
        costAccountCode: (row.cost_account_code as string | null) ?? null,
      }),
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "accounting.proposal.rejected",
      subject: input.proposalId,
      occurredAt: new Date().toISOString(),
      details: { reason },
    });
    await client.query("commit");
    return toProposalView(row);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- Journal ------------------------------ */

export interface JournalEntryView {
  readonly id: string;
  readonly period: string;
  readonly entryDate: string | null;
  readonly description: string;
  readonly status: string;
  readonly sourceType: string | null;
  readonly reversesEntryId: string | null;
  readonly reversedByEntryId: string | null;
  readonly lines: readonly (JournalLine & { accountName: string })[];
  readonly totalMinor: number;
  readonly createdAt: string;
}

export async function listJournalEntries(
  pool: Pool,
  organizationId: string,
  period: string | null,
): Promise<JournalEntryView[]> {
  const { rows } = await pool.query(
    // Linie jako podzapytanie skorelowane zamiast json_agg + filter:
    // przenośne między PostgreSQL a D1 (port D1, docs/D1_PORT.md),
    // semantyka ta sama (brak linii = '[]').
    `select e.id, e.period, e.entry_date, e.description, e.status,
            e.source_type, e.reverses_entry_id, e.reversed_by_entry_id,
            e.created_at,
            coalesce((select json_agg(json_build_object(
              'accountCode', l.account_code,
              'accountName', coalesce(a.name, l.account_code),
              'debitMinor', l.debit_minor,
              'creditMinor', l.credit_minor)
              order by l.account_code)
              from journal_lines l
              left join accounts a
                on a.organization_id = e.organization_id
               and a.code = l.account_code
             where l.entry_id = e.id), '[]'::json) as lines
       from journal_entries e
      where e.organization_id = $1 and ($2::text is null or e.period = $2)
      order by e.entry_date desc nulls last, e.created_at desc
      limit 300`,
    [organizationId, period],
  );
  return (rows as Record<string, unknown>[]).map((row) => {
    const lines = (row.lines as (JournalLine & { accountName: string })[]).map(
      (line) => ({
        ...line,
        debitMinor: Number(line.debitMinor),
        creditMinor: Number(line.creditMinor),
      }),
    );
    return {
      id: row.id as string,
      period: row.period as string,
      entryDate: row.entry_date
        ? row.entry_date instanceof Date
          ? row.entry_date.toISOString().slice(0, 10)
          : String(row.entry_date).slice(0, 10)
        : null,
      description: row.description as string,
      status: row.status as string,
      sourceType: (row.source_type as string | null) ?? null,
      reversesEntryId: (row.reverses_entry_id as string | null) ?? null,
      reversedByEntryId: (row.reversed_by_entry_id as string | null) ?? null,
      lines,
      totalMinor: lines.reduce((s, l) => s + l.debitMinor, 0),
      createdAt: new Date(row.created_at as string | Date).toISOString(),
    };
  });
}

export async function reverseJournalEntry(
  pool: Pool,
  input: {
    organizationId: string;
    entryId: string;
    actorUserId: string;
    reason: string;
  },
): Promise<{ reversalId: string; period: string }> {
  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new AccountingError("Podaj powód korekty (wpisu odwracającego).");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select * from journal_entries
        where organization_id = $1 and id = $2 for update`,
      [input.organizationId, input.entryId],
    );
    const entry = rows[0] as Record<string, unknown> | undefined;
    if (!entry) {
      await client.query("rollback");
      throw new AccountingError("Nie znaleziono wpisu księgowego.", 404);
    }
    if (entry.status === "reversed" || entry.reversed_by_entry_id) {
      await client.query("rollback");
      throw new AccountingError("Wpis został już odwrócony.", 409);
    }
    if (entry.reverses_entry_id) {
      await client.query("rollback");
      throw new AccountingError(
        "Wpisu odwracającego nie odwraca się ponownie — zaksięguj nowy wpis korygujący.",
        409,
      );
    }
    const { rows: lineRows } = await client.query(
      `select account_code, debit_minor, credit_minor from journal_lines
        where entry_id = $1`,
      [input.entryId],
    );
    const lines = reversalLines(
      (lineRows as Record<string, unknown>[]).map((row) => ({
        accountCode: row.account_code as string,
        debitMinor: Number(row.debit_minor),
        creditMinor: Number(row.credit_minor),
      })),
    );
    const { rows: evidenceRows } = await client.query(
      `select document_id from journal_entry_evidence where entry_id = $1`,
      [input.entryId],
    );
    const evidence = (evidenceRows as Record<string, unknown>[]).map(
      (row) => ({ kind: "document", id: row.document_id as string }),
    );
    if (evidence.length === 0) {
      evidence.push({ kind: "journal-entry", id: input.entryId });
    }

    // Reversal lands in the original period when still open, otherwise in
    // the current period — a closed period is never edited.
    const originalPeriod = entry.period as string;
    const { rows: periodRows } = await client.query(
      `select closed_at from accounting_periods
        where organization_id = $1 and period = $2`,
      [input.organizationId, originalPeriod],
    );
    const originalClosed =
      periodRows.length > 0 &&
      (periodRows[0] as { closed_at: unknown }).closed_at !== null;
    const today = new Date().toISOString().slice(0, 10);
    // When the original period is closed, the reversal goes to the first
    // open period from the current month onward (the current month itself
    // may already be closed).
    let period = originalPeriod;
    if (originalClosed) {
      period = today.slice(0, 7) > originalPeriod ? today.slice(0, 7) : originalPeriod;
      for (let guard = 0; guard < 36; guard += 1) {
        const { rows: check } = await client.query(
          `select closed_at from accounting_periods
            where organization_id = $1 and period = $2`,
          [input.organizationId, period],
        );
        if (check.length === 0 || (check[0] as { closed_at: unknown }).closed_at === null) {
          break;
        }
        const [y, m] = period.split("-").map(Number) as [number, number];
        period = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
      }
    }
    const entryDate = originalClosed
      ? today.slice(0, 7) === period
        ? today
        : `${period}-01`
      : entry.entry_date
        ? entry.entry_date instanceof Date
          ? entry.entry_date.toISOString().slice(0, 10)
          : String(entry.entry_date).slice(0, 10)
        : today;
    await ensureOpenPeriod(client, input.organizationId, period);
    const reversalId = await insertJournalEntry(client, {
      organizationId: input.organizationId,
      period,
      entryDate,
      description: `Korekta (odwrócenie): ${entry.description as string} — ${reason}`,
      lines,
      evidence,
      sourceType: "reversal",
      sourceId: input.entryId,
      actorUserId: input.actorUserId,
      reversesEntryId: input.entryId,
    });
    await client.query(
      `update journal_entries
          set status = 'reversed', reversed_by_entry_id = $3
        where organization_id = $1 and id = $2`,
      [input.organizationId, input.entryId, reversalId],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "accounting.journal.reversed",
      subject: input.entryId,
      occurredAt: new Date().toISOString(),
      details: { reversalId, period, reason },
    });
    await client.query("commit");
    return { reversalId, period };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- Periods ------------------------------ */

export interface PeriodView {
  readonly period: string;
  readonly closedAt: string | null;
  readonly entriesCount: number;
  readonly proposedCount: number;
}

export async function listPeriods(
  pool: Pool,
  organizationId: string,
): Promise<PeriodView[]> {
  const { rows } = await pool.query(
    `select p.period, p.closed_at,
            (select count(*) from journal_entries e
              where e.organization_id = p.organization_id
                and e.period = p.period) as entries_count,
            (select count(*) from posting_proposals pp
              where pp.organization_id = p.organization_id
                and pp.period = p.period and pp.status = 'proposed')
              as proposed_count
       from accounting_periods p
      where p.organization_id = $1
      order by p.period desc`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    period: row.period as string,
    closedAt: row.closed_at
      ? new Date(row.closed_at as string | Date).toISOString()
      : null,
    entriesCount: Number(row.entries_count),
    proposedCount: Number(row.proposed_count),
  }));
}

export async function closePeriod(
  pool: Pool,
  input: {
    organizationId: string;
    period: string;
    actorUserId: string;
    force: boolean;
  },
): Promise<PeriodView> {
  if (!/^\d{4}-\d{2}$/.test(input.period)) {
    throw new AccountingError("Okres musi mieć format RRRR-MM.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into accounting_periods (organization_id, period)
       values ($1, $2) on conflict do nothing`,
      [input.organizationId, input.period],
    );
    const { rows } = await client.query(
      `select closed_at from accounting_periods
        where organization_id = $1 and period = $2 for update`,
      [input.organizationId, input.period],
    );
    if ((rows[0] as { closed_at: unknown }).closed_at !== null) {
      await client.query("rollback");
      throw new AccountingError(`Okres ${input.period} jest już zamknięty.`, 409);
    }
    const { rows: proposed } = await client.query(
      `select count(*) as count from posting_proposals
        where organization_id = $1 and period = $2 and status = 'proposed'`,
      [input.organizationId, input.period],
    );
    const proposedCount = Number(
      (proposed[0] as { count: string }).count,
    );
    if (proposedCount > 0 && !input.force) {
      await client.query("rollback");
      throw new AccountingError(
        `W okresie ${input.period} jest ${proposedCount} niezatwierdzonych propozycji dekretacji. Rozstrzygnij je albo zamknij okres świadomie (force).`,
        409,
      );
    }
    // Balance control: every entry in the period must balance.
    const { rows: balance } = await client.query(
      `select coalesce(sum(l.debit_minor), 0) as debit,
              coalesce(sum(l.credit_minor), 0) as credit
         from journal_lines l
         join journal_entries e on e.id = l.entry_id
        where e.organization_id = $1 and e.period = $2`,
      [input.organizationId, input.period],
    );
    const debit = Number((balance[0] as { debit: string }).debit);
    const credit = Number((balance[0] as { credit: string }).credit);
    if (debit !== credit) {
      await client.query("rollback");
      throw new AccountingError(
        `Okres ${input.period} nie bilansuje się (Wn ${debit} gr ≠ Ma ${credit} gr) — zamknięcie zablokowane.`,
        409,
      );
    }
    await client.query(
      `update accounting_periods
          set closed_at = now(), closed_by = $3
        where organization_id = $1 and period = $2`,
      [input.organizationId, input.period, input.actorUserId],
    );
    // Open the next period so booking can continue.
    const [year, month] = input.period.split("-").map(Number) as [number, number];
    const next =
      month === 12
        ? `${year + 1}-01`
        : `${year}-${String(month + 1).padStart(2, "0")}`;
    await client.query(
      `insert into accounting_periods (organization_id, period)
       values ($1, $2) on conflict do nothing`,
      [input.organizationId, next],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "accounting.period.closed",
      subject: input.period,
      occurredAt: new Date().toISOString(),
      details: {
        proposedCount: String(proposedCount),
        forced: String(input.force),
        nextPeriod: next,
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const periods = await listPeriods(pool, input.organizationId);
  const closed = periods.find((p) => p.period === input.period);
  if (!closed) throw new AccountingError("Nie znaleziono okresu.", 404);
  return closed;
}

/* ------------------------------- Registers ----------------------------- */

const FA_RATE_BY_FIELD: Record<string, string> = {
  "1": "23",
  "2": "8",
  "3": "5",
  "6_1": "0",
  "6_2": "0",
  "6_3": "0",
  "7": "zw",
};

function aggregateConvertedLines(rows: Record<string, unknown>[]): VatRateTotal[] {
  const byRate = new Map<string, { rate: string; netMinor: number; vatMinor: number }>();
  // Correction lines are the after-state: subtract the before snapshot
  // once per correction invoice so register rate totals are differences.
  const beforeSubtracted = new Set<string>();
  for (const row of rows) {
    if (row.document_type === "correction" && !beforeSubtracted.has(row.invoice_id as string)) {
      beforeSubtracted.add(row.invoice_id as string);
      const currency = (row.currency as string | null) ?? "PLN";
      const fx = row.fx_rate_micro === null ? null : Number(row.fx_rate_micro);
      const convert = (amount: number) =>
        currency === "PLN" || !fx ? amount : Math.round((amount * fx) / 1_000_000);
      const summaries = (row.correction_before as {
        summaries?: { vatRate: string; netMinor: number; vatMinor: number }[];
      } | null)?.summaries ?? [];
      for (const summary of summaries) {
        const current = byRate.get(summary.vatRate) ??
          { rate: summary.vatRate, netMinor: 0, vatMinor: 0 };
        current.netMinor -= convert(summary.netMinor);
        current.vatMinor -= convert(summary.vatMinor);
        byRate.set(summary.vatRate, current);
      }
    }
  }
  for (const row of rows) {
    const rate = row.vat_rate as string;
    const currency = (row.currency as string | null) ?? "PLN";
    const fx = row.fx_rate_micro === null ? null : Number(row.fx_rate_micro);
    const convert = (amount: number) =>
      currency === "PLN" || !fx
        ? amount
        : Math.round((amount * fx) / 1_000_000);
    const current = byRate.get(rate) ?? { rate, netMinor: 0, vatMinor: 0 };
    current.netMinor += convert(Number(row.net_minor));
    current.vatMinor += convert(Number(row.vat_minor));
    byRate.set(rate, current);
  }
  return [...byRate.values()];
}

function purchaseBreakdown(
  raw: Record<string, number> | null,
  netMinor: number,
  vatMinor: number,
): VatRateTotal[] {
  if (raw && Object.keys(raw).length > 0) {
    const byRate = new Map<string, { rate: string; netMinor: number; vatMinor: number }>();
    for (const [field, amount] of Object.entries(raw)) {
      const match = /^P_(13|14)_(.+)$/.exec(field);
      if (!match) continue;
      const rate = FA_RATE_BY_FIELD[match[2] as string] ?? "inna";
      const current = byRate.get(rate) ?? { rate, netMinor: 0, vatMinor: 0 };
      if (match[1] === "13") current.netMinor += Number(amount);
      else current.vatMinor += Number(amount);
      byRate.set(rate, current);
    }
    if (byRate.size > 0) return [...byRate.values()];
  }
  // PDF extraction stores a single-rate breakdown in the same FA field
  // shape; when absent, the implied rate is labelled, never invented.
  return [
    { rate: impliedVatRate(netMinor, vatMinor), netMinor, vatMinor },
  ];
}

export interface RegistersResult {
  readonly period: string;
  readonly vatSales: ReturnType<typeof aggregateVatRegister>;
  readonly vatPurchases: ReturnType<typeof aggregateVatRegister>;
  readonly vatDifferenceMinor: number;
  readonly taxEngineVat: {
    readonly payableMinor: number | null;
    readonly excessMinor: number;
    readonly differenceMinor: number;
    readonly consistent: boolean;
  } | null;
  readonly kpir: ReturnType<typeof aggregateKpir> | null;
  readonly trialBalance: ReturnType<typeof trialBalance>;
  readonly periodResult: ReturnType<typeof periodResult>;
  readonly receivables: {
    readonly items: readonly OpenItem[];
    readonly aging: ReturnType<typeof agingBuckets>;
    readonly totalOpenMinor: number;
  };
  readonly payables: {
    readonly items: readonly OpenItem[];
    readonly aging: ReturnType<typeof agingBuckets>;
    readonly totalOpenMinor: number;
  };
}

export async function loadRegisters(
  pool: Pool,
  organizationId: string,
  period: string,
): Promise<RegistersResult> {
  if (!/^\d{4}-\d{2}$/.test(period)) {
    throw new AccountingError("Okres musi mieć format RRRR-MM.");
  }
  await seedAccounts(pool, organizationId);
  const org = await orgKindRegime(pool, organizationId);
  const start = `${period}-01`;
  const [year, month] = period.split("-").map(Number) as [number, number];
  const end =
    month === 12
      ? `${year + 1}-01-01`
      : `${year}-${String(month + 1).padStart(2, "0")}-01`;

  const [salesRows, salesLines, purchaseRows, journalLines, accounts] =
    await Promise.all([
      pool.query(
        `select i.id, i.number, i.buyer_name, i.buyer_nip,
                (case when i.document_type = 'correction'
                      then i.vat_settlement_date
                      when i.document_type = 'advance'
                      then coalesce(i.advance_received_date, i.issue_date)
                      else coalesce(i.sale_date, i.issue_date) end)::text as date,
                coalesce(i.base_net_minor, i.net_minor) as net_minor,
                coalesce(i.base_vat_minor, i.vat_minor) as vat_minor,
                coalesce(i.base_gross_minor, i.gross_minor) as gross_minor,
                i.status, i.document_type, i.correction_target_kind,
                (case
                   when i.document_type = 'advance' then 0
                   when i.document_type = 'settlement'
                     then coalesce(i.order_total_net_minor, i.net_minor)
                   when i.document_type = 'correction'
                        and i.correction_target_kind = 'advance' then 0
                   else coalesce(i.base_net_minor, i.net_minor) end)
                  as revenue_minor,
                d.evidence_id
           from sales_invoices i
           left join documents d on d.id = i.xml_document_id
          where i.organization_id = $1
            and ((i.document_type in ('invoice', 'advance', 'settlement')
                  and i.status in ('draft', 'sending', 'sent', 'accepted',
                                   'needs_reconciliation', 'imported'))
                 or (i.document_type = 'correction'
                     and i.status in ('accepted', 'issued_offline', 'imported')
                     and i.vat_settlement_date is not null))
            and (case when i.document_type = 'correction'
                      then i.vat_settlement_date
                      when i.document_type = 'advance'
                      then coalesce(i.advance_received_date, i.issue_date)
                      else coalesce(i.sale_date, i.issue_date) end) >= $2::date
            and (case when i.document_type = 'correction'
                      then i.vat_settlement_date
                      when i.document_type = 'advance'
                      then coalesce(i.advance_received_date, i.issue_date)
                      else coalesce(i.sale_date, i.issue_date) end) < $3::date
          order by date`,
        [organizationId, start, end],
      ),
      pool.query(
        `select l.vat_rate, l.net_minor, l.vat_minor,
                i.currency, i.fx_rate_micro, i.id as invoice_id,
                i.document_type, i.correction_before
           from sales_invoice_lines l
           join sales_invoices i on i.id = l.invoice_id
          where i.organization_id = $1
            and i.vat_treatment <> 'oss'
            and ((i.document_type in ('invoice', 'advance', 'settlement')
                  and i.status in ('draft', 'sending', 'sent', 'accepted',
                                   'needs_reconciliation', 'imported'))
                 or (i.document_type = 'correction'
                     and i.status in ('accepted', 'issued_offline', 'imported')
                     and i.vat_settlement_date is not null))
            and (case when i.document_type = 'correction'
                      then i.vat_settlement_date
                      when i.document_type = 'advance'
                      then coalesce(i.advance_received_date, i.issue_date)
                      else coalesce(i.sale_date, i.issue_date) end) >= $2::date
            and (case when i.document_type = 'correction'
                      then i.vat_settlement_date
                      when i.document_type = 'advance'
                      then coalesce(i.advance_received_date, i.issue_date)
                      else coalesce(i.sale_date, i.issue_date) end) < $3::date
          `,
        [organizationId, start, end],
      ),
      pool.query(
        `select p.document_id, d.evidence_id, p.invoice_number, p.seller_name,
                p.seller_nip, p.document_type,
                (case when p.document_type = 'correction'
                      then p.vat_settlement_date
                      when p.document_type in ('advance', 'settlement')
                      then coalesce(p.received_date, p.sale_date, p.issue_date)
                      else coalesce(p.sale_date, p.issue_date) end)::text as date,
                p.base_net_minor as net_minor, p.base_vat_minor as vat_minor,
                p.base_gross_minor as gross_minor, p.vat_breakdown,
                (case
                   when p.document_type = 'advance' then 0
                   when p.document_type = 'settlement'
                     then coalesce(p.full_net_minor, p.base_net_minor, 0)
                   else coalesce(p.base_net_minor, 0) end) as cost_minor,
                p.currency, p.fx_rate_micro
           from purchase_invoice_data p
           join documents d on d.id = p.document_id
          where p.organization_id = $1 and p.extraction_status = 'extracted'
            and p.review_status = 'confirmed'
            and p.base_gross_minor is not null
            and (case when p.document_type = 'correction'
                      then p.vat_settlement_date
                      when p.document_type in ('advance', 'settlement')
                      then coalesce(p.received_date, p.sale_date, p.issue_date)
                      else coalesce(p.sale_date, p.issue_date) end) >= $2::date
            and (case when p.document_type = 'correction'
                      then p.vat_settlement_date
                      when p.document_type in ('advance', 'settlement')
                      then coalesce(p.received_date, p.sale_date, p.issue_date)
                      else coalesce(p.sale_date, p.issue_date) end) < $3::date
          order by date`,
        [organizationId, start, end],
      ),
      pool.query(
        `select l.account_code, l.debit_minor, l.credit_minor
           from journal_lines l
           join journal_entries e on e.id = l.entry_id
          where e.organization_id = $1 and e.period = $2
            and e.status in ('posted', 'reversed')`,
        [organizationId, period],
      ),
      pool.query(
        `select code, name, kind from accounts where organization_id = $1`,
        [organizationId],
      ),
    ]);

  const vatSales = aggregateVatRegister(
    (salesRows.rows as Record<string, unknown>[]).map(
      (row): VatRegisterRow => ({
        date: row.date as string,
        number: row.number as string,
        counterpartyName: row.buyer_name as string,
        counterpartyNip: (row.buyer_nip as string | null) ?? null,
        netMinor: Number(row.net_minor),
        vatMinor: Number(row.vat_minor),
        grossMinor: Number(row.gross_minor),
        source:
          row.document_type === "correction"
            ? `faktura korygująca (${row.status as string})`
            : row.document_type === "advance"
              ? `faktura zaliczkowa ZAL (${row.status as string})`
              : row.document_type === "settlement"
                ? `faktura rozliczeniowa ROZ (${row.status as string})`
                : `faktura sprzedażowa (${row.status as string})`,
        evidenceId: (row.evidence_id as string | null) ?? null,
        revenueMinor: Number(row.revenue_minor ?? row.net_minor),
      }),
    ),
    aggregateConvertedLines(salesLines.rows as Record<string, unknown>[]),
  );

  const purchaseRegisterRows: VatRegisterRow[] = [];
  const purchaseBreakdowns: VatRateTotal[] = [];
  for (const row of purchaseRows.rows as Record<string, unknown>[]) {
    const netMinor = Number(row.net_minor ?? 0);
    const vatMinor = Number(row.vat_minor ?? 0);
    purchaseRegisterRows.push({
      date: row.date as string,
      number: (row.invoice_number as string | null) ?? (row.evidence_id as string),
      counterpartyName: (row.seller_name as string | null) ?? null,
      counterpartyNip: (row.seller_nip as string | null) ?? null,
      netMinor,
      vatMinor,
      grossMinor: Number(row.gross_minor ?? netMinor + vatMinor),
      source:
        row.document_type === "correction"
          ? "korekta zakupowa (potwierdzona)"
          : row.document_type === "advance"
            ? "faktura zaliczkowa zakupowa ZAL (potwierdzona)"
            : row.document_type === "settlement"
              ? "faktura rozliczeniowa zakupowa ROZ (potwierdzona)"
              : "faktura zakupowa (potwierdzona ekstrakcja)",
      evidenceId: row.evidence_id as string,
      costMinor: Number(row.cost_minor ?? netMinor),
    });
    purchaseBreakdowns.push(
      ...purchaseBreakdown(
        row.currency === null || row.currency === "PLN"
          ? ((row.vat_breakdown as Record<string, number> | null) ?? null)
          : null,
        netMinor,
        vatMinor,
      ),
    );
  }
  const vatPurchases = aggregateVatRegister(
    purchaseRegisterRows,
    purchaseBreakdowns,
  );
  const vatDifferenceMinor = vatSales.totalVatMinor - vatPurchases.totalVatMinor;

  // Consistency with the Tax Engine calculation for the same period.
  let taxEngineVat: RegistersResult["taxEngineVat"] = null;
  try {
    const { calculateTax } = await import("@/server/tax/service");
    const context = await organizationContext(pool, organizationId);
    if (context) {
      const calculation = await calculateTax(pool, context, "vat", period);
      const payable = calculation.amountMinor;
      const excess = calculation.excessMinor ?? 0;
      const difference = (payable ?? 0) - excess;
      taxEngineVat = {
        payableMinor: payable,
        excessMinor: excess,
        differenceMinor: vatDifferenceMinor - difference,
        // Tax Engine rounds to full złoty; registers keep grosze.
        consistent: Math.abs(vatDifferenceMinor - difference) <= 100,
      };
    }
  } catch {
    taxEngineVat = null;
  }

  const accountList = (accounts.rows as Record<string, unknown>[]).map(
    (row) => ({
      code: row.code as string,
      name: row.name as string,
      kind: row.kind as string,
    }),
  );
  const lines = (journalLines.rows as Record<string, unknown>[]).map(
    (row) => ({
      accountCode: row.account_code as string,
      debitMinor: Number(row.debit_minor),
      creditMinor: Number(row.credit_minor),
    }),
  );

  // KPiR for JDG: posted entries first; when nothing is posted yet, fall
  // back to source documents with the source labelled explicitly.
  let kpir: RegistersResult["kpir"] = null;
  if (org.kind === "jdg") {
    const { rows: kpirRows } = await pool.query(
      `select e.entry_date::text as date, e.description, l.account_code,
              l.debit_minor, l.credit_minor, a.kind
         from journal_entries e
         join journal_lines l on l.entry_id = e.id
         join accounts a
           on a.organization_id = e.organization_id and a.code = l.account_code
        where e.organization_id = $1 and e.period = $2
          and e.status in ('posted', 'reversed')
          and a.kind in ('revenue', 'expense')
        order by e.entry_date, e.created_at`,
      [organizationId, period],
    );
    if (kpirRows.length > 0) {
      const byEntry = new Map<string, { date: string; description: string; revenueMinor: number; costMinor: number; source: string }>();
      for (const row of kpirRows as Record<string, unknown>[]) {
        const key = `${row.date as string}|${row.description as string}`;
        const current = byEntry.get(key) ?? {
          date: (row.date as string) ?? `${period}-01`,
          description: row.description as string,
          revenueMinor: 0,
          costMinor: 0,
          source: "wpis księgowy (zaksięgowany)",
        };
        if (row.kind === "revenue") {
          current.revenueMinor +=
            Number(row.credit_minor) - Number(row.debit_minor);
        } else {
          current.costMinor +=
            Number(row.debit_minor) - Number(row.credit_minor);
        }
        byEntry.set(key, current);
      }
      kpir = aggregateKpir([...byEntry.values()], [
        "zaksięgowane wpisy księgowe okresu",
      ]);
    } else {
      const assetDocs = await pool.query(
        `select source_evidence_id from fixed_assets
          where organization_id = $1 and source_evidence_id is not null`,
        [organizationId],
      ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
      const assetEvidence = new Set(
        assetDocs.rows.map((r) => r.source_evidence_id as string),
      );
      const depreciation = await pool.query(
        `select coalesce(sum(amount_minor), 0) as total
           from depreciation_entries
          where organization_id = $1 and track = 'tax' and period = $2`,
        [organizationId, period],
      ).catch(() => ({ rows: [{ total: 0 }] }));
      const depreciationMinor = Number(depreciation.rows[0].total);
      const rows: KpirRow[] = [
        ...vatSales.rows.map((row) => ({
          date: row.date,
          description: `Przychód: faktura ${row.number}`,
          revenueMinor: row.revenueMinor ?? row.netMinor,
          costMinor: 0,
          source: "faktura sprzedażowa (niezaksięgowana)",
        })),
        // A purchase capitalised as a fixed asset is not a KPiR cost;
        // its tax depreciation write-off below is.
        ...vatPurchases.rows
          .filter((row) => !assetEvidence.has(row.evidenceId ?? ""))
          .map((row) => ({
            date: row.date,
            description: `Koszt: faktura zakupowa ${row.number}`,
            revenueMinor: 0,
            costMinor: row.costMinor ?? row.netMinor,
            source: "faktura zakupowa (niezaksięgowana)",
          })),
        ...(depreciationMinor > 0
          ? [{
              date: `${period}-28`,
              description: "Amortyzacja podatkowa środków trwałych",
              revenueMinor: 0,
              costMinor: depreciationMinor,
              source: "ewidencja środków trwałych SALDO",
            }]
          : []),
      ];
      kpir = aggregateKpir(rows, [
        "dokumenty źródłowe okresu — brak zaksięgowanych wpisów; zaksięguj propozycje, aby KPiR opierała się na księgach",
      ]);
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const [receivableRows, payableRows] = await Promise.all([
    pool.query(
      `select i.number, i.buyer_name, i.buyer_nip,
              coalesce(i.payment_due_date, i.issue_date + 14)::text as due_date,
              i.gross_minor
              + coalesce((select sum(c.gross_minor) from sales_invoices c
                           where c.organization_id = i.organization_id
                             and c.correction_root_invoice_id = i.id
                             and c.status in ('accepted', 'issued_offline', 'imported')), 0)
              - coalesce(sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor > 0), 0)
                as open_minor
         from sales_invoices i
         left join transaction_matches m on m.sales_invoice_id = i.id
         left join bank_transactions t on t.id = m.transaction_id
        where i.organization_id = $1 and i.document_type in ('invoice', 'settlement')
          and i.status in ('sent', 'accepted', 'needs_reconciliation', 'draft', 'imported')
        group by i.id
       having i.gross_minor
              + coalesce((select sum(c.gross_minor) from sales_invoices c
                           where c.organization_id = i.organization_id
                             and c.correction_root_invoice_id = i.id
                             and c.status in ('accepted', 'issued_offline', 'imported')), 0)
              - coalesce(sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor > 0), 0) > 0
        order by due_date`,
      [organizationId],
    ),
    pool.query(
      `select p.invoice_number, p.seller_name, p.seller_nip,
              coalesce(p.sale_date, p.issue_date)::text as due_date,
              p.gross_minor
              + coalesce((select sum(c.gross_minor) from purchase_invoice_data c
                           where c.organization_id = p.organization_id
                             and c.original_document_id = p.document_id
                             and c.document_type = 'correction'
                             and c.review_status = 'confirmed'), 0)
              + coalesce(sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor < 0), 0)
                as open_minor,
              d.evidence_id
         from purchase_invoice_data p
         join documents d on d.id = p.document_id
         left join transaction_matches m on m.document_id = p.document_id
         left join bank_transactions t on t.id = m.transaction_id
        where p.organization_id = $1 and p.extraction_status = 'extracted'
          and p.document_type in ('invoice', 'settlement') and p.review_status = 'confirmed'
          and p.gross_minor is not null
        group by p.document_id, d.evidence_id
       having p.gross_minor
              + coalesce((select sum(c.gross_minor) from purchase_invoice_data c
                           where c.organization_id = p.organization_id
                             and c.original_document_id = p.document_id
                             and c.document_type = 'correction'
                             and c.review_status = 'confirmed'), 0)
              + coalesce(sum(t.amount_minor) filter (
                where m.status = 'confirmed' and t.amount_minor < 0), 0) > 0
        order by due_date nulls last`,
      [organizationId],
    ),
  ]);
  const receivableItems: OpenItem[] = (
    receivableRows.rows as Record<string, unknown>[]
  ).map((row) => ({
    counterpartyName: row.buyer_name as string,
    counterpartyNip: (row.buyer_nip as string | null) ?? null,
    number: row.number as string,
    dueDate: row.due_date as string,
    openMinor: Number(row.open_minor),
  }));
  const payableItems: OpenItem[] = (
    payableRows.rows as Record<string, unknown>[]
  ).map((row) => ({
    counterpartyName: (row.seller_name as string | null) ?? "Dostawca",
    counterpartyNip: (row.seller_nip as string | null) ?? null,
    number:
      (row.invoice_number as string | null) ?? (row.evidence_id as string),
    dueDate: (row.due_date as string | null) ?? today,
    openMinor: Number(row.open_minor),
  }));

  return {
    period,
    vatSales,
    vatPurchases,
    vatDifferenceMinor,
    taxEngineVat,
    kpir,
    trialBalance: trialBalance(accountList, lines),
    periodResult: periodResult(accountList, lines),
    receivables: {
      items: receivableItems,
      aging: agingBuckets(receivableItems, today),
      totalOpenMinor: receivableItems.reduce((s, i) => s + i.openMinor, 0),
    },
    payables: {
      items: payableItems,
      aging: agingBuckets(payableItems, today),
      totalOpenMinor: payableItems.reduce((s, i) => s + i.openMinor, 0),
    },
  };
}

export function registerCsv(
  registers: RegistersResult,
  kind: "vat-sales" | "vat-purchases" | "kpir" | "trial-balance",
): string {
  if (kind === "vat-sales" || kind === "vat-purchases") {
    const register =
      kind === "vat-sales" ? registers.vatSales : registers.vatPurchases;
    return toCsv(
      ["Data", "Numer", "Kontrahent", "NIP", "Netto (zł)", "VAT (zł)", "Brutto (zł)", "Źródło", "Evidence ID"],
      register.rows.map((row) => [
        row.date,
        row.number,
        row.counterpartyName,
        row.counterpartyNip,
        groszeToZloty(row.netMinor),
        groszeToZloty(row.vatMinor),
        groszeToZloty(row.grossMinor),
        row.source,
        row.evidenceId,
      ]),
    );
  }
  if (kind === "kpir") {
    if (!registers.kpir) {
      throw new AccountingError("KPiR dotyczy wyłącznie JDG.");
    }
    return toCsv(
      ["Data", "Opis", "Przychód (zł)", "Koszt (zł)", "Źródło"],
      registers.kpir.rows.map((row) => [
        row.date,
        row.description,
        groszeToZloty(row.revenueMinor),
        groszeToZloty(row.costMinor),
        row.source,
      ]),
    );
  }
  return toCsv(
    ["Konto", "Nazwa", "Obroty Wn (zł)", "Obroty Ma (zł)", "Saldo Wn (zł)", "Saldo Ma (zł)"],
    registers.trialBalance.rows.map((row) => [
      row.accountCode,
      row.accountName,
      groszeToZloty(row.debitTurnoverMinor),
      groszeToZloty(row.creditTurnoverMinor),
      groszeToZloty(Math.max(0, row.balanceMinor)),
      groszeToZloty(Math.max(0, -row.balanceMinor)),
    ]),
  );
}

/* --------------------------- Posting rules ---------------------------- */

export interface PostingRuleView {
  readonly counterpartyKey: string;
  readonly counterpartyLabel: string | null;
  readonly costAccountCode: string;
  readonly updatedAt: string;
}

export async function listPostingRules(
  pool: Pool,
  organizationId: string,
): Promise<PostingRuleView[]> {
  const { rows } = await pool.query(
    `select counterparty_key, counterparty_label, cost_account_code, updated_at
       from posting_rules where organization_id = $1
      order by counterparty_label nulls last, counterparty_key`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    counterpartyKey: row.counterparty_key as string,
    counterpartyLabel: (row.counterparty_label as string | null) ?? null,
    costAccountCode: row.cost_account_code as string,
    updatedAt: new Date(row.updated_at as string | Date).toISOString(),
  }));
}

export async function deletePostingRule(
  pool: Pool,
  input: { organizationId: string; counterpartyKey: string; actorUserId: string },
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await client.query(
      `delete from posting_rules
        where organization_id = $1 and counterparty_key = $2`,
      [input.organizationId, input.counterpartyKey],
    );
    if ((result.rowCount ?? 0) === 0) {
      await client.query("rollback");
      return false;
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "accounting.posting-rule.deleted",
      subject: input.counterpartyKey,
      occurredAt: new Date().toISOString(),
      details: {},
    });
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------- Agent ACCOUNTANT data ----------------------- */

export async function loadAccountingAgentContext(
  pool: Pool,
  organizationId: string,
  asOf: string,
) {
  const currentPeriod = asOf.slice(0, 7);
  const [proposals, unposted, periods, corrections] = await Promise.all([
    pool.query(
      `select id, description, created_at, period from posting_proposals
        where organization_id = $1 and status = 'proposed'
        order by created_at limit 100`,
      [organizationId],
    ),
    pool.query(
      `select p.document_id as id, d.evidence_id, d.received_at
         from purchase_invoice_data p
         join documents d on d.id = p.document_id
        where p.organization_id = $1 and p.extraction_status = 'extracted'
          and p.review_status = 'confirmed'
          and not exists (
            select 1 from posting_proposals pp
             where pp.organization_id = p.organization_id
               and pp.source_key in ('purchase-invoice:' || p.document_id::text,
                                     'purchase-correction:' || p.document_id::text)
               and pp.status in ('proposed', 'approved', 'posted'))
        order by d.received_at limit 100`,
      [organizationId],
    ),
    pool.query(
      `select kind, id, label, detail from (
         select 'sales-pending' as kind, i.id::text as id, i.number as label,
                i.status as detail, i.created_at as at
           from sales_invoices i
          where i.organization_id = $1 and i.document_type = 'correction'
            and i.status in ('draft', 'sending', 'sent', 'needs_reconciliation', 'error')
         union all
         select 'sales-unsettled', i.id::text, i.number,
                'brak potwierdzenia odbioru', i.created_at
           from sales_invoices i
          where i.organization_id = $1 and i.document_type = 'correction'
            and i.status = 'issued_offline' and i.vat_settlement_date is null
         union all
         select 'purchase-pending', p.document_id::text,
                coalesce(p.invoice_number, d.evidence_id),
                case when p.original_document_id is null
                     then 'niepowiązana z oryginałem'
                     else 'oczekuje potwierdzenia' end,
                d.received_at
           from purchase_invoice_data p
           join documents d on d.id = p.document_id
          where p.organization_id = $1 and p.document_type = 'correction'
            and p.review_status = 'pending'
         union all
         select 'purchase-unlinked', p.document_id::text,
                coalesce(p.invoice_number, d.evidence_id),
                'potwierdzona, bez oryginału w SALDO', d.received_at
           from purchase_invoice_data p
           join documents d on d.id = p.document_id
          where p.organization_id = $1 and p.document_type = 'correction'
            and p.review_status = 'confirmed'
            and p.original_document_id is null
       ) c order by at limit 100`,
      [organizationId],
    ),
    pool.query(
      `select p.period,
              (select count(*) from posting_proposals pp
                where pp.organization_id = p.organization_id
                  and pp.period = p.period and pp.status = 'proposed')
                as proposed_count
         from accounting_periods p
        where p.organization_id = $1 and p.closed_at is null
          and p.period < $2
        order by p.period`,
      [organizationId, currentPeriod],
    ),
  ]);

  let vatRegisterDifferenceMinor: number | null = null;
  try {
    const registers = await loadRegisters(pool, organizationId, currentPeriod);
    vatRegisterDifferenceMinor = registers.taxEngineVat
      ? registers.taxEngineVat.differenceMinor
      : null;
    if (registers.taxEngineVat?.consistent) vatRegisterDifferenceMinor = 0;
  } catch {
    vatRegisterDifferenceMinor = null;
  }

  return {
    pendingProposals: (proposals.rows as Record<string, unknown>[]).map(
      (row) => ({
        id: row.id as string,
        description: row.description as string,
        createdAt: new Date(row.created_at as string | Date).toISOString(),
        period: row.period as string,
      }),
    ),
    unpostedDocuments: (unposted.rows as Record<string, unknown>[]).map(
      (row) => ({
        id: row.id as string,
        evidenceId: row.evidence_id as string,
        receivedAt: new Date(row.received_at as string | Date).toISOString(),
      }),
    ),
    periodsToClose: (periods.rows as Record<string, unknown>[]).map(
      (row) => ({
        period: row.period as string,
        proposedCount: Number(row.proposed_count),
      }),
    ),
    vatRegisterDifferenceMinor,
    vatPeriod: currentPeriod,
    corrections: (corrections.rows as Record<string, unknown>[]).map((row) => ({
      kind: row.kind as string,
      id: row.id as string,
      label: row.label as string,
      detail: row.detail as string,
    })),
    fixedAssets: await loadFixedAssetsAgentContext(pool, organizationId, asOf),
  };
}

async function loadFixedAssetsAgentContext(
  pool: Pool,
  organizationId: string,
  asOf: string,
) {
  const previousPeriod = (() => {
    const [y, m] = asOf.slice(0, 7).split("-").map(Number);
    const total = y * 12 + (m - 1) - 1;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  })();
  const results = await Promise.all([
    pool.query(
      `select a.id, a.inventory_number || ' ' || a.name as label
         from fixed_assets a
        where a.organization_id = $1 and a.status = 'active'
          and a.tax_method in ('linear', 'degressive', 'individual')
          and to_char(a.commissioned_date, 'YYYY-MM') < $2
          and coalesce((select sum(d2.amount_minor) from depreciation_entries d2
                         where d2.asset_id = a.id and d2.track = 'tax'), 0)
              < a.initial_value_minor + coalesce(
                   (select sum(e.amount_minor) from fixed_asset_events e
                     where e.asset_id = a.id and e.kind = 'improvement'), 0)
          and not exists (
            select 1 from fixed_asset_events s
             where s.asset_id = a.id and s.kind = 'suspension'
               and to_char(s.event_date, 'YYYY-MM') <= $2
               and coalesce(s.until_period, '9999-12') >= $2)
          and not exists (
            select 1 from depreciation_entries d
             where d.asset_id = a.id and d.track = 'tax' and d.period = $2)
        order by a.inventory_number limit 100`,
      [organizationId, previousPeriod],
    ),
    pool.query(
      `select a.id, a.inventory_number || ' ' || a.name as label
         from fixed_assets a
        where a.organization_id = $1 and a.status = 'active'
          and a.tax_method <> 'none'
          and coalesce((select sum(d.amount_minor) from depreciation_entries d
                         where d.asset_id = a.id and d.track = 'tax'), 0)
              >= a.initial_value_minor + coalesce(
                   (select sum(e.amount_minor) from fixed_asset_events e
                     where e.asset_id = a.id and e.kind = 'improvement'), 0)
        order by a.inventory_number limit 100`,
      [organizationId],
    ),
    pool.query(
      `select max(inventory_date)::text as last_date
         from fixed_asset_inventories
        where organization_id = $1 and status = 'completed'`,
      [organizationId],
    ),
    pool.query(
      `select count(*)::int as n from fixed_assets
        where organization_id = $1 and status = 'active'`,
      [organizationId],
    ),
  ]).catch(() => null);
  if (!results) return undefined;
  const [missing, fully, inventory, active] = results;
  return {
    missingDepreciation: (missing.rows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      label: row.label as string,
      period: previousPeriod,
    })),
    fullyDepreciatedInUse: (fully.rows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      label: row.label as string,
    })),
    lastInventoryDate: (inventory.rows[0]?.last_date as string | null) ?? null,
    activeCount: Number(active.rows[0]?.n ?? 0),
  };
}
