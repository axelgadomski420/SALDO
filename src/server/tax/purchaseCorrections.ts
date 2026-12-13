import type { Pool } from "pg";
import { isCorrectionDate } from "@/domain/invoices";
import { appendAudit } from "@/server/audit";

/**
 * Purchase corrective invoices (KOR received from a supplier).
 *
 * Recognized deterministically from FA(3) XML during KSeF sync / upload
 * extraction and held in a confirmation queue: a pending correction
 * does not move input VAT, registers, JPK or accounting until a human
 * confirms it (same principle as document extractions). Settlement:
 * in minus reduces input VAT in the receipt period (art. 86 ust. 19a
 * VAT Act; for KSeF the receipt day is the KSeF-number assignment day,
 * art. 106na ust. 3); in plus is deductible no earlier than receipt
 * (art. 86 ust. 10/10b). See docs/KSEF_CORRECTIONS.md.
 */

export class PurchaseCorrectionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface PurchaseCorrectionRow {
  document_id: string;
  seller_name: string | null;
  seller_nip: string | null;
  invoice_number: string | null;
  issue_date: string | null;
  currency: string | null;
  net_minor: string | number | null;
  vat_minor: string | number | null;
  gross_minor: string | number | null;
  base_net_minor: string | number | null;
  base_vat_minor: string | number | null;
  base_gross_minor: string | number | null;
  correction_reason: string | null;
  correction_type: number | null;
  corrected_invoice_number: string | null;
  corrected_issue_date: string | null;
  corrected_ksef_number: string | null;
  original_document_id: string | null;
  review_status: string;
  received_date: string | null;
  vat_settlement_date: string | null;
  evidence_id: string | null;
  ksef_number: string | null;
  original_invoice_number: string | null;
  original_evidence_id: string | null;
}

const COLUMNS = `p.document_id, p.seller_name, p.seller_nip, p.invoice_number,
  p.issue_date::text as issue_date, p.currency, p.net_minor, p.vat_minor,
  p.gross_minor, p.base_net_minor, p.base_vat_minor, p.base_gross_minor,
  p.correction_reason, p.correction_type, p.corrected_invoice_number,
  p.corrected_issue_date::text as corrected_issue_date,
  p.corrected_ksef_number, p.original_document_id, p.review_status,
  p.received_date::text as received_date,
  p.vat_settlement_date::text as vat_settlement_date,
  d.evidence_id, d.ksef_number,
  op.invoice_number as original_invoice_number,
  od.evidence_id as original_evidence_id`;

const FROM = `from purchase_invoice_data p
  join documents d on d.id = p.document_id
  left join purchase_invoice_data op on op.document_id = p.original_document_id
  left join documents od on od.id = p.original_document_id`;

function view(row: PurchaseCorrectionRow) {
  const num = (value: string | number | null) =>
    value === null ? null : Number(value);
  return {
    documentId: row.document_id,
    sellerName: row.seller_name,
    sellerNip: row.seller_nip,
    invoiceNumber: row.invoice_number,
    issueDate: row.issue_date,
    currency: row.currency,
    netMinor: num(row.net_minor),
    vatMinor: num(row.vat_minor),
    grossMinor: num(row.gross_minor),
    baseNetMinor: num(row.base_net_minor),
    baseVatMinor: num(row.base_vat_minor),
    baseGrossMinor: num(row.base_gross_minor),
    correctionReason: row.correction_reason,
    correctionType: row.correction_type,
    correctedInvoiceNumber: row.corrected_invoice_number,
    correctedIssueDate: row.corrected_issue_date,
    correctedKsefNumber: row.corrected_ksef_number,
    originalDocumentId: row.original_document_id,
    originalInvoiceNumber: row.original_invoice_number,
    originalEvidenceId: row.original_evidence_id,
    linked: row.original_document_id !== null,
    reviewStatus: row.review_status,
    receivedDate: row.received_date,
    vatSettlementDate: row.vat_settlement_date,
    evidenceId: row.evidence_id,
    ksefNumber: row.ksef_number,
  };
}

export async function listPurchaseCorrections(
  pool: Pool,
  organizationId: string,
) {
  const { rows } = await pool.query(
    `select ${COLUMNS} ${FROM}
      where p.organization_id = $1 and p.document_type = 'correction'
        and p.extraction_status = 'extracted'
      order by (p.review_status = 'pending') desc, p.extracted_at desc
      limit 100`,
    [organizationId],
  );
  return (rows as PurchaseCorrectionRow[]).map(view);
}

async function getCorrection(
  pool: Pool,
  organizationId: string,
  documentId: string,
): Promise<PurchaseCorrectionRow> {
  const { rows } = await pool.query(
    `select ${COLUMNS} ${FROM}
      where p.organization_id = $1 and p.document_id = $2
        and p.document_type = 'correction'`,
    [organizationId, documentId],
  );
  const row = rows[0] as PurchaseCorrectionRow | undefined;
  if (!row) {
    throw new PurchaseCorrectionError(404, "Nie znaleziono korekty zakupowej.");
  }
  return row;
}

