import type { Pool } from "pg";
import {
  FA_PARSER_VERSION,
  parseFaPurchaseInvoice,
} from "@/domain/tax/calculations";
import { getDocumentStorage } from "@/server/documents/storage";
import { purchaseFxFields } from "@/server/fx";

/**
 * Purchase-invoice extraction: deterministic FA XML parsing into
 * purchase_invoice_data. Runs when a document enters the pipeline
 * (upload, KSeF sync, generated XML) and as a lazy backfill for XML
 * documents that predate the Tax Engine. A document that is the
 * organization's own sales invoice (seller = organization) or a third
 * party's invoice (buyer ≠ organization) is not a purchase and gets no
 * row. Parse failures are stored as failed with the reason — amounts are
 * never guessed.
 */

export type ExtractionOutcome =
  | "extracted"
  | "failed"
  | "not-purchase"
  | "not-applicable"
  | "existing";

interface DocumentRow {
  id: string;
  kind: string;
  source: string;
  mime_type: string | null;
  original_filename: string | null;
  storage_key: string;
  organization_nip: string | null;
}

function looksLikeXml(row: DocumentRow): boolean {
  return (
    row.mime_type === "application/xml" ||
    row.mime_type === "text/xml" ||
    row.kind === "ksef-invoice" ||
    (row.original_filename ?? "").toLowerCase().endsWith(".xml")
  );
}

export async function extractPurchaseInvoiceForDocument(
  pool: Pool,
  organizationId: string,
  documentId: string,
  bytes?: Uint8Array,
  options?: { receivedDate?: string | null },
): Promise<ExtractionOutcome> {
  const existing = await pool.query(
    "select extraction_status from purchase_invoice_data where document_id = $1",
    [documentId],
  );
  if (existing.rows.length > 0) return "existing";

  const { rows } = await pool.query(
    `select d.id, d.kind, d.source, d.mime_type, d.original_filename,
            d.storage_key, o.nip as organization_nip
       from documents d
       join organizations o on o.id = d.organization_id
      where d.organization_id = $1 and d.id = $2`,
    [organizationId, documentId],
  );
  const row = rows[0] as DocumentRow | undefined;
  if (!row) return "not-applicable";
  if (!looksLikeXml(row)) return "not-applicable";
  // Own generated sales XML / UPO are never purchases.
  if (
    row.kind === "sales-invoice-xml" ||
    row.kind === "ksef-upo" ||
    row.kind === "jpk-v7" ||
    row.kind === "jpk-upo"
  ) {
    return "not-applicable";
  }

  let xml: string;
  try {
    const content = bytes ?? (await getDocumentStorage().get(row.storage_key));
    xml = Buffer.from(content).toString("utf8");
  } catch {
    await storeFailure(pool, organizationId, documentId, "Nie można odczytać treści dokumentu z magazynu.");
    return "failed";
  }

  const parsed = parseFaPurchaseInvoice(xml);
  if (!parsed.ok) {
    await storeFailure(pool, organizationId, documentId, parsed.error);
    return "failed";
  }
  const value = parsed.value;
  const orgNip = row.organization_nip?.replace(/[\s-]/g, "") ?? null;
  if (orgNip && value.sellerNip === orgNip) return "not-purchase";
  if (orgNip && value.buyerNip && value.buyerNip !== orgNip) {
    return "not-purchase";
  }

  // Correction linkage: original by its KSeF number first, then by
  // seller NIP + corrected invoice number. Unlinked corrections stay
  // pending and surface as ACCOUNTANT/GUARDIAN findings.
  let originalDocumentId: string | null = null;
  if (value.isCorrection) {
    if (value.correctedKsefNumber) {
      const { rows: byKsef } = await pool.query(
        `select id from documents
          where organization_id = $1 and ksef_number = $2 and id <> $3`,
        [organizationId, value.correctedKsefNumber, documentId],
      );
      originalDocumentId = (byKsef[0] as { id: string } | undefined)?.id ?? null;
    }
    if (!originalDocumentId && value.correctedInvoiceNumber) {
      const { rows: byNumber } = await pool.query(
        `select document_id from purchase_invoice_data
          where organization_id = $1 and invoice_number = $2
            and document_type in ('invoice', 'advance', 'settlement') and document_id <> $3
            and ($4::text is null or seller_nip = $4)
          order by extracted_at asc limit 1`,
        [organizationId, value.correctedInvoiceNumber, documentId, value.sellerNip],
      );
      originalDocumentId =
        (byNumber[0] as { document_id: string } | undefined)?.document_id ?? null;
    }
  }
  const documentType = value.isCorrection
    ? "correction"
    : value.invoiceKind === "ZAL"
      ? "advance"
      : value.invoiceKind === "ROZ"
        ? "settlement"
        : "invoice";
  // Advance tax point is the receipt date (P_6 on ZAL); settlement input
  // VAT follows delivery/receipt general rules.
  const receivedDate =
    options?.receivedDate ??
    (documentType === "advance" ? (value.saleDate ?? value.issueDate) : null);
  const fx = await purchaseFxFields(pool, {
    currency: value.currency,
    issueDate: value.issueDate,
    saleDate: value.saleDate,
    netMinor: value.netMinor,
    vatMinor: value.vatMinor,
    grossMinor: value.grossMinor,
  });
  await pool.query(
    `insert into purchase_invoice_data
       (document_id, organization_id, seller_name, seller_nip, buyer_name,
        buyer_nip, invoice_number, issue_date, sale_date, currency,
        fx_rate_micro, fx_rate_date, fx_table_no, base_net_minor,
        base_vat_minor, base_gross_minor,
        net_minor, vat_minor, gross_minor, vat_breakdown,
        extraction_status, extraction_error, parser_version,
        document_type, correction_reason, correction_type,
        corrected_invoice_number, corrected_issue_date,
        corrected_ksef_number, original_document_id, review_status,
        received_date, vat_settlement_date,
        full_net_minor, full_vat_minor, full_gross_minor, payment_due_date)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'extracted',null,$21,
             $22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35)
     on conflict (document_id) do nothing`,
    [
      documentId,
      organizationId,
      value.sellerName,
      value.sellerNip,
      value.buyerName,
      value.buyerNip,
      value.invoiceNumber,
      value.issueDate,
      value.saleDate,
      value.currency,
      fx.fxRateMicro,
      fx.fxRateDate,
      fx.fxTableNo,
      fx.baseNetMinor,
      fx.baseVatMinor,
      fx.baseGrossMinor,
      value.netMinor,
      value.vatMinor,
      value.grossMinor,
      JSON.stringify(value.vatBreakdown),
      FA_PARSER_VERSION,
      documentType,
      value.correctionReason,
      value.correctionType,
      value.correctedInvoiceNumber,
      value.correctedIssueDate,
      value.correctedKsefNumber,
      originalDocumentId,
      // Corrections wait for human confirmation before they move input
      // VAT or accounting; ordinary KSeF purchase invoices do not.
      value.isCorrection ? "pending" : "confirmed",
      receivedDate,
      // Settlement date is fixed at confirmation (receipt period);
      // store the known receipt date as the provisional value.
      value.isCorrection ? receivedDate : null,
      value.fullNetMinor,
      value.fullVatMinor,
      value.fullGrossMinor,
      value.paymentDueDate,
    ],
  );
  return "extracted";
}

