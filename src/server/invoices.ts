import type { Pool, PoolClient } from "pg";
import {
  advancePseudoLines,
  allocateAdvance,
  computeCorrection,
  computeInvoice,
  correctionSettlementDate,
  generateAdvanceFa3Xml,
  generateCorrectionFa3Xml,
  generateFa3Xml,
  generateSettlementFa3Xml,
  isCorrectionDate,
  sendDecision,
  settlementIncrement,
  statusFromKsefCode,
  validateCorrectionLines,
  type AdvanceInvoiceRef,
  type CorrectionType,
  type InvoiceLineInput,
  type InvoiceTotals,
  type SalesInvoiceInput,
  type SalesInvoiceStatus,
  type VatRate,
  type VatSummary,
} from "@/domain/invoices";
import { convertToPlnMinor, normalizeCurrency } from "@/domain/currencies";
import { appendAudit } from "@/server/audit";
import { convertInvoiceForVat } from "@/server/fx";
import { isUniqueViolation } from "@/server/db";
import { storeXmlDocument } from "@/server/documents/ingest";
import {
  KsefClient,
  KsefError,
  type SessionInvoiceStatus,
} from "@/server/ksef/client";
import { getConnection } from "@/server/ksef/connections";
import { emitWebhookEvent } from "@/server/publicApi/service";
import { credentialKey, decryptCredential } from "@/server/ksef/credentials";
import { buyerGuard, ensureCounterparty } from "@/server/crm/service";

export class InvoiceError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface SalesInvoiceRow {
  id: string;
  organization_id: string;
  number: string;
  seller_name: string;
  seller_nip: string | null;
  seller_address_line1: string | null;
  seller_address_line2: string | null;
  buyer_name: string;
  buyer_nip: string | null;
  buyer_address_line1: string | null;
  buyer_address_line2: string | null;
  issue_date: string;
  sale_date: string | null;
  payment_due_date: string | null;
  currency: string;
  fx_rate_micro: string | number | null;
  fx_rate_date: string | null;
  fx_table_no: string | null;
  base_net_minor: string | number | null;
  base_vat_minor: string | number | null;
  base_gross_minor: string | number | null;
  exemption_basis: string | null;
  net_minor: string | number;
  vat_minor: string | number;
  gross_minor: string | number;
  status: SalesInvoiceStatus;
  ksef_number: string | null;
  ksef_session_reference: string | null;
  ksef_invoice_reference: string | null;
  ksef_status_code: number | null;
  ksef_status_description: string | null;
  xml_document_id: string | null;
  source: string;
  import_document_id: string | null;
  upo_document_id: string | null;
  last_error: string | null;
  document_type: "invoice" | "correction" | "advance" | "settlement";
  order_id: string | null;
  advance_received_date: string | null;
  order_total_net_minor: string | number | null;
  order_total_vat_minor: string | number | null;
  order_total_gross_minor: string | number | null;
  prior_advance_net_minor: string | number;
  prior_advance_vat_minor: string | number;
  prior_advance_gross_minor: string | number;
  amount_due_minor: string | number | null;
  advance_snapshot: unknown;
  correction_target_kind: "invoice" | "advance" | "settlement" | null;
  correction_of_invoice_id: string | null;
  correction_root_invoice_id: string | null;
  correction_reason: string | null;
  correction_type: number | null;
  correction_direction: string | null;
  correction_path: "ksef" | "offline" | null;
  correction_before: unknown;
  corrected_number: string | null;
  corrected_issue_date: string | null;
  corrected_ksef_number: string | null;
  vat_settlement_date: string | null;
  buyer_confirmation_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface SalesInvoiceLineRow {
  ordinal: number;
  name: string;
  unit: string | null;
  quantity_milli: string | number;
  unit_net_minor: string | number;
  vat_rate: VatRate;
  net_minor: string | number;
  vat_minor: string | number;
  gross_minor: string | number;
  product_id: string | null;
}

const INVOICE_COLUMNS = `id, organization_id, number, seller_name, seller_nip,
  seller_address_line1, seller_address_line2, buyer_name, buyer_nip,
  buyer_address_line1, buyer_address_line2,
  issue_date::text as issue_date, sale_date::text as sale_date,
  payment_due_date::text as payment_due_date, currency,
  fx_rate_micro, fx_rate_date::text as fx_rate_date, fx_table_no,
  base_net_minor, base_vat_minor, base_gross_minor,
  exemption_basis, net_minor, vat_minor, gross_minor, status, source,
  import_document_id, ksef_number,
  ksef_session_reference, ksef_invoice_reference, ksef_status_code,
  ksef_status_description, xml_document_id, upo_document_id, last_error,
  document_type, correction_of_invoice_id, correction_root_invoice_id,
  correction_reason, correction_type, correction_direction, correction_path,
  correction_before, corrected_number, corrected_issue_date,
  corrected_ksef_number, vat_settlement_date::text as vat_settlement_date,
  buyer_confirmation_date::text as buyer_confirmation_date,
  order_id, advance_received_date::text as advance_received_date,
  order_total_net_minor, order_total_vat_minor, order_total_gross_minor,
  prior_advance_net_minor, prior_advance_vat_minor, prior_advance_gross_minor,
  amount_due_minor, advance_snapshot, correction_target_kind,
  created_at, updated_at`;

export function invoiceView(
  row: SalesInvoiceRow,
  lines: readonly SalesInvoiceLineRow[] = [],
) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    number: row.number,
    sellerName: row.seller_name,
    sellerNip: row.seller_nip,
    buyerName: row.buyer_name,
    buyerNip: row.buyer_nip,
    issueDate: row.issue_date,
    saleDate: row.sale_date,
    paymentDueDate: row.payment_due_date,
    currency: row.currency,
    fxRateMicro: row.fx_rate_micro === null ? null : Number(row.fx_rate_micro),
    fxRate: row.fx_rate_micro === null ? null : Number(row.fx_rate_micro) / 1_000_000,
    fxRateDate: row.fx_rate_date,
    fxTableNo: row.fx_table_no,
    baseCurrency: "PLN",
    baseNetMinor: row.base_net_minor === null ? null : Number(row.base_net_minor),
    baseVatMinor: row.base_vat_minor === null ? null : Number(row.base_vat_minor),
    baseGrossMinor: row.base_gross_minor === null ? null : Number(row.base_gross_minor),
    netMinor: Number(row.net_minor),
    vatMinor: Number(row.vat_minor),
    grossMinor: Number(row.gross_minor),
    status: row.status,
    source: row.source,
    importDocumentId: row.import_document_id,
    ksefNumber: row.ksef_number,
    ksefSessionReference: row.ksef_session_reference,
    ksefInvoiceReference: row.ksef_invoice_reference,
    ksefStatusCode: row.ksef_status_code,
    ksefStatusDescription: row.ksef_status_description,
    xmlDocumentId: row.xml_document_id,
    upoDocumentId: row.upo_document_id,
    lastError: row.last_error,
    documentType: row.document_type ?? "invoice",
    correctionOfInvoiceId: row.correction_of_invoice_id,
    correctionRootInvoiceId: row.correction_root_invoice_id,
    correctionReason: row.correction_reason,
    correctionType: row.correction_type,
    correctionDirection: row.correction_direction,
    correctionPath: row.correction_path,
    correctionBefore: row.correction_before,
    correctedNumber: row.corrected_number,
    correctedIssueDate: row.corrected_issue_date,
    correctedKsefNumber: row.corrected_ksef_number,
    vatSettlementDate: row.vat_settlement_date,
    buyerConfirmationDate: row.buyer_confirmation_date,
    orderId: row.order_id ?? null,
    advanceReceivedDate: row.advance_received_date ?? null,
    orderTotalNetMinor:
      row.order_total_net_minor == null ? null : Number(row.order_total_net_minor),
    orderTotalVatMinor:
      row.order_total_vat_minor == null ? null : Number(row.order_total_vat_minor),
    orderTotalGrossMinor:
      row.order_total_gross_minor == null ? null : Number(row.order_total_gross_minor),
    priorAdvanceNetMinor: Number(row.prior_advance_net_minor ?? 0),
    priorAdvanceVatMinor: Number(row.prior_advance_vat_minor ?? 0),
    priorAdvanceGrossMinor: Number(row.prior_advance_gross_minor ?? 0),
    amountDueMinor:
      row.amount_due_minor == null ? null : Number(row.amount_due_minor),
    advanceSnapshot: row.advance_snapshot ?? null,
    correctionTargetKind: row.correction_target_kind ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map((line) => ({
      ordinal: line.ordinal,
      name: line.name,
      unit: line.unit,
      quantityMilli: Number(line.quantity_milli),
      unitNetMinor: Number(line.unit_net_minor),
      vatRate: line.vat_rate,
      netMinor: Number(line.net_minor),
      vatMinor: Number(line.vat_minor),
      grossMinor: Number(line.gross_minor),
      productId: line.product_id ?? null,
    })),
  };
}

export async function getInvoice(
  pool: Pool,
  organizationId: string,
  invoiceId: string,
): Promise<{ row: SalesInvoiceRow; lines: SalesInvoiceLineRow[] } | null> {
  const { rows } = await pool.query(
    `select ${INVOICE_COLUMNS} from sales_invoices
      where organization_id = $1 and id = $2`,
    [organizationId, invoiceId],
  );
  const row = rows[0] as SalesInvoiceRow | undefined;
  if (!row) return null;
  const lineResult = await pool.query(
    `select ordinal, name, unit, quantity_milli, unit_net_minor, vat_rate,
            net_minor, vat_minor, gross_minor, product_id
       from sales_invoice_lines where invoice_id = $1 order by ordinal`,
    [invoiceId],
  );
  return { row, lines: lineResult.rows as SalesInvoiceLineRow[] };
}