/**
 * Confirm a pending purchase correction. Fixes the receipt date (user
 * may correct it for uploads; KSeF receipt comes from metadata) and
 * the VAT settlement date = receipt date. Blocks confirming a second
 * correction with the same seller + number (duplicate), and tries to
 * link the original again in case it arrived after the correction.
 */
export async function confirmPurchaseCorrection(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    documentId: string;
    receivedDate?: string | null;
  },
) {
  const row = await getCorrection(pool, input.organizationId, input.documentId);
  if (row.review_status === "confirmed") return view(row);
  if (row.review_status === "rejected") {
    throw new PurchaseCorrectionError(
      409,
      "Ta korekta zakupowa została odrzucona — nie można jej potwierdzić.",
    );
  }
  const receivedDate = input.receivedDate ?? row.received_date;
  if (!receivedDate || !isCorrectionDate(receivedDate)) {
    throw new PurchaseCorrectionError(
      400,
      "Podaj datę otrzymania korekty — od niej zależy okres zmniejszenia VAT naliczonego (art. 86 ust. 19a). Dla korekty z KSeF jest to dzień nadania numeru KSeF.",
    );
  }
  if (row.invoice_number) {
    const { rows: duplicates } = await pool.query(
      `select document_id from purchase_invoice_data
        where organization_id = $1 and document_type = 'correction'
          and review_status = 'confirmed' and document_id <> $2
          and invoice_number = $3
          and ($4::text is null or seller_nip = $4)`,
      [input.organizationId, input.documentId, row.invoice_number, row.seller_nip],
    );
    if (duplicates.length > 0) {
      throw new PurchaseCorrectionError(
        409,
        `Potwierdzona korekta ${row.invoice_number} od tego sprzedawcy już istnieje — to wygląda na duplikat, nie potwierdzamy drugi raz.`,
      );
    }
  }

  let originalDocumentId = row.original_document_id;
  if (!originalDocumentId && row.corrected_ksef_number) {
    const { rows } = await pool.query(
      `select id from documents
        where organization_id = $1 and ksef_number = $2 and id <> $3`,
      [input.organizationId, row.corrected_ksef_number, input.documentId],
    );
    originalDocumentId = (rows[0] as { id: string } | undefined)?.id ?? null;
  }
  if (!originalDocumentId && row.corrected_invoice_number) {
    const { rows } = await pool.query(
      `select document_id from purchase_invoice_data
        where organization_id = $1 and invoice_number = $2
          and document_type in ('invoice', 'advance', 'settlement') and document_id <> $3
          and ($4::text is null or seller_nip = $4)
        order by extracted_at asc limit 1`,
      [
        input.organizationId,
        row.corrected_invoice_number,
        input.documentId,
        row.seller_nip,
      ],
    );
    originalDocumentId =
      (rows[0] as { document_id: string } | undefined)?.document_id ?? null;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update purchase_invoice_data
          set review_status = 'confirmed', received_date = $3,
              vat_settlement_date = $3, original_document_id = $4,
              reviewed_by = $5, reviewed_at = now()
        where organization_id = $1 and document_id = $2
          and review_status = 'pending'`,
      [
        input.organizationId,
        input.documentId,
        receivedDate,
        originalDocumentId,
        input.actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "purchase_correction.confirmed",
      subject: input.documentId,
      occurredAt: new Date().toISOString(),
      details: {
        invoiceNumber: row.invoice_number ?? "",
        correctedInvoiceNumber: row.corrected_invoice_number ?? "",
        receivedDate,
        vatDifferenceMinor: String(row.vat_minor ?? ""),
        linked: originalDocumentId ? "true" : "false",
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return view(await getCorrection(pool, input.organizationId, input.documentId));
}

export async function rejectPurchaseCorrection(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; documentId: string },
) {
  const row = await getCorrection(pool, input.organizationId, input.documentId);
  if (row.review_status === "rejected") return view(row);
  if (row.review_status === "confirmed") {
    throw new PurchaseCorrectionError(
      409,
      "Potwierdzonej korekty zakupowej nie można odrzucić — jej skutek VAT już wszedł do ewidencji; popraw przez kolejną korektę/dekretację.",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update purchase_invoice_data
          set review_status = 'rejected', reviewed_by = $3, reviewed_at = now()
        where organization_id = $1 and document_id = $2
          and review_status = 'pending'`,
      [input.organizationId, input.documentId, input.actorUserId],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "purchase_correction.rejected",
      subject: input.documentId,
      occurredAt: new Date().toISOString(),
      details: { invoiceNumber: row.invoice_number ?? "" },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return view(await getCorrection(pool, input.organizationId, input.documentId));
}