async function storeFailure(
  pool: Pool,
  organizationId: string,
  documentId: string,
  error: string,
): Promise<void> {
  await pool.query(
    `insert into purchase_invoice_data
       (document_id, organization_id, extraction_status, extraction_error,
        parser_version)
     values ($1,$2,'failed',$3,$4)
     on conflict (document_id) do nothing`,
    [documentId, organizationId, error, FA_PARSER_VERSION],
  );
}

/**
 * Backfill extraction for XML documents without a purchase_invoice_data
 * row (e.g. KSeF invoices synced before the Tax Engine existed).
 * Bounded and idempotent.
 */
export async function ensurePurchaseExtractions(
  pool: Pool,
  organizationId: string,
): Promise<number> {
  const { rows } = await pool.query(
    `select d.id from documents d
      where d.organization_id = $1
        and d.status <> 'rejected'
        and (d.mime_type in ('application/xml', 'text/xml')
             or d.kind = 'ksef-invoice'
             or lower(coalesce(d.original_filename, '')) like '%.xml')
        and d.kind not in ('sales-invoice-xml', 'ksef-upo')
        and not exists (
          select 1 from purchase_invoice_data p where p.document_id = d.id)
        and not exists (
          select 1 from sales_invoices s
           where s.xml_document_id = d.id or s.upo_document_id = d.id)
      order by d.received_at
      limit 500`,
    [organizationId],
  );
  let processed = 0;
  for (const row of rows as { id: string }[]) {
    try {
      await extractPurchaseInvoiceForDocument(pool, organizationId, row.id);
      processed += 1;
    } catch {
      // One unreadable document must not block tax calculations; it stays
      // without extraction and is reported as incomplete data.
    }
  }
  return processed;
}