export async function listInvoices(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select ${INVOICE_COLUMNS} from sales_invoices
      where organization_id = $1 order by created_at desc limit 100`,
    [organizationId],
  );
  return (rows as SalesInvoiceRow[]).map((row) => invoiceView(row));
}

/**
 * Create a draft with the next own number for the issue year. An advisory
 * lock per organization+year serializes numbering; the unique indexes are
 * the backstop.
 */
export async function createInvoice(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoice: SalesInvoiceInput;
    totals: InvoiceTotals;
  },
): Promise<SalesInvoiceRow> {
  const { organizationId, invoice, totals } = input;
  const issueYear = Number(invoice.issueDate.slice(0, 4));
  const currency = normalizeCurrency(invoice.currency ?? "PLN");
  if (!currency) throw new InvoiceError(400, "Obsługiwane waluty: PLN, EUR, USD.");
  const fx = await convertInvoiceForVat(pool, {
    currency,
    issueDate: invoice.issueDate,
    taxPointDate: invoice.saleDate,
    netMinor: totals.netMinor,
    vatMinor: totals.vatMinor,
    grossMinor: totals.grossMinor,
  });
  if (!fx.ok) {
    throw new InvoiceError(
      422,
      `Brak kursu NBP dla waluty ${fx.currency} z dnia ${fx.rateDate}. Odśwież kursy NBP (SCOUT) albo poczekaj na publikację tabeli — SALDO nie zgaduje kursu.`,
      "error.fxRateMissing",
    );
  }
  const conversion = fx.conversion;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [
        `invoice-numbering:${organizationId}:${issueYear}`,
      ]);
      // CRM guard: credit limit (block mode) and VAT-status warnings
      // from the last registry check; auto-create/link the buyer card.
      const guard = await buyerGuard(
        client, organizationId, invoice.buyerNip,
        conversion.grossPlnMinor ?? totals.grossMinor,
      );
      if (guard.credit?.exceeded && guard.credit.mode === "block") {
        throw new InvoiceError(
          422,
          "Faktura przekracza limit kredytowy kontrahenta (tryb blokady). Rozlicz otwarte należności albo podnieś limit w CRM.",
          "error.creditLimitExceeded",
        );
      }
      const counterpartyId =
        guard.counterpartyId ??
        (await ensureCounterparty(client, organizationId, {
          name: invoice.buyerName, nip: invoice.buyerNip,
          kind: "customer", source: "sales-invoice",
          addressLine1: invoice.buyerAddressLine1,
        }));
      const { rows: maxRows } = await client.query(
        `select coalesce(max(sequence), 0) as max_sequence
           from sales_invoices
          where organization_id = $1 and issue_year = $2
            and document_type = 'invoice'`,
        [organizationId, issueYear],
      );
      const sequence =
        Number((maxRows[0] as { max_sequence: string | number }).max_sequence) + 1;
      const number = `FV/${issueYear}/${sequence}`;
      const { rows } = await client.query(
        `insert into sales_invoices
           (organization_id, number, issue_year, sequence, seller_name,
            seller_nip, seller_address_line1, seller_address_line2, buyer_name,
            buyer_nip, buyer_address_line1, buyer_address_line2, issue_date,
            sale_date, payment_due_date, currency, fx_rate_micro,
            fx_rate_date, fx_table_no, base_net_minor, base_vat_minor,
            base_gross_minor, exemption_basis, net_minor, vat_minor,
            gross_minor, created_by, counterparty_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)
         returning ${INVOICE_COLUMNS}`,
        [
          organizationId,
          number,
          issueYear,
          sequence,
          invoice.sellerName,
          invoice.sellerNip,
          invoice.sellerAddressLine1,
          invoice.sellerAddressLine2,
          invoice.buyerName,
          invoice.buyerNip,
          invoice.buyerAddressLine1,
          invoice.buyerAddressLine2,
          invoice.issueDate,
          invoice.saleDate,
          invoice.paymentDueDate,
          currency,
          conversion.rateMicro,
          conversion.rateDate,
          conversion.tableNo,
          conversion.netPlnMinor,
          conversion.vatPlnMinor,
          conversion.grossPlnMinor,
          invoice.exemptionBasis,
          totals.netMinor,
          totals.vatMinor,
          totals.grossMinor,
          input.actorUserId,
          counterpartyId,
        ],
      );
      const row = rows[0] as SalesInvoiceRow;
      for (const [index, line] of totals.lines.entries()) {
        await client.query(
          `insert into sales_invoice_lines
             (invoice_id, organization_id, ordinal, name, unit, quantity_milli,
              unit_net_minor, vat_rate, net_minor, vat_minor, gross_minor,
              product_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            row.id,
            organizationId,
            index + 1,
            line.name,
            line.unit,
            line.quantityMilli,
            line.unitNetMinor,
            line.vatRate,
            line.netMinor,
            line.vatMinor,
            line.grossMinor,
            line.productId ?? null,
          ],
        );
      }
      await appendAudit(client, {
        organizationId,
        actor: input.actorUserId,
        action: "invoice.created",
        subject: row.id,
        occurredAt: new Date().toISOString(),
        details: {
          number,
          grossMinor: String(totals.grossMinor),
          buyerNip: invoice.buyerNip ?? "",
          crmWarnings: guard.warnings.join(" | "),
        },
      });
      await client.query("commit");
      return row;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    } finally {
      client.release();
    }
  }
  throw new InvoiceError(409, "Nie udało się nadać numeru faktury. Spróbuj ponownie.");
}

function rowToInput(
  row: SalesInvoiceRow,
  lines: readonly SalesInvoiceLineRow[],
): SalesInvoiceInput & { number: string } {
  return {
    number: row.number,
    sellerName: row.seller_name,
    sellerNip: row.seller_nip ?? "",
    sellerAddressLine1: row.seller_address_line1 ?? "",
    sellerAddressLine2: row.seller_address_line2,
    buyerName: row.buyer_name,
    buyerNip: row.buyer_nip,
    buyerAddressLine1: row.buyer_address_line1,
    buyerAddressLine2: row.buyer_address_line2,
    issueDate: row.issue_date,
    saleDate: row.sale_date,
    paymentDueDate: row.payment_due_date,
    currency: normalizeCurrency(row.currency) ?? "PLN",
    fxRateMicro: row.fx_rate_micro === null ? null : Number(row.fx_rate_micro),
    exemptionBasis: row.exemption_basis,
    lines: lines.map((line) => ({
      name: line.name,
      unit: line.unit,
      quantityMilli: Number(line.quantity_milli),
      unitNetMinor: Number(line.unit_net_minor),
      vatRate: line.vat_rate,
      productId: line.product_id ?? null,
    })),
  };
}

async function auditStatus(
  client: PoolClient,
  input: {
    organizationId: string;
    actorUserId: string;
    invoiceId: string;
    action: string;
    details: Record<string, string>;
  },
): Promise<void> {
  await appendAudit(client, {
    organizationId: input.organizationId,
    actor: input.actorUserId,
    action: input.action,
    subject: input.invoiceId,
    occurredAt: new Date().toISOString(),
    details: input.details,
  });
}

async function updateInvoice(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoiceId: string;
    action: string;
    setSql: string;
    params: unknown[];
    details: Record<string, string>;
  },
): Promise<SalesInvoiceRow> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update sales_invoices set ${input.setSql}, updated_at = now()
        where organization_id = $1 and id = $2
        returning ${INVOICE_COLUMNS}`,
      [input.organizationId, input.invoiceId, ...input.params],
    );
    const row = rows[0] as SalesInvoiceRow;
    await auditStatus(client, input);
    await client.query("commit");
    return row;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function authenticatedClient(
  pool: Pool,
  organizationId: string,
): Promise<{ client: KsefClient; accessToken: string }> {
  const connection = await getConnection(pool, organizationId);
  if (!connection || connection.status !== "connected") {
    throw new InvoiceError(
      409,
      "KSeF nie jest połączony dla tej organizacji. Najpierw podłącz token KSeF z uprawnieniem InvoiceWrite.",
    );
  }
  const token = decryptCredential(connection.encrypted_token, credentialKey());
  const client = new KsefClient({ environment: connection.environment });
  const accessToken = await client.authenticate(connection.nip, token);
  return { client, accessToken };
}

const STATUS_POLL_ATTEMPTS = 10;
const STATUS_POLL_DELAY_MS = 1500;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Apply a KSeF status to the invoice; on acceptance also fetch and store
 * the UPO through the document pipeline. Every transition is audited.
 */
async function applyKsefStatus(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoice: SalesInvoiceRow;
    status: SessionInvoiceStatus;
    client: KsefClient;
    accessToken: string;
  },
): Promise<SalesInvoiceRow> {
  const { organizationId, actorUserId, invoice, status } = input;
  const mapped = statusFromKsefCode(status.status.code);
  const ksefNumber =
    status.ksefNumber ??
    status.status.extensions?.originalKsefNumber ??
    invoice.ksef_number;
  const settlementDate =
    mapped === "accepted" &&
    invoice.document_type === "correction" &&
    invoice.correction_direction === "in_minus" &&
    invoice.correction_path === "ksef"
      ? warsawDate(status.acquisitionDate ?? status.permanentStorageDate ?? null) ??
        invoice.vat_settlement_date
      : invoice.vat_settlement_date;
  let row = await updateInvoice(pool, {
    organizationId,
    actorUserId,
    invoiceId: invoice.id,
    action: "invoice.ksef_status",
    setSql: `status = $3, ksef_number = $4, ksef_status_code = $5,
             ksef_status_description = $6, last_error = $7,
             vat_settlement_date = $8`,
    params: [
      mapped,
      ksefNumber,
      status.status.code,
      status.status.description,
      mapped === "rejected" || mapped === "needs_reconciliation"
        ? [status.status.description, ...(status.status.details ?? [])]
            .filter(Boolean)
            .join(" ")
        : null,
      settlementDate,
    ],
    details: {
      number: invoice.number,
      from: invoice.status,
      to: mapped,
      ksefStatusCode: String(status.status.code),
      ksefNumber: ksefNumber ?? "",
    },
  });

  if (
    mapped === "accepted" &&
    !row.upo_document_id &&
    row.ksef_session_reference &&
    row.ksef_invoice_reference
  ) {
    try {
      const upo = await input.client.downloadInvoiceUpo(
        input.accessToken,
        row.ksef_session_reference,
        row.ksef_invoice_reference,
      );
      const stored = await storeXmlDocument(pool, {
        organizationId,
        actorUserId,
        kind: "ksef-upo",
        source: "ksef-upo",
        filename: `upo-${row.ksef_number ?? row.number}.xml`,
        xml: upo,
        auditAction: "document.received",
        auditDetails: {
          invoiceId: row.id,
          invoiceNumber: row.number,
          ksefNumber: row.ksef_number ?? "",
        },
      });
      row = await updateInvoice(pool, {
        organizationId,
        actorUserId,
        invoiceId: row.id,
        action: "invoice.upo_stored",
        setSql: "upo_document_id = $3",
        params: [stored.id],
        details: {
          number: row.number,
          upoEvidenceId: stored.evidenceId,
          ksefNumber: row.ksef_number ?? "",
        },
      });
    } catch (error) {
      // The invoice is accepted; a missing UPO is recoverable via
      // refresh-status and must not downgrade the invoice status.
      row = await updateInvoice(pool, {
        organizationId,
        actorUserId,
        invoiceId: row.id,
        action: "invoice.upo_pending",
        setSql: "last_error = $3",
        params: [
          `Faktura przyjęta przez KSeF, ale nie udało się pobrać UPO: ${
            error instanceof Error ? error.message : "nieznany błąd"
          } Odśwież status, aby spróbować ponownie.`,
        ],
        details: { number: row.number, ksefNumber: row.ksef_number ?? "" },
      });
    }
  }
  if (mapped === "accepted" && invoice.status !== "accepted") {
    // Auto WZ (COGS) when the organization enabled it and the invoice
    // lines carry stocked products. A stock problem must not downgrade
    // the KSeF acceptance — it surfaces as last_error for the user.
    if (row.document_type === "invoice" || row.document_type === "settlement") {
      try {
        const { getInventorySettings, issueForInvoice } = await import(
          "@/server/inventory/service"
        );
        const settings = await getInventorySettings(pool, organizationId);
        if (settings.autoIssueOnInvoice) {
          await issueForInvoice(pool, {
            organizationId,
            actorUserId,
            invoiceId: row.id,
          });
        }
      } catch (error) {
        row = await updateInvoice(pool, {
          organizationId,
          actorUserId,
          invoiceId: row.id,
          action: "invoice.auto_wz_failed",
          setSql: "last_error = $3",
          params: [
            `Faktura przyjęta przez KSeF, ale automatyczne WZ nie powiodło się: ${
              error instanceof Error ? error.message : "nieznany błąd"
            } Wystaw WZ ręcznie w module Magazyn.`,
          ],
          details: { number: row.number },
        }).catch(() => row);
      }
    }
    await emitWebhookEvent(pool, {
      organizationId,
      type: "invoice.accepted",
      data: {
        invoiceId: row.id,
        number: row.number,
        ksefNumber: row.ksef_number,
        grossMinor: Number(row.gross_minor),
        currency: row.currency,
      },
    });
  }
  return row;
}

/**
 * Send one invoice to KSeF in an interactive session.
 *
 * Safety contract: the invoice is claimed (status 'sending') and its XML
 * stored BEFORE any KSeF call; the session and invoice references are
 * persisted as soon as KSeF returns them. An ambiguous submission outcome
 * (network failure / 5xx after the send request) marks the invoice
 * needs_reconciliation — it is never resent automatically. Re-calling
 * send for an accepted or in-flight invoice returns the current state.
 */
export async function sendInvoiceToKsef(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; invoiceId: string },
): Promise<SalesInvoiceRow> {
  const { organizationId, actorUserId, invoiceId } = input;
  const found = await getInvoice(pool, organizationId, invoiceId);
  if (!found) throw new InvoiceError(404, "Nie znaleziono faktury.");
  const decision = sendDecision(found.row.status);
  if (decision.action === "already-accepted" || decision.action === "in-flight") {
    return found.row;
  }
  if (decision.action === "blocked") {
    throw new InvoiceError(409, decision.reason);
  }
  if (found.row.document_type === "correction" && found.row.correction_path !== "ksef") {
    throw new InvoiceError(
      409,
      "Ta korekta jest oznaczona jako ścieżka poza KSeF (faktura pierwotna bez numeru KSeF) — wystaw ją przyciskiem wystawienia poza KSeF, nie wysyłaj do KSeF.",
    );
  }

  // Authenticate first: a broken connection must not strand the invoice
  // in 'sending' before anything was submitted.
  const { client, accessToken } = await authenticatedClient(pool, organizationId);

  const xml = new TextEncoder().encode(
    invoiceXml(found.row, found.lines, new Date()),
  );
  const xmlDocument = await storeXmlDocument(pool, {
    organizationId,
    actorUserId,
    kind: "sales-invoice-xml",
    source: "saldo",
    filename: `${found.row.number.replaceAll("/", "-")}.xml`,
    xml,
    auditAction: "document.received",
    auditDetails: { invoiceId, invoiceNumber: found.row.number },
  });

  // Claim: only one concurrent caller may move draft/error → sending.
  const claimClient = await pool.connect();
  let claimed: SalesInvoiceRow | null = null;
  try {
    await claimClient.query("begin");
    const { rows } = await claimClient.query(
      `update sales_invoices
          set status = 'sending', xml_document_id = $3, last_error = null,
              ksef_session_reference = null, ksef_invoice_reference = null,
              updated_at = now()
        where organization_id = $1 and id = $2 and status in ('draft', 'error')
        returning ${INVOICE_COLUMNS}`,
      [organizationId, invoiceId, xmlDocument.id],
    );
    claimed = (rows[0] as SalesInvoiceRow | undefined) ?? null;
    if (claimed) {
      await auditStatus(claimClient, {
        organizationId,
        actorUserId,
        invoiceId,
        action: "invoice.send_started",
        details: {
          number: claimed.number,
          xmlEvidenceId: xmlDocument.evidenceId,
          xmlSha256: xmlDocument.sha256,
        },
      });
    }
    await claimClient.query("commit");
  } catch (error) {
    await claimClient.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    claimClient.release();
  }
  if (!claimed) {
    const current = await getInvoice(pool, organizationId, invoiceId);
    if (!current) throw new InvoiceError(404, "Nie znaleziono faktury.");
    return current.row; // another caller claimed it; do not send twice
  }

  let row = claimed;
  let submitted = false;
  try {
    const session = await client.openOnlineSession(accessToken);
    row = await updateInvoice(pool, {
      organizationId,
      actorUserId,
      invoiceId,
      action: "invoice.ksef_session_opened",
      setSql: "ksef_session_reference = $3",
      params: [session.referenceNumber],
      details: { number: row.number, sessionReference: session.referenceNumber },
    });

    submitted = true; // from here the outcome may be ambiguous
    const { invoiceReferenceNumber } = await client.sendInvoice(
      accessToken,
      session,
      xml,
    );
    row = await updateInvoice(pool, {
      organizationId,
      actorUserId,
      invoiceId,
      action: "invoice.sent",
      setSql: "status = 'sent', ksef_invoice_reference = $3",
      params: [invoiceReferenceNumber],
      details: {
        number: row.number,
        sessionReference: session.referenceNumber,
        invoiceReference: invoiceReferenceNumber,
      },
    });

    await client
      .closeOnlineSession(accessToken, session.referenceNumber)
      .catch(() => undefined); // session UPO is collective; invoice UPO is per-invoice

    for (let attempt = 0; attempt < STATUS_POLL_ATTEMPTS; attempt += 1) {
      const status = await client.getInvoiceStatus(
        accessToken,
        session.referenceNumber,
        invoiceReferenceNumber,
      );
      row = await applyKsefStatus(pool, {
        organizationId,
        actorUserId,
        invoice: row,
        status,
        client,
        accessToken,
      });
      if (row.status !== "sent") break;
      if (attempt < STATUS_POLL_ATTEMPTS - 1) await sleep(STATUS_POLL_DELAY_MS);
    }
    return row;
  } catch (error) {
    const ambiguous =
      submitted &&
      error instanceof KsefError &&
      (error.code === "ksef_unreachable" || error.status >= 500);
    const message =
      error instanceof Error ? error.message : "Nieznany błąd wysyłki do KSeF.";
    await updateInvoice(pool, {
      organizationId,
      actorUserId,
      invoiceId,
      action: ambiguous ? "invoice.needs_reconciliation" : "invoice.send_failed",
      setSql: "status = $3, last_error = $4",
      params: [ambiguous ? "needs_reconciliation" : "error", message],
      details: { number: row.number, error: message },
    }).catch(() => undefined);
    if (error instanceof KsefError || error instanceof InvoiceError) throw error;
    throw new InvoiceError(502, message);
  }
}


function warsawDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export interface AdvanceSnapshot {
  kind: "advance" | "settlement";
  orderId: string;
  orderNumber: string;
  orderLines: InvoiceLineInput[];
  orderTotals: { netMinor: number; vatMinor: number; grossMinor: number };
  /** Incremental summaries of this document (ZAL portion / ROZ remainder). */
  summaries: VatSummary[];
  priorSummaries: VatSummary[];
  priorAdvanceRefs: AdvanceInvoiceRef[];
  amountDueMinor: number;
  receivedDate: string | null;
}

interface CorrectionBeforeSnapshot {
  lines: InvoiceLineInput[];
  targetKind?: "invoice" | "advance" | "settlement";
  exactSummaries?: VatSummary[];
  p15Minor?: number;
  p15BeforeMinor?: number | null;
  orderBeforeLines?: InvoiceLineInput[] | null;
  orderAfterLines?: InvoiceLineInput[] | null;
  orderGrossAfterMinor?: number | null;
  priorAdvanceRefs?: AdvanceInvoiceRef[];
  sellerName: string;
  sellerNip: string | null;
  sellerAddressLine1: string | null;
  sellerAddressLine2: string | null;
  buyerName: string;
  buyerNip: string | null;
  buyerAddressLine1: string | null;
  buyerAddressLine2: string | null;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  summaries: { vatRate: string; netMinor: number; vatMinor: number }[];
}

function snapshotOf(
  row: SalesInvoiceRow,
  lines: readonly SalesInvoiceLineRow[],
): CorrectionBeforeSnapshot {
  const inputs = lines.map((line) => ({
    name: line.name,
    unit: line.unit,
    quantityMilli: Number(line.quantity_milli),
    unitNetMinor: Number(line.unit_net_minor),
    vatRate: line.vat_rate,
  }));
  const totals = computeCorrection(inputs, inputs).before;
  const advanceSnapshot = row.advance_snapshot as AdvanceSnapshot | null;
  return {
    lines: inputs,
    sellerName: row.seller_name,
    sellerNip: row.seller_nip,
    sellerAddressLine1: row.seller_address_line1,
    sellerAddressLine2: row.seller_address_line2,
    buyerName: row.buyer_name,
    buyerNip: row.buyer_nip,
    buyerAddressLine1: row.buyer_address_line1,
    buyerAddressLine2: row.buyer_address_line2,
    // Advance/settlement rows store incremental amounts whose per-rate
    // VAT comes from the gross formula — recomputing from pseudo-lines
    // could drift by a grosz, so the snapshot summaries win.
    netMinor:
      advanceSnapshot?.kind === "advance" ? Number(row.net_minor) : totals.netMinor,
    vatMinor:
      advanceSnapshot?.kind === "advance" ? Number(row.vat_minor) : totals.vatMinor,
    grossMinor:
      advanceSnapshot?.kind === "advance" ? Number(row.gross_minor) : totals.grossMinor,
    summaries: advanceSnapshot?.kind === "advance"
      ? advanceSnapshot.summaries.map((summary) => ({ ...summary }))
      : totals.summaries.map((summary) => ({ ...summary })),
  };
}

/** FA(3) XML for a stored invoice or correction (after-state lines). */
export function invoiceXml(
  row: SalesInvoiceRow,
  lines: readonly SalesInvoiceLineRow[],
  createdAt: Date,
): string {
  const input = rowToInput(row, lines);
  if (row.document_type === "advance" || row.document_type === "settlement") {
    const snapshot = row.advance_snapshot as AdvanceSnapshot | null;
    if (!snapshot) {
      throw new InvoiceError(
        409,
        "Faktura zaliczkowa/rozliczeniowa nie ma zapisanego zamówienia — nie można wygenerować XML FA(3).",
      );
    }
    const advanceInput = {
      ...input,
      // ZAL: P_6 = advance receipt date when it differs from P_1.
      saleDate:
        row.document_type === "advance"
          ? row.advance_received_date &&
            row.advance_received_date !== row.issue_date
            ? row.advance_received_date
            : null
          : input.saleDate,
    };
    const advanceData = {
      kind: row.document_type,
      summaries: snapshot.summaries,
      p15Minor: Number(row.gross_minor),
      orderLines: snapshot.orderLines,
      orderGrossMinor: snapshot.orderTotals.grossMinor,
      priorAdvanceRefs: snapshot.priorAdvanceRefs,
    } as const;
    return row.document_type === "advance"
      ? generateAdvanceFa3Xml(advanceInput, advanceData, createdAt)
      : generateSettlementFa3Xml(advanceInput, advanceData, createdAt);
  }
  if (row.document_type !== "correction") return generateFa3Xml(input, createdAt);
  const before = row.correction_before as CorrectionBeforeSnapshot | null;
  if (!before || !row.corrected_number || !row.corrected_issue_date) {
    throw new InvoiceError(
      409,
      "Korekta nie ma zapisanego stanu przed korektą — nie można wygenerować XML KOR.",
    );
  }
  const sellerChanged =
    before.sellerName !== row.seller_name ||
    before.sellerAddressLine1 !== row.seller_address_line1 ||
    before.sellerAddressLine2 !== row.seller_address_line2;
  const buyerChanged =
    before.buyerName !== row.buyer_name ||
    before.buyerAddressLine1 !== row.buyer_address_line1 ||
    before.buyerAddressLine2 !== row.buyer_address_line2;
  return generateCorrectionFa3Xml(
    input,
    {
      reason: row.correction_reason,
      typKorekty: (row.correction_type ?? 2) as CorrectionType,
      correctedNumber: row.corrected_number,
      correctedIssueDate: row.corrected_issue_date,
      correctedKsefNumber: row.corrected_ksef_number,
      beforeLines: before.lines,
      targetKind: before.targetKind ?? row.correction_target_kind ?? "invoice",
      summariesOverride: before.exactSummaries,
      p15OverrideMinor: before.p15Minor,
      p15BeforeMinor: before.p15BeforeMinor ?? null,
      orderBeforeLines: before.orderBeforeLines ?? null,
      orderAfterLines: before.orderAfterLines ?? null,
      orderGrossAfterMinor: before.orderGrossAfterMinor ?? null,
      priorAdvanceRefs: before.priorAdvanceRefs ?? [],
      sellerBefore: sellerChanged
        ? {
            name: before.sellerName,
            nip: before.sellerNip ?? row.seller_nip ?? "",
            addressLine1: before.sellerAddressLine1 ?? "",
            addressLine2: before.sellerAddressLine2,
          }
        : null,
      buyerBefore: buyerChanged
        ? {
            name: before.buyerName,
            nip: before.buyerNip,
            addressLine1: before.buyerAddressLine1,
            addressLine2: before.buyerAddressLine2,
          }
        : null,
    },
    createdAt,
  );
}

export interface CreateCorrectionInput {
  organizationId: string;
  actorUserId: string;
  /** Any document in the chain; the root and latest effective state are resolved. */
  invoiceId: string;
  reason: string;
  typKorekty?: number | null;
  issueDate: string;
  path?: "ksef" | "offline" | null;
  causeDate?: string | null;
  buyerConfirmationDate?: string | null;
  paymentDueDate?: string | null;
  afterLines?: unknown;
  /** KOR_ZAL: corrected gross advance amount (0 = correction to zero). */
  afterGrossMinor?: number | null;
  /** Quantity differences merged into the before-state (returns etc.). */
  differenceLines?: unknown;
  correctedBuyerName?: string | null;
  correctedBuyerAddressLine1?: string | null;
  correctedBuyerAddressLine2?: string | null;
  correctedSellerName?: string | null;
  correctedSellerAddressLine1?: string | null;
  correctedSellerAddressLine2?: string | null;
}

const EFFECTIVE_CORRECTION_STATUSES = ["accepted", "issued_offline", "imported"];

/**
 * Create a corrective invoice draft (KOR numbering) from the current
 * effective state of an invoice chain. Amounts stored are signed
 * differences; lines are the after-state; the before-state is
 * snapshotted. Blocks: original not accepted in KSeF / not imported,
 * a pending correction in the chain, no-op, after-state below zero,
 * NIP change (correct to zero + new invoice instead).
 */
export async function createCorrection(
  pool: Pool,
  input: CreateCorrectionInput,
): Promise<SalesInvoiceRow> {
  const { organizationId } = input;
  const selected = await getInvoice(pool, organizationId, input.invoiceId);
  if (!selected) throw new InvoiceError(404, "Nie znaleziono faktury.");
  const rootId =
    selected.row.document_type === "correction"
      ? (selected.row.correction_root_invoice_id as string)
      : selected.row.id;
  const rootFound = await getInvoice(pool, organizationId, rootId);
  if (!rootFound) throw new InvoiceError(404, "Nie znaleziono faktury pierwotnej.");
  const root = rootFound.row;

  if (root.status === "draft" || root.status === "error") {
    throw new InvoiceError(
      409,
      "Faktura pierwotna jest szkicem i nie została wystawiona — popraw szkic zamiast wystawiać korektę.",
    );
  }
  if (root.status === "sending" || root.status === "sent" || root.status === "needs_reconciliation") {
    throw new InvoiceError(
      409,
      "Faktura pierwotna nie ma jeszcze potwierdzonego przyjęcia w KSeF (brak numeru KSeF) — najpierw odśwież status i uzgodnij ją z KSeF, dopiero potem wystaw korektę.",
    );
  }
  if (root.status === "rejected") {
    throw new InvoiceError(
      409,
      "KSeF odrzucił fakturę pierwotną — nie ma czego korygować; wystaw nową fakturę.",
    );
  }
  const rootInKsef = root.status === "accepted" && Boolean(root.ksef_number);
  if (!rootInKsef && root.status !== "imported" && root.status !== "issued_offline") {
    throw new InvoiceError(
      409,
      "Korektę można wystawić tylko do faktury przyjętej w KSeF (z numerem KSeF) albo historycznej spoza KSeF.",
    );
  }

  // Chain state: pending correction blocks a parallel one; the latest
  // effective correction defines the before-state.
  const { rows: chainRows } = await pool.query(
    `select ${INVOICE_COLUMNS} from sales_invoices
      where organization_id = $1 and correction_root_invoice_id = $2
      order by created_at asc`,
    [organizationId, rootId],
  );
  const chain = chainRows as SalesInvoiceRow[];
  const pending = chain.find((row) =>
    ["draft", "sending", "sent", "needs_reconciliation", "error"].includes(row.status),
  );
  if (pending) {
    throw new InvoiceError(
      409,
      `W łańcuchu jest już oczekująca korekta ${pending.number} (status: ${pending.status}). Zakończ ją (wyślij/wystaw albo uzgodnij z KSeF), zanim wystawisz kolejną — inaczej stan przed korektą byłby niejednoznaczny.`,
    );
  }
  const effective = chain.filter((row) =>
    EFFECTIVE_CORRECTION_STATUSES.includes(row.status),
  );
  const latest = effective[effective.length - 1] ?? null;
  const beforeFound = latest
    ? await getInvoice(pool, organizationId, latest.id)
    : rootFound;
  if (!beforeFound) throw new InvoiceError(404, "Nie znaleziono stanu przed korektą.");
  const before = snapshotOf(beforeFound.row, beforeFound.lines);

  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 512) : "";
  if (reason.length < 3) {
    throw new InvoiceError(400, "Podaj przyczynę korekty (PrzyczynaKorekty).");
  }
  if (!isCorrectionDate(input.issueDate)) {
    throw new InvoiceError(400, "Podaj datę wystawienia korekty (RRRR-MM-DD).");
  }
  if (input.issueDate < root.issue_date) {
    throw new InvoiceError(400, "Data korekty nie może być wcześniejsza niż data faktury pierwotnej.");
  }

  // Advance/settlement corrections (KOR_ZAL/KOR_ROZ): exact incremental
  // differences; order/final lines ride in the snapshot for FA(3).
  const targetKind: "invoice" | "advance" | "settlement" =
    root.document_type === "advance"
      ? "advance"
      : root.document_type === "settlement"
        ? "settlement"
        : "invoice";
  let correctionExtra: Partial<CorrectionBeforeSnapshot> = { targetKind };
  let advanceColumns: {
    orderId: string | null;
    advanceReceivedDate: string | null;
    orderTotalNetMinor: number | null;
    orderTotalVatMinor: number | null;
    orderTotalGrossMinor: number | null;
    priorAdvanceNetMinor: number;
    priorAdvanceVatMinor: number;
    priorAdvanceGrossMinor: number;
    amountDueMinor: number | null;
    advanceSnapshot: AdvanceSnapshot | null;
  } = {
    orderId: root.order_id ?? null,
    advanceReceivedDate: root.advance_received_date ?? null,
    orderTotalNetMinor:
      root.order_total_net_minor == null ? null : Number(root.order_total_net_minor),
    orderTotalVatMinor:
      root.order_total_vat_minor == null ? null : Number(root.order_total_vat_minor),
    orderTotalGrossMinor:
      root.order_total_gross_minor == null ? null : Number(root.order_total_gross_minor),
    priorAdvanceNetMinor: Number(root.prior_advance_net_minor ?? 0),
    priorAdvanceVatMinor: Number(root.prior_advance_vat_minor ?? 0),
    priorAdvanceGrossMinor: Number(root.prior_advance_gross_minor ?? 0),
    amountDueMinor:
      root.amount_due_minor == null ? null : Number(root.amount_due_minor),
    advanceSnapshot: (root.advance_snapshot as AdvanceSnapshot | null) ?? null,
  };
  const rootSnapshot = root.advance_snapshot as AdvanceSnapshot | null;
  // Effective incremental summaries: root document + effective corrections.
  const effectiveSummaries = (): VatSummary[] => {
    const byRate = new Map<string, { netMinor: number; vatMinor: number }>();
    const add = (summaries: readonly VatSummary[]) => {
      for (const summary of summaries) {
        const current = byRate.get(summary.vatRate) ?? { netMinor: 0, vatMinor: 0 };
        current.netMinor += summary.netMinor;
        current.vatMinor += summary.vatMinor;
        byRate.set(summary.vatRate, current);
      }
    };
    add(rootSnapshot?.summaries ?? []);
    for (const correction of effective) {
      const snap = correction.correction_before as CorrectionBeforeSnapshot | null;
      add(snap?.exactSummaries ?? []);
    }
    return [...byRate.entries()]
      .filter(([, v]) => v.netMinor !== 0 || v.vatMinor !== 0)
      .map(([vatRate, v]) => ({ vatRate, netMinor: v.netMinor, vatMinor: v.vatMinor }));
  };
  const diffSummaries = (
    after: readonly VatSummary[],
    beforeSummaries: readonly VatSummary[],
  ): VatSummary[] => {
    const byRate = new Map<string, { netMinor: number; vatMinor: number }>();
    for (const summary of after) {
      byRate.set(summary.vatRate, { netMinor: summary.netMinor, vatMinor: summary.vatMinor });
    }
    for (const summary of beforeSummaries) {
      const current = byRate.get(summary.vatRate) ?? { netMinor: 0, vatMinor: 0 };
      current.netMinor -= summary.netMinor;
      current.vatMinor -= summary.vatMinor;
      byRate.set(summary.vatRate, current);
    }
    return [...byRate.entries()]
      .filter(([, v]) => v.netMinor !== 0 || v.vatMinor !== 0)
      .map(([vatRate, v]) => ({ vatRate, netMinor: v.netMinor, vatMinor: v.vatMinor }));
  };
  const directionOf = (net: number, vat: number, gross: number) =>
    gross === 0 && net === 0 && vat === 0
      ? ("formal" as const)
      : gross < 0 || (gross === 0 && net < 0)
        ? ("in_minus" as const)
        : ("in_plus" as const);

  // After-state lines: explicit, or before + quantity differences.
  let afterLines: InvoiceLineInput[] = [];
  if (targetKind === "advance") {
    afterLines = before.lines;
  } else if (input.afterLines !== undefined && input.afterLines !== null) {
    const validation = validateCorrectionLines(input.afterLines);
    if (!validation.ok) {
      throw new InvoiceError(400, Object.values(validation.errors)[0] ?? "Pozycje po korekcie zawierają błędy.");
    }
    afterLines = validation.lines;
  } else if (Array.isArray(input.differenceLines)) {
    afterLines = before.lines.map((line) => ({ ...line }));
    for (const raw of input.differenceLines) {
      const diff = (raw ?? {}) as Record<string, unknown>;
      const name = typeof diff.name === "string" ? diff.name.trim() : "";
      const quantityMilli = typeof diff.quantityMilli === "number" ? diff.quantityMilli : NaN;
      const unitNetMinor = typeof diff.unitNetMinor === "number" ? diff.unitNetMinor : NaN;
      const vatRate = diff.vatRate as VatRate;
      if (!name || !Number.isSafeInteger(quantityMilli) || quantityMilli === 0 ||
          !Number.isSafeInteger(unitNetMinor) || unitNetMinor < 0) {
        throw new InvoiceError(400, "Pozycja różnicy wymaga nazwy, niezerowej ilości ze znakiem i ceny netto.");
      }
      const match = afterLines.find(
        (line) => line.name === name && line.vatRate === vatRate && line.unitNetMinor === unitNetMinor,
      );
      if (match) {
        const merged = match.quantityMilli + quantityMilli;
        if (merged < 0) {
          throw new InvoiceError(400, `Różnica dla pozycji „${name}” przekracza ilość przed korektą.`);
        }
        (match as { quantityMilli: number }).quantityMilli = merged;
      } else if (quantityMilli > 0) {
        afterLines.push({
          name,
          unit: typeof diff.unit === "string" ? diff.unit : null,
          quantityMilli,
          unitNetMinor,
          vatRate,
        });
      } else {
        throw new InvoiceError(400, `Nie znaleziono pozycji „${name}” o tej cenie i stawce w stanie przed korektą.`);
      }
    }
  } else {
    throw new InvoiceError(400, "Podaj pozycje po korekcie albo pozycje różnic.");
  }

  let computed: ReturnType<typeof computeCorrection>;
  if (targetKind === "advance") {
    if (!rootSnapshot) {
      throw new InvoiceError(409, "Faktura zaliczkowa nie ma zapisanego zamówienia — nie można wystawić KOR_ZAL.");
    }
    const afterGross = input.afterGrossMinor;
    if (afterGross === null || afterGross === undefined ||
        !Number.isSafeInteger(afterGross) || afterGross < 0) {
      throw new InvoiceError(
        400,
        "Korekta faktury zaliczkowej (KOR_ZAL) wymaga poprawionej kwoty zaliczki brutto (afterGrossMinor, 0 = korekta do zera).",
      );
    }
    const orderSummaries = computeInvoice(rootSnapshot.orderLines).summaries;
    const allocation =
      afterGross === 0
        ? { summaries: [] as VatSummary[], netMinor: 0, vatMinor: 0, grossMinor: 0, completesOrder: false }
        : allocateAdvance({
            orderSummaries,
            priorSummaries: rootSnapshot.priorSummaries,
            advanceGrossMinor: afterGross,
          });
    if ("error" in allocation) throw new InvoiceError(422, allocation.error);
    const effective = effectiveSummaries();
    const effectiveNet = effective.reduce((sum, x) => sum + x.netMinor, 0);
    const effectiveVat = effective.reduce((sum, x) => sum + x.vatMinor, 0);
    const effectiveGross = effectiveNet + effectiveVat;
    const diff = diffSummaries(allocation.summaries, effective);
    const diffNet = allocation.netMinor - effectiveNet;
    const diffVat = allocation.vatMinor - effectiveVat;
    const diffGross = allocation.grossMinor - effectiveGross;
    afterLines =
      allocation.summaries.length > 0
        ? advancePseudoLines(
            { ...allocation, summaries: allocation.summaries },
            rootSnapshot.orderNumber,
          ).map((line) => ({ ...line }))
        : [{
            name: `Zaliczka do zamówienia ${rootSnapshot.orderNumber}`,
            unit: null,
            quantityMilli: 1000,
            unitNetMinor: 0,
            vatRate: (orderSummaries[0]?.vatRate ?? "23") as VatRate,
          }];
    before.netMinor = effectiveNet;
    before.vatMinor = effectiveVat;
    before.grossMinor = effectiveGross;
    before.summaries = effective;
    correctionExtra = {
      targetKind,
      exactSummaries: diff,
      p15Minor: diffGross,
      p15BeforeMinor: effectiveGross,
      orderBeforeLines: rootSnapshot.orderLines,
      orderAfterLines: rootSnapshot.orderLines,
      orderGrossAfterMinor: rootSnapshot.orderTotals.grossMinor,
      priorAdvanceRefs: [],
    };
    const amountDueMinor =
      rootSnapshot.orderTotals.grossMinor -
      advanceColumns.priorAdvanceGrossMinor -
      afterGross;
    advanceColumns = {
      ...advanceColumns,
      amountDueMinor,
      advanceSnapshot: {
        ...rootSnapshot,
        summaries: allocation.summaries.map((x) => ({ ...x })),
        amountDueMinor,
      },
    };
    computed = {
      before: {
        lines: [],
        summaries: effective,
        netMinor: effectiveNet,
        vatMinor: effectiveVat,
        grossMinor: effectiveGross,
      },
      after: {
        lines: computeInvoice(afterLines).lines,
        summaries: allocation.summaries,
        netMinor: allocation.netMinor,
        vatMinor: allocation.vatMinor,
        grossMinor: allocation.grossMinor,
      },
      summaries: diff,
      netMinor: diffNet,
      vatMinor: diffVat,
      grossMinor: diffGross,
      direction: directionOf(diffNet, diffVat, diffGross),
    };
  } else if (targetKind === "settlement") {
    if (!rootSnapshot) {
      throw new InvoiceError(409, "Faktura rozliczeniowa nie ma zapisanych zaliczek — nie można wystawić KOR_ROZ.");
    }
    const finalAfter = computeInvoice(afterLines);
    const incrementAfter = settlementIncrement({
      finalSummaries: finalAfter.summaries,
      priorSummaries: rootSnapshot.priorSummaries,
    });
    const effective = effectiveSummaries();
    const effectiveNet = effective.reduce((sum, x) => sum + x.netMinor, 0);
    const effectiveVat = effective.reduce((sum, x) => sum + x.vatMinor, 0);
    const effectiveGross = effectiveNet + effectiveVat;
    const diff = diffSummaries(incrementAfter.summaries, effective);
    const diffNet = incrementAfter.netMinor - effectiveNet;
    const diffVat = incrementAfter.vatMinor - effectiveVat;
    const diffGross = incrementAfter.grossMinor - effectiveGross;
    correctionExtra = {
      targetKind,
      exactSummaries: diff,
      p15Minor: diffGross,
      p15BeforeMinor: effectiveGross,
      priorAdvanceRefs: rootSnapshot.priorAdvanceRefs,
    };
    advanceColumns = {
      ...advanceColumns,
      orderTotalNetMinor: finalAfter.netMinor,
      orderTotalVatMinor: finalAfter.vatMinor,
      orderTotalGrossMinor: finalAfter.grossMinor,
      amountDueMinor: incrementAfter.grossMinor,
      advanceSnapshot: {
        ...rootSnapshot,
        orderLines: afterLines,
        orderTotals: {
          netMinor: finalAfter.netMinor,
          vatMinor: finalAfter.vatMinor,
          grossMinor: finalAfter.grossMinor,
        },
        summaries: incrementAfter.summaries.map((x) => ({ ...x })),
        amountDueMinor: incrementAfter.grossMinor,
      },
    };
    const generic = computeCorrection(before.lines, afterLines);
    computed = {
      ...generic,
      summaries: diff,
      netMinor: diffNet,
      vatMinor: diffVat,
      grossMinor: diffGross,
      direction: directionOf(diffNet, diffVat, diffGross),
    };
  } else {
    computed = computeCorrection(before.lines, afterLines);
  }
  if (computed.after.netMinor < 0 || computed.after.grossMinor < 0 ||
      computed.after.summaries.some((summary) => summary.netMinor < 0)) {
    throw new InvoiceError(
      400,
      "Stan po korekcie nie może być ujemny — korekta może co najwyżej sprowadzić fakturę do zera.",
    );
  }

  const buyerName = input.correctedBuyerName?.trim() || before.buyerName;
  const buyerAddressLine1 =
    input.correctedBuyerAddressLine1 === undefined
      ? before.buyerAddressLine1
      : input.correctedBuyerAddressLine1?.trim() || null;
  const buyerAddressLine2 =
    input.correctedBuyerAddressLine2 === undefined
      ? before.buyerAddressLine2
      : input.correctedBuyerAddressLine2?.trim() || null;
  const sellerName = input.correctedSellerName?.trim() || before.sellerName;
  const sellerAddressLine1 =
    input.correctedSellerAddressLine1?.trim() || before.sellerAddressLine1 || "";
  const sellerAddressLine2 =
    input.correctedSellerAddressLine2 === undefined
      ? before.sellerAddressLine2
      : input.correctedSellerAddressLine2?.trim() || null;
  const partyChanged =
    buyerName !== before.buyerName ||
    buyerAddressLine1 !== before.buyerAddressLine1 ||
    buyerAddressLine2 !== before.buyerAddressLine2 ||
    sellerName !== before.sellerName ||
    sellerAddressLine1 !== (before.sellerAddressLine1 ?? "") ||
    sellerAddressLine2 !== before.sellerAddressLine2;
  if (computed.direction === "formal" && !partyChanged) {
    throw new InvoiceError(
      400,
      "Korekta nic nie zmienia: kwoty po korekcie są identyczne, a dane stron bez zmian.",
    );
  }
  if (afterLines.some((line) => line.vatRate === "zw") && !root.exemption_basis) {
    throw new InvoiceError(400, "Dla sprzedaży zwolnionej (zw) FA(3) wymaga podstawy zwolnienia na fakturze pierwotnej.");
  }

  const path: "ksef" | "offline" = rootInKsef ? (input.path ?? "ksef") : "offline";
  if (!rootInKsef && input.path === "ksef") {
    throw new InvoiceError(
      409,
      "Faktura pierwotna nie ma numeru KSeF (importowana/wystawiona poza KSeF) — SALDO wystawia do niej korektę wyłącznie ścieżką poza KSeF, jawnie oznaczoną. Korekta do faktury z KSeF idzie przez KSeF z numerem oryginału.",
    );
  }
  const typKorekty = (input.typKorekty ??
    (computed.direction === "in_minus" || computed.direction === "formal" ? 2 : 1)) as CorrectionType;
  if (![1, 2, 3].includes(typKorekty)) {
    throw new InvoiceError(400, "TypKorekty musi być 1, 2 albo 3.");
  }
  const causeDate = input.causeDate ?? null;
  if (causeDate !== null && !isCorrectionDate(causeDate)) {
    throw new InvoiceError(400, "Data przyczyny korekty jest nieprawidłowa (RRRR-MM-DD).");
  }
  if (typKorekty === 3 && computed.direction !== "in_minus" && computed.direction !== "formal" && !causeDate) {
    throw new InvoiceError(
      400,
      "TypKorekty=3 przy korekcie in plus wymaga daty zaistnienia przyczyny zwiększenia podstawy (art. 29a ust. 17).",
    );
  }
  const buyerConfirmationDate = input.buyerConfirmationDate ?? null;
  if (buyerConfirmationDate !== null && !isCorrectionDate(buyerConfirmationDate)) {
    throw new InvoiceError(400, "Data potwierdzenia odbioru przez nabywcę jest nieprawidłowa.");
  }
  const settlementDate = correctionSettlementDate({
    direction: computed.direction,
    typKorekty,
    issueDate: input.issueDate,
    originalTaxPointDate:
      root.advance_received_date ?? root.sale_date ?? root.issue_date,
    causeDate,
    path,
    buyerConfirmationDate,
  });

  const currency = normalizeCurrency(root.currency) ?? "PLN";
  const fxRateMicro = root.fx_rate_micro === null ? null : Number(root.fx_rate_micro);
  const baseNet = convertToPlnMinor(computed.netMinor, currency, fxRateMicro);
  const baseVat = convertToPlnMinor(computed.vatMinor, currency, fxRateMicro);
  const baseGross = convertToPlnMinor(computed.grossMinor, currency, fxRateMicro);
  if (currency !== "PLN" && (baseNet === null || baseVat === null || baseGross === null)) {
    throw new InvoiceError(
      422,
      "Faktura pierwotna w walucie obcej nie ma kursu NBP — nie można przeliczyć różnicy korekty na PLN.",
    );
  }

  const issueYear = Number(input.issueDate.slice(0, 4));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [
        `correction-numbering:${organizationId}:${issueYear}`,
      ]);
      const { rows: maxRows } = await client.query(
        `select coalesce(max(sequence), 0) as max_sequence
           from sales_invoices
          where organization_id = $1 and issue_year = $2
            and document_type = 'correction'`,
        [organizationId, issueYear],
      );
      const sequence =
        Number((maxRows[0] as { max_sequence: string | number }).max_sequence) + 1;
      const number = `KOR/${issueYear}/${sequence}`;
      const { rows } = await client.query(
        `insert into sales_invoices
           (organization_id, number, issue_year, sequence, seller_name,
            seller_nip, seller_address_line1, seller_address_line2, buyer_name,
            buyer_nip, buyer_address_line1, buyer_address_line2, issue_date,
            sale_date, payment_due_date, currency, fx_rate_micro,
            fx_rate_date, fx_table_no, base_net_minor, base_vat_minor,
            base_gross_minor, exemption_basis, net_minor, vat_minor,
            gross_minor, created_by, document_type, correction_of_invoice_id,
            correction_root_invoice_id, correction_reason, correction_type,
            correction_direction, correction_path, correction_before,
            corrected_number, corrected_issue_date, corrected_ksef_number,
            vat_settlement_date, buyer_confirmation_date, source,
            order_id, advance_received_date, order_total_net_minor,
            order_total_vat_minor, order_total_gross_minor,
            prior_advance_net_minor, prior_advance_vat_minor,
            prior_advance_gross_minor, amount_due_minor, advance_snapshot,
            correction_target_kind)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
                 $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,'correction',$28,
                 $29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,'saldo',
                 $40,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50)
         returning ${INVOICE_COLUMNS}`,
        [
          organizationId, number, issueYear, sequence, sellerName,
          root.seller_nip, sellerAddressLine1, sellerAddressLine2, buyerName,
          before.buyerNip, buyerAddressLine1, buyerAddressLine2,
          input.issueDate, root.sale_date,
          input.paymentDueDate ?? (computed.direction === "in_plus" ? root.payment_due_date : null),
          currency, fxRateMicro, root.fx_rate_date, root.fx_table_no,
          baseNet, baseVat, baseGross, root.exemption_basis,
          computed.netMinor, computed.vatMinor, computed.grossMinor,
          input.actorUserId, latest?.id ?? root.id, root.id, reason,
          typKorekty, computed.direction, path,
          JSON.stringify({ ...before, ...correctionExtra }),
          root.number, root.issue_date, root.ksef_number,
          settlementDate, buyerConfirmationDate,
          advanceColumns.orderId, advanceColumns.advanceReceivedDate,
          advanceColumns.orderTotalNetMinor, advanceColumns.orderTotalVatMinor,
          advanceColumns.orderTotalGrossMinor,
          advanceColumns.priorAdvanceNetMinor,
          advanceColumns.priorAdvanceVatMinor,
          advanceColumns.priorAdvanceGrossMinor, advanceColumns.amountDueMinor,
          advanceColumns.advanceSnapshot
            ? JSON.stringify(advanceColumns.advanceSnapshot)
            : null,
          targetKind,
        ],
      );
      const row = rows[0] as SalesInvoiceRow;
      for (const [index, line] of computed.after.lines.entries()) {
        await client.query(
          `insert into sales_invoice_lines
             (invoice_id, organization_id, ordinal, name, unit, quantity_milli,
              unit_net_minor, vat_rate, net_minor, vat_minor, gross_minor,
              product_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            row.id, organizationId, index + 1, line.name, line.unit,
            line.quantityMilli, line.unitNetMinor, line.vatRate,
            line.netMinor, line.vatMinor, line.grossMinor,
            line.productId ?? null,
          ],
        );
      }
      await appendAudit(client, {
        organizationId,
        actor: input.actorUserId,
        action: "invoice.correction_created",
        subject: row.id,
        occurredAt: new Date().toISOString(),
        details: {
          number,
          correctedNumber: root.number,
          correctedKsefNumber: root.ksef_number ?? "",
          direction: computed.direction,
          path,
          grossDifferenceMinor: String(computed.grossMinor),
          vatSettlementDate: settlementDate ?? "",
        },
      });
      await client.query("commit");
      return row;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    } finally {
      client.release();
    }
  }
  throw new InvoiceError(409, "Nie udało się nadać numeru korekty. Spróbuj ponownie.");
}

/** Whole chain for a root invoice: original + corrections in order. */
export async function correctionChain(
  pool: Pool,
  organizationId: string,
  invoiceId: string,
) {
  const selected = await getInvoice(pool, organizationId, invoiceId);
  if (!selected) return null;
  const rootId =
    selected.row.document_type === "correction"
      ? (selected.row.correction_root_invoice_id as string)
      : selected.row.id;
  const root = await getInvoice(pool, organizationId, rootId);
  if (!root) return null;
  const { rows } = await pool.query(
    `select ${INVOICE_COLUMNS} from sales_invoices
      where organization_id = $1 and correction_root_invoice_id = $2
      order by created_at asc`,
    [organizationId, rootId],
  );
  const corrections = [];
  for (const row of rows as SalesInvoiceRow[]) {
    const found = await getInvoice(pool, organizationId, row.id);
    corrections.push(invoiceView(row, found?.lines ?? []));
  }
  return {
    root: invoiceView(root.row, root.lines),
    corrections,
  };
}

/**
 * Issue an offline-path correction outside KSeF: stores the KOR XML as
 * a document with Evidence ID and marks the correction issued_offline.
 * Only for originals without a KSeF number; never resent to KSeF.
 */
export async function issueCorrectionOffline(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; invoiceId: string },
): Promise<SalesInvoiceRow> {
  const found = await getInvoice(pool, input.organizationId, input.invoiceId);
  if (!found) throw new InvoiceError(404, "Nie znaleziono faktury.");
  const { row } = found;
  if (row.document_type !== "correction" || row.correction_path !== "offline") {
    throw new InvoiceError(
      409,
      "Poza KSeF wystawiamy tylko korekty oznaczone ścieżką offline (faktura pierwotna bez numeru KSeF).",
    );
  }
  if (row.status === "issued_offline") return row;
  if (row.status !== "draft" && row.status !== "error") {
    throw new InvoiceError(409, `Korekty w statusie ${row.status} nie można wystawić poza KSeF.`);
  }
  const xml = new TextEncoder().encode(invoiceXml(row, found.lines, new Date()));
  const xmlDocument = await storeXmlDocument(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    kind: "sales-invoice-xml",
    source: "saldo",
    filename: `${row.number.replaceAll("/", "-")}.xml`,
    xml,
    auditAction: "document.received",
    auditDetails: { invoiceId: row.id, invoiceNumber: row.number },
  });
  return updateInvoice(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    invoiceId: row.id,
    action: "invoice.correction_issued_offline",
    setSql: "status = 'issued_offline', xml_document_id = $3, last_error = null",
    params: [xmlDocument.id],
    details: {
      number: row.number,
      correctedNumber: row.corrected_number ?? "",
      xmlEvidenceId: xmlDocument.evidenceId,
    },
  });
}

/**
 * Record buyer receipt confirmation for an offline in-minus
 * correction: only then may the seller settle the reduction
 * (art. 29a ust. 13a), so vat_settlement_date is set here.
 */
export async function confirmCorrectionReceipt(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    invoiceId: string;
    confirmationDate: string;
  },
): Promise<SalesInvoiceRow> {
  const found = await getInvoice(pool, input.organizationId, input.invoiceId);
  if (!found) throw new InvoiceError(404, "Nie znaleziono faktury.");
  const { row } = found;
  if (row.document_type !== "correction" || row.correction_path !== "offline") {
    throw new InvoiceError(409, "Potwierdzenie odbioru dotyczy tylko korekt wystawionych poza KSeF.");
  }
  if (!isCorrectionDate(input.confirmationDate)) {
    throw new InvoiceError(400, "Podaj datę potwierdzenia odbioru (RRRR-MM-DD).");
  }
  const settlement =
    row.correction_direction === "in_minus"
      ? input.confirmationDate
      : row.vat_settlement_date;
  return updateInvoice(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    invoiceId: row.id,
    action: "invoice.correction_receipt_confirmed",
    setSql: "buyer_confirmation_date = $3, vat_settlement_date = $4",
    params: [input.confirmationDate, settlement],
    details: {
      number: row.number,
      confirmationDate: input.confirmationDate,
      vatSettlementDate: settlement ?? "",
    },
  });
}

/** Reconcile an in-flight or ambiguous invoice with KSeF by reference. */
export async function refreshInvoiceStatus(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; invoiceId: string },
): Promise<SalesInvoiceRow> {
  const { organizationId, actorUserId, invoiceId } = input;
  const found = await getInvoice(pool, organizationId, invoiceId);
  if (!found) throw new InvoiceError(404, "Nie znaleziono faktury.");
  const { row } = found;
  if (row.status === "accepted" && row.upo_document_id) return row;
  if (!row.ksef_session_reference || !row.ksef_invoice_reference) {
    throw new InvoiceError(
      409,
      "Faktura nie ma referencji KSeF — nie była jeszcze wysłana albo wynik wysyłki jest niejednoznaczny i wymaga ręcznego uzgodnienia w KSeF.",
    );
  }
  const { client, accessToken } = await authenticatedClient(pool, organizationId);
  const status = await client.getInvoiceStatus(
    accessToken,
    row.ksef_session_reference,
    row.ksef_invoice_reference,
  );
  return applyKsefStatus(pool, {
    organizationId,
    actorUserId,
    invoice: row,
    status,
    client,
    accessToken,
  });
}

/* --------------------- advance / settlement invoices -------------------- */

async function sellerOf(
  pool: Pool,
  organizationId: string,
  override?: {
    sellerName?: string | null;
    sellerNip?: string | null;
    sellerAddressLine1?: string | null;
    sellerAddressLine2?: string | null;
  },
): Promise<{
  sellerName: string;
  sellerNip: string;
  sellerAddressLine1: string;
  sellerAddressLine2: string | null;
}> {
  const { rows } = await pool.query(
    `select legal_name, nip, address_line1, address_line2
       from organizations where id = $1`,
    [organizationId],
  );
  const org = rows[0] as Record<string, unknown> | undefined;
  const sellerName = override?.sellerName?.trim() || (org?.legal_name as string) || "";
  const sellerNip =
    override?.sellerNip?.replace(/[\s-]/g, "") ||
    ((org?.nip as string | null) ?? "");
  const sellerAddressLine1 =
    override?.sellerAddressLine1?.trim() ||
    ((org?.address_line1 as string | null) ?? "");
  const sellerAddressLine2 =
    override?.sellerAddressLine2?.trim() ||
    ((org?.address_line2 as string | null) ?? null);
  if (sellerName.length < 2 || !sellerNip || !sellerAddressLine1) {
    throw new InvoiceError(
      422,
      "Brak danych sprzedawcy (nazwa, NIP, adres) — uzupełnij dane organizacji albo podaj je przy fakturze zaliczkowej.",
    );
  }
  return { sellerName, sellerNip, sellerAddressLine1, sellerAddressLine2 };
}

interface PriorAdvanceState {
  summaries: VatSummary[];
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  refs: AdvanceInvoiceRef[];
  advanceIds: string[];
}

/** Effective prior advances for an order: ZAL rows plus effective
 * KOR_ZAL differences, per VAT rate. */
async function priorAdvances(
  db: Pool | import("pg").PoolClient,
  organizationId: string,
  orderId: string,
  excludeInvoiceId?: string,
): Promise<PriorAdvanceState> {
  const { rows } = await db.query(
    `select id, number, ksef_number, status, advance_snapshot,
            net_minor, vat_minor, gross_minor
       from sales_invoices
      where organization_id = $1 and order_id = $2
        and document_type = 'advance'
        and status not in ('rejected', 'error')
      order by created_at`,
    [organizationId, orderId],
  );
  const byRate = new Map<string, { netMinor: number; vatMinor: number }>();
  const refs: AdvanceInvoiceRef[] = [];
  const advanceIds: string[] = [];
  let netMinor = 0;
  let vatMinor = 0;
  let grossMinor = 0;
  for (const row of rows as Record<string, unknown>[]) {
    if (excludeInvoiceId && row.id === excludeInvoiceId) continue;
    advanceIds.push(row.id as string);
    refs.push({
      number: row.number as string,
      ksefNumber: (row.ksef_number as string | null) ?? null,
    });
    const snapshot = row.advance_snapshot as AdvanceSnapshot | null;
    const summaries =
      snapshot?.summaries ??
      [{ vatRate: "23" as VatRate, netMinor: Number(row.net_minor), vatMinor: Number(row.vat_minor) }];
    for (const summary of summaries) {
      const current = byRate.get(summary.vatRate) ?? { netMinor: 0, vatMinor: 0 };
      current.netMinor += summary.netMinor;
      current.vatMinor += summary.vatMinor;
      byRate.set(summary.vatRate, current);
    }
    netMinor += Number(row.net_minor);
    vatMinor += Number(row.vat_minor);
    grossMinor += Number(row.gross_minor);
  }
  if (advanceIds.length > 0) {
    const { rows: corrections } = await db.query(
      `select net_minor, vat_minor, gross_minor, correction_before
         from sales_invoices
        where organization_id = $1 and document_type = 'correction'
          and correction_target_kind = 'advance'
          and status in ('accepted', 'issued_offline', 'imported')
          and correction_root_invoice_id = any($2::uuid[])
        order by created_at`,
      [organizationId, advanceIds],
    );
    for (const row of corrections as Record<string, unknown>[]) {
      const before = row.correction_before as CorrectionBeforeSnapshot | null;
      for (const summary of before?.exactSummaries ?? []) {
        const current = byRate.get(summary.vatRate) ?? { netMinor: 0, vatMinor: 0 };
        current.netMinor += summary.netMinor;
        current.vatMinor += summary.vatMinor;
        byRate.set(summary.vatRate, current);
      }
      netMinor += Number(row.net_minor);
      vatMinor += Number(row.vat_minor);
      grossMinor += Number(row.gross_minor);
    }
  }
  return {
    summaries: [...byRate.entries()]
      .filter(([, v]) => v.netMinor !== 0 || v.vatMinor !== 0)
      .map(([vatRate, v]) => ({ vatRate, netMinor: v.netMinor, vatMinor: v.vatMinor })),
    netMinor,
    vatMinor,
    grossMinor,
    refs,
    advanceIds,
  };
}

export interface CreateAdvanceInput {
  organizationId: string;
  actorUserId: string;
  orderId: string;
  issueDate: string;
  receivedDate: string;
  advanceGrossMinor: number;
  paymentDueDate?: string | null;
  sellerName?: string | null;
  sellerNip?: string | null;
  sellerAddressLine1?: string | null;
  sellerAddressLine2?: string | null;
}

/**
 * Advance invoice (ZAL) for a sales order: incremental amounts only,
 * VAT from the gross formula per rate, Zamowienie snapshot for FA(3).
 * Tax point is the receipt date (art. 19a ust. 8).
 */
export async function createAdvanceInvoice(
  pool: Pool,
  input: CreateAdvanceInput,
): Promise<SalesInvoiceRow> {
  const { getOrder } = await import("@/server/inventory/service");
  const order = await getOrder(pool, input.organizationId, input.orderId);
  if (!order) throw new InvoiceError(404, "Nie znaleziono zamówienia.");
  if (order.status === "cancelled") {
    throw new InvoiceError(409, "Zamówienie jest anulowane — nie można wystawić faktury zaliczkowej.");
  }
  if (order.settled) {
    throw new InvoiceError(409, "Zamówienie ma już fakturę rozliczeniową (ROZ) — zaliczka po dostawie nie ma zastosowania.");
  }
  if (!isCorrectionDate(input.issueDate) || !isCorrectionDate(input.receivedDate)) {
    throw new InvoiceError(400, "Podaj datę wystawienia i datę otrzymania zaliczki (RRRR-MM-DD).");
  }
  const seller = await sellerOf(pool, input.organizationId, input);
  const orderLines: InvoiceLineInput[] = order.lines.map((line) => ({
    name: line.name,
    unit: line.unit,
    quantityMilli: line.quantityMilli,
    unitNetMinor: line.unitNetMinor,
    vatRate: line.vatRate as VatRate,
    productId: line.productId,
  }));
  const orderTotals = computeInvoice(orderLines);
  const currency = order.currency as "PLN" | "EUR" | "USD";

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [
        `advance-numbering:${input.organizationId}:${input.issueDate.slice(0, 4)}`,
      ]);
      const prior = await priorAdvances(client, input.organizationId, input.orderId);
      const allocation = allocateAdvance({
        orderSummaries: orderTotals.summaries,
        priorSummaries: prior.summaries,
        advanceGrossMinor: input.advanceGrossMinor,
      });
      if ("error" in allocation) throw new InvoiceError(422, allocation.error);
      const fx = await convertInvoiceForVat(pool, {
        currency,
        issueDate: input.issueDate,
        taxPointDate: input.receivedDate,
        netMinor: allocation.netMinor,
        vatMinor: allocation.vatMinor,
        grossMinor: allocation.grossMinor,
      });
      if (!fx.ok) {
        throw new InvoiceError(
          422,
          `Brak kursu NBP dla waluty ${fx.currency} z dnia ${fx.rateDate}. Odśwież kursy NBP (SCOUT) — SALDO nie zgaduje kursu.`,
          "error.fxRateMissing",
        );
      }
      const issueYear = Number(input.issueDate.slice(0, 4));
      const { rows: maxRows } = await client.query(
        `select coalesce(max(sequence), 0) as max_sequence
           from sales_invoices
          where organization_id = $1 and issue_year = $2
            and document_type = 'advance'`,
        [input.organizationId, issueYear],
      );
      const sequence =
        Number((maxRows[0] as { max_sequence: string | number }).max_sequence) + 1;
      const number = `ZAL/${issueYear}/${sequence}`;
      const amountDueMinor =
        orderTotals.grossMinor - prior.grossMinor - allocation.grossMinor;
      const snapshot: AdvanceSnapshot = {
        kind: "advance",
        orderId: order.id,
        orderNumber: order.number,
        orderLines,
        orderTotals: {
          netMinor: orderTotals.netMinor,
          vatMinor: orderTotals.vatMinor,
          grossMinor: orderTotals.grossMinor,
        },
        summaries: allocation.summaries.map((s) => ({ ...s })),
        priorSummaries: prior.summaries,
        // The ZAL completing the order to 100% references earlier ones.
        priorAdvanceRefs: allocation.completesOrder ? prior.refs : [],
        amountDueMinor,
        receivedDate: input.receivedDate,
      };
      const { rows } = await client.query(
        `insert into sales_invoices
           (organization_id, number, issue_year, sequence, seller_name,
            seller_nip, seller_address_line1, seller_address_line2, buyer_name,
            buyer_nip, buyer_address_line1, buyer_address_line2, issue_date,
            sale_date, payment_due_date, currency, fx_rate_micro,
            fx_rate_date, fx_table_no, base_net_minor, base_vat_minor,
            base_gross_minor, exemption_basis, net_minor, vat_minor,
            gross_minor, created_by, document_type, order_id,
            advance_received_date, order_total_net_minor,
            order_total_vat_minor, order_total_gross_minor,
            prior_advance_net_minor, prior_advance_vat_minor,
            prior_advance_gross_minor, amount_due_minor, advance_snapshot)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
                 $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,'advance',$28,$29,
                 $30,$31,$32,$33,$34,$35,$36,$37)
         returning ${INVOICE_COLUMNS}`,
        [
          input.organizationId, number, issueYear, sequence, seller.sellerName,
          seller.sellerNip, seller.sellerAddressLine1, seller.sellerAddressLine2,
          order.buyerName, order.buyerNip, order.buyerAddressLine1,
          order.buyerAddressLine2, input.issueDate, null,
          input.paymentDueDate ?? null, currency, fx.conversion.rateMicro,
          fx.conversion.rateDate, fx.conversion.tableNo,
          fx.conversion.netPlnMinor, fx.conversion.vatPlnMinor,
          fx.conversion.grossPlnMinor, order.exemptionBasis,
          allocation.netMinor, allocation.vatMinor, allocation.grossMinor,
          input.actorUserId, order.id, input.receivedDate,
          orderTotals.netMinor, orderTotals.vatMinor, orderTotals.grossMinor,
          prior.netMinor, prior.vatMinor, prior.grossMinor, amountDueMinor,
          JSON.stringify(snapshot),
        ],
      );
      const row = rows[0] as SalesInvoiceRow;
      const pseudo = advancePseudoLines(allocation, order.number);
      for (const [index, line] of pseudo.entries()) {
        await client.query(
          `insert into sales_invoice_lines
             (invoice_id, organization_id, ordinal, name, unit, quantity_milli,
              unit_net_minor, vat_rate, net_minor, vat_minor, gross_minor)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            row.id, input.organizationId, index + 1, line.name, line.unit,
            line.quantityMilli, line.unitNetMinor, line.vatRate,
            line.netMinor, line.vatMinor, line.grossMinor,
          ],
        );
      }
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: input.actorUserId,
        action: "invoice.advance_created",
        subject: row.id,
        occurredAt: new Date().toISOString(),
        details: {
          number,
          orderNumber: order.number,
          advanceGrossMinor: String(allocation.grossMinor),
          receivedDate: input.receivedDate,
          amountDueMinor: String(amountDueMinor),
        },
      });
      await client.query("commit");
      return row;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    } finally {
      client.release();
    }
  }
  throw new InvoiceError(409, "Nie udało się nadać numeru faktury zaliczkowej. Spróbuj ponownie.");
}

export interface CreateSettlementInput {
  organizationId: string;
  actorUserId: string;
  orderId: string;
  issueDate: string;
  saleDate: string;
  paymentDueDate?: string | null;
  /** Final lines when delivery differs from the order; default order lines. */
  finalLines?: readonly InvoiceLineInput[] | null;
  sellerName?: string | null;
  sellerNip?: string | null;
  sellerAddressLine1?: string | null;
  sellerAddressLine2?: string | null;
}

/**
 * Settlement invoice (ROZ): full final lines, incremental P_13/P_14/P_15
 * (remainder after advances; zero after a 100% advance, negative when
 * advances exceeded the final value — refund due).
 */
export async function createSettlementInvoice(
  pool: Pool,
  input: CreateSettlementInput,
): Promise<SalesInvoiceRow> {
  const { getOrder } = await import("@/server/inventory/service");
  const order = await getOrder(pool, input.organizationId, input.orderId);
  if (!order) throw new InvoiceError(404, "Nie znaleziono zamówienia.");
  if (order.status === "cancelled") {
    throw new InvoiceError(409, "Zamówienie jest anulowane — nie można wystawić faktury rozliczeniowej.");
  }
  if (order.settled) {
    throw new InvoiceError(409, "Zamówienie ma już fakturę rozliczeniową (ROZ). Korektę wystaw jako KOR_ROZ.");
  }
  if (!isCorrectionDate(input.issueDate) || !isCorrectionDate(input.saleDate)) {
    throw new InvoiceError(400, "Podaj datę wystawienia i datę dostawy/wykonania usługi (RRRR-MM-DD).");
  }
  const seller = await sellerOf(pool, input.organizationId, input);
  const finalLines: InvoiceLineInput[] =
    input.finalLines && input.finalLines.length > 0
      ? [...input.finalLines]
      : order.lines.map((line) => ({
          name: line.name,
          unit: line.unit,
          quantityMilli: line.quantityMilli,
          unitNetMinor: line.unitNetMinor,
          vatRate: line.vatRate as VatRate,
          productId: line.productId,
        }));
  for (const line of finalLines) {
    if (!line.name?.trim() || line.quantityMilli <= 0 || line.unitNetMinor <= 0) {
      throw new InvoiceError(400, "Pozycje końcowe wymagają nazwy, dodatniej ilości i ceny netto.");
    }
  }
  const finalTotals = computeInvoice(finalLines);
  const currency = order.currency as "PLN" | "EUR" | "USD";

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [
        `settlement-numbering:${input.organizationId}:${input.issueDate.slice(0, 4)}`,
      ]);
      const prior = await priorAdvances(client, input.organizationId, input.orderId);
      if (prior.advanceIds.length === 0) {
        throw new InvoiceError(
          409,
          "Brak faktury zaliczkowej do tego zamówienia — faktura rozliczeniowa (ROZ) rozlicza wcześniejsze zaliczki. Bez zaliczki wystaw zwykłą fakturę (VAT).",
        );
      }
      const increment = settlementIncrement({
        finalSummaries: finalTotals.summaries,
        priorSummaries: prior.summaries,
      });
      const fx = await convertInvoiceForVat(pool, {
        currency,
        issueDate: input.issueDate,
        taxPointDate: input.saleDate,
        netMinor: increment.netMinor,
        vatMinor: increment.vatMinor,
        grossMinor: increment.grossMinor,
      });
      if (!fx.ok) {
        throw new InvoiceError(
          422,
          `Brak kursu NBP dla waluty ${fx.currency} z dnia ${fx.rateDate}. Odśwież kursy NBP (SCOUT) — SALDO nie zgaduje kursu.`,
          "error.fxRateMissing",
        );
      }
      const issueYear = Number(input.issueDate.slice(0, 4));
      const { rows: maxRows } = await client.query(
        `select coalesce(max(sequence), 0) as max_sequence
           from sales_invoices
          where organization_id = $1 and issue_year = $2
            and document_type = 'settlement'`,
        [input.organizationId, issueYear],
      );
      const sequence =
        Number((maxRows[0] as { max_sequence: string | number }).max_sequence) + 1;
      const number = `ROZ/${issueYear}/${sequence}`;
      const snapshot: AdvanceSnapshot = {
        kind: "settlement",
        orderId: order.id,
        orderNumber: order.number,
        orderLines: finalLines,
        orderTotals: {
          netMinor: finalTotals.netMinor,
          vatMinor: finalTotals.vatMinor,
          grossMinor: finalTotals.grossMinor,
        },
        summaries: increment.summaries.map((s) => ({ ...s })),
        priorSummaries: prior.summaries,
        priorAdvanceRefs: prior.refs,
        amountDueMinor: increment.grossMinor,
        receivedDate: null,
      };
      const { rows } = await client.query(
        `insert into sales_invoices
           (organization_id, number, issue_year, sequence, seller_name,
            seller_nip, seller_address_line1, seller_address_line2, buyer_name,
            buyer_nip, buyer_address_line1, buyer_address_line2, issue_date,
            sale_date, payment_due_date, currency, fx_rate_micro,
            fx_rate_date, fx_table_no, base_net_minor, base_vat_minor,
            base_gross_minor, exemption_basis, net_minor, vat_minor,
            gross_minor, created_by, document_type, order_id,
            order_total_net_minor, order_total_vat_minor,
            order_total_gross_minor, prior_advance_net_minor,
            prior_advance_vat_minor, prior_advance_gross_minor,
            amount_due_minor, advance_snapshot)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
                 $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,'settlement',$28,$29,
                 $30,$31,$32,$33,$34,$35,$36)
         returning ${INVOICE_COLUMNS}`,
        [
          input.organizationId, number, issueYear, sequence, seller.sellerName,
          seller.sellerNip, seller.sellerAddressLine1, seller.sellerAddressLine2,
          order.buyerName, order.buyerNip, order.buyerAddressLine1,
          order.buyerAddressLine2, input.issueDate,
          input.saleDate === input.issueDate ? null : input.saleDate,
          input.paymentDueDate ?? null, currency, fx.conversion.rateMicro,
          fx.conversion.rateDate, fx.conversion.tableNo,
          fx.conversion.netPlnMinor, fx.conversion.vatPlnMinor,
          fx.conversion.grossPlnMinor, order.exemptionBasis,
          increment.netMinor, increment.vatMinor, increment.grossMinor,
          input.actorUserId, order.id,
          finalTotals.netMinor, finalTotals.vatMinor, finalTotals.grossMinor,
          prior.netMinor, prior.vatMinor, prior.grossMinor,
          increment.grossMinor, JSON.stringify(snapshot),
        ],
      );
      const row = rows[0] as SalesInvoiceRow;
      for (const [index, line] of finalTotals.lines.entries()) {
        await client.query(
          `insert into sales_invoice_lines
             (invoice_id, organization_id, ordinal, name, unit, quantity_milli,
              unit_net_minor, vat_rate, net_minor, vat_minor, gross_minor,
              product_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            row.id, input.organizationId, index + 1, line.name, line.unit,
            line.quantityMilli, line.unitNetMinor, line.vatRate,
            line.netMinor, line.vatMinor, line.grossMinor,
            line.productId ?? null,
          ],
        );
      }
      for (const advanceId of prior.advanceIds) {
        const { rows: advanceRows } = await client.query(
          `select net_minor, vat_minor, gross_minor from sales_invoices
            where organization_id = $1 and id = $2`,
          [input.organizationId, advanceId],
        );
        const advance = advanceRows[0] as Record<string, unknown>;
        await client.query(
          `insert into sales_invoice_advances
             (organization_id, settlement_invoice_id, advance_invoice_id,
              allocated_net_minor, allocated_vat_minor, allocated_gross_minor)
           values ($1,$2,$3,$4,$5,$6)
           on conflict do nothing`,
          [
            input.organizationId, row.id, advanceId,
            Number(advance.net_minor), Number(advance.vat_minor),
            Number(advance.gross_minor),
          ],
        );
      }
      await client.query(
        `update sales_orders set status = 'completed', updated_at = now()
          where organization_id = $1 and id = $2`,
        [input.organizationId, order.id],
      );
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: input.actorUserId,
        action: "invoice.settlement_created",
        subject: row.id,
        occurredAt: new Date().toISOString(),
        details: {
          number,
          orderNumber: order.number,
          amountDueMinor: String(increment.grossMinor),
          priorAdvancesGrossMinor: String(prior.grossMinor),
          saleDate: input.saleDate,
        },
      });
      await client.query("commit");
      return row;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    } finally {
      client.release();
    }
  }
  throw new InvoiceError(409, "Nie udało się nadać numeru faktury rozliczeniowej. Spróbuj ponownie.");
}
