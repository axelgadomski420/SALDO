import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  AI_EXTRACTION_SYSTEM_PROMPT,
  EXTRACTION_PARSER_VERSION,
  applyFieldPatches,
  consistencyIssues,
  emptyFields,
  extractionStatusFor,
  extractInvoiceFromText,
  mergeAiFields,
  missingRequiredFields,
  parseAiExtraction,
  purchaseInvoiceIdentity,
  type ExtractionResult,
  type ExtractionStatus,
  type FieldPatch,
  type InvoiceFields,
} from "@/domain/extraction";
import { complete, AiServiceError } from "@/server/ai/service";
import { appendAudit } from "@/server/audit";
import { extractionCorrectionExperience } from "@/domain/experiences";
import { recordExperience } from "@/server/agents/experiences";
import { purchaseFxFields } from "@/server/fx";
import { getDocumentStorage } from "./storage.ts";
import { extractPdfText } from "./pdfText.ts";
import { mistralOcrText, OcrProviderError } from "./ocr.ts";

/**
 * Document extraction pipeline (SALDO DOCUMENT INTELLIGENCE).
 *
 * Synchronous in the request, with a bounded time budget: there is no job
 * queue yet, and an upload that waits a few seconds for a deterministic
 * PDF-text read is better than a silent background state. Scans and images
 * go to OCR only through an operator-approved provider — document content
 * is confidential-financial data, so the AI Router data policy applies
 * without exceptions and free models are never used.
 *
 * Nothing extracted here books anything. Confirmation by a human writes
 * purchase_invoice_data; until then the document waits in the review queue.
 */

const RAW_TEXT_LIMIT = 50_000;
/** Below this many characters a PDF is treated as a scan without text. */
const PDF_TEXT_MIN_CHARS = 40;

export class ExtractionError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface ExtractionRecord {
  id: string;
  documentId: string;
  organizationId: string;
  evidenceId: string;
  originalFilename: string | null;
  mimeType: string | null;
  status: ExtractionStatus;
  method: string | null;
  fields: InvoiceFields;
  issues: string[];
  duplicateOfDocumentId: string | null;
  duplicateOfEvidenceId: string | null;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ExtractionRow {
  id: string;
  document_id: string;
  organization_id: string;
  evidence_id: string;
  original_filename: string | null;
  mime_type: string | null;
  status: ExtractionStatus;
  method: string | null;
  fields: InvoiceFields;
  issues: string[];
  duplicate_of_document_id: string | null;
  duplicate_of_evidence_id: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

const EXTRACTION_SELECT = `
  select e.id, e.document_id, e.organization_id, e.status, e.method,
         e.fields, e.issues, e.duplicate_of_document_id, e.confirmed_at,
         e.created_at, e.updated_at,
         d.evidence_id, d.original_filename, d.mime_type,
         dup.evidence_id as duplicate_of_evidence_id
    from document_extractions e
    join documents d on d.id = e.document_id
    left join documents dup on dup.id = e.duplicate_of_document_id`;

function toRecord(row: ExtractionRow): ExtractionRecord {
  return {
    id: row.id,
    documentId: row.document_id,
    organizationId: row.organization_id,
    evidenceId: row.evidence_id,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    status: row.status,
    method: row.method,
    fields: { ...emptyFields(), ...(row.fields ?? {}) },
    issues: row.issues ?? [],
    duplicateOfDocumentId: row.duplicate_of_document_id,
    duplicateOfEvidenceId: row.duplicate_of_evidence_id,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getExtraction(
  pool: Pool,
  organizationId: string,
  documentId: string,
): Promise<ExtractionRecord | null> {
  const { rows } = await pool.query(
    `${EXTRACTION_SELECT} where e.organization_id = $1 and e.document_id = $2`,
    [organizationId, documentId],
  );
  const row = rows[0] as ExtractionRow | undefined;
  return row ? toRecord(row) : null;
}

export async function listReviewQueue(
  pool: Pool,
  organizationId: string,
): Promise<ExtractionRecord[]> {
  const { rows } = await pool.query(
    `${EXTRACTION_SELECT}
      where e.organization_id = $1
        and e.status in ('pending', 'extracted', 'needs_review', 'needs_ocr_provider')
      order by e.created_at asc
      limit 100`,
    [organizationId],
  );
  return (rows as ExtractionRow[]).map(toRecord);
}

interface DocumentContext {
  id: string;
  organizationId: string;
  evidenceId: string;
  kind: string;
  mimeType: string | null;
  storageKey: string;
  organizationNip: string | null;
}

async function loadDocument(
  pool: Pool,
  organizationId: string,
  documentId: string,
): Promise<DocumentContext | null> {
  const { rows } = await pool.query(
    `select d.id, d.organization_id, d.evidence_id, d.kind, d.mime_type,
            d.storage_key, o.nip as organization_nip
       from documents d
       join organizations o on o.id = d.organization_id
      where d.organization_id = $1 and d.id = $2`,
    [organizationId, documentId],
  );
  const row = rows[0] as
    | {
        id: string;
        organization_id: string;
        evidence_id: string;
        kind: string;
        mime_type: string | null;
        storage_key: string;
        organization_nip: string | null;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    evidenceId: row.evidence_id,
    kind: row.kind,
    mimeType: row.mime_type,
    storageKey: row.storage_key,
    organizationNip: row.organization_nip,
  };
}

async function findDuplicate(
  pool: Pool,
  organizationId: string,
  documentId: string,
  fields: InvoiceFields,
): Promise<string | null> {
  const identity = purchaseInvoiceIdentity(
    fields.sellerNip?.value,
    fields.invoiceNumber?.value,
  );
  if (!identity) return null;
  const [sellerNip] = identity.split("|");
  const { rows } = await pool.query(
    `select p.document_id, p.invoice_number
       from purchase_invoice_data p
      where p.organization_id = $1 and p.seller_nip = $2
        and p.document_id <> $3 and p.extraction_status = 'extracted'`,
    [organizationId, sellerNip, documentId],
  );
  for (const row of rows as { document_id: string; invoice_number: string | null }[]) {
    if (purchaseInvoiceIdentity(sellerNip, row.invoice_number) === identity) {
      return row.document_id;
    }
  }
  const extractions = await pool.query(
    `select document_id, fields from document_extractions
      where organization_id = $1 and document_id <> $2
        and status in ('extracted', 'needs_review', 'confirmed')`,
    [organizationId, documentId],
  );
  for (const row of extractions.rows as { document_id: string; fields: InvoiceFields }[]) {
    const other = row.fields ?? ({} as InvoiceFields);
    if (
      purchaseInvoiceIdentity(other.sellerNip?.value, other.invoiceNumber?.value) ===
      identity
    ) {
      return row.document_id;
    }
  }
  return null;
}

async function saveExtraction(
  pool: Pool,
  input: {
    organizationId: string;
    documentId: string;
    actorUserId: string;
    evidenceId: string;
    status: ExtractionStatus;
    method: string | null;
    result: ExtractionResult;
    rawText: string | null;
    duplicateOfDocumentId: string | null;
    auditAction: string;
  },
): Promise<ExtractionRecord> {
  const rawText = input.rawText?.slice(0, RAW_TEXT_LIMIT) ?? null;
  const rawHash = rawText
    ? createHash("sha256").update(rawText).digest("hex")
    : null;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into document_extractions
         (document_id, organization_id, status, method, fields, issues,
          raw_text, raw_text_hash, duplicate_of_document_id, parser_version)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (document_id) do update set
         status = excluded.status,
         method = excluded.method,
         fields = excluded.fields,
         issues = excluded.issues,
         raw_text = excluded.raw_text,
         raw_text_hash = excluded.raw_text_hash,
         duplicate_of_document_id = excluded.duplicate_of_document_id,
         parser_version = excluded.parser_version,
         confirmed_by = null,
         confirmed_at = null,
         updated_at = now()`,
      [
        input.documentId,
        input.organizationId,
        input.status,
        input.method,
        JSON.stringify(input.result.fields),
        JSON.stringify(input.result.issues),
        rawText,
        rawHash,
        input.duplicateOfDocumentId,
        EXTRACTION_PARSER_VERSION,
      ],
    );
    await client.query(
      `update documents set status = $3 where organization_id = $1 and id = $2`,
      [
        input.organizationId,
        input.documentId,
        input.status === "extracted" || input.status === "needs_review" ||
        input.status === "needs_ocr_provider"
          ? "processing"
          : "received",
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: input.auditAction,
      subject: input.evidenceId,
      occurredAt: new Date().toISOString(),
      details: {
        documentId: input.documentId,
        status: input.status,
        method: input.method ?? "none",
        issues: String(input.result.issues.length),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const record = await getExtraction(pool, input.organizationId, input.documentId);
  if (!record) throw new ExtractionError("Nie udało się zapisać ekstrakcji.", 500);
  return record;
}

const OCR_PROVIDER_MESSAGE =
  "Dokument nie ma warstwy tekstowej (skan lub zdjęcie), a żaden dostawca OCR nie jest zatwierdzony do danych poufnych finansowych. Skonfiguruj dostawcę wizji w AI Routerze z zatwierdzoną polityką przetwarzania danych (AI_DATA_POLICY_APPROVED_MODELS) albo Mistral OCR, a potem uruchom ekstrakcję ponownie.";

/**
 * Run extraction for one document. Deterministic first; AI only fills gaps
 * through the router (confidential-financial policy, budgets) and its
 * fields are capped at medium confidence for human review.
 */
export async function processDocumentExtraction(
  pool: Pool,
  organizationId: string,
  documentId: string,
  actorUserId: string,
): Promise<ExtractionRecord> {
  const doc = await loadDocument(pool, organizationId, documentId);
  if (!doc) throw new ExtractionError("Nie znaleziono dokumentu.", 404);
  if (doc.kind === "sales-invoice-xml" || doc.kind === "ksef-upo") {
    throw new ExtractionError(
      "Ten dokument jest własną fakturą sprzedażową lub UPO — nie podlega ekstrakcji zakupowej.",
      400,
    );
  }
  const existing = await getExtraction(pool, organizationId, documentId);
  if (existing?.status === "confirmed") return existing;

  const mime = doc.mimeType ?? "";
  const isPdf = mime === "application/pdf";
  const isImage = mime.startsWith("image/");
  const isXml = mime === "application/xml" || mime === "text/xml";
  if (!isPdf && !isImage && !isXml) {
    throw new ExtractionError(
      "Ekstrakcja faktury zakupowej obsługuje dokumenty PDF, obrazy i XML.",
      400,
    );
  }

  const bytes = await getDocumentStorage().get(doc.storageKey);

  if (isXml) {
    // FA XML already feeds purchase_invoice_data deterministically; mirror
    // it into the review record so the queue shows one consistent state.
    const { rows } = await pool.query(
      `select * from purchase_invoice_data
        where organization_id = $1 and document_id = $2`,
      [organizationId, documentId],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row || row.extraction_status !== "extracted") {
      return saveExtraction(pool, {
        organizationId,
        documentId,
        actorUserId,
        evidenceId: doc.evidenceId,
        status: "needs_review",
        method: "xml",
        result: {
          fields: emptyFields(),
          issues: [
            (row?.extraction_error as string | null) ??
              "Nie udało się odczytać faktury FA z dokumentu XML.",
          ],
        },
        rawText: null,
        duplicateOfDocumentId: null,
        auditAction: "document.extraction.processed",
      });
    }
    const xmlField = <T,>(value: T | null) =>
      value === null
        ? null
        : { value, confidence: "high" as const, source: "FA XML", origin: "xml" as const };
    const dateText = (value: unknown) =>
      value instanceof Date
        ? value.toISOString().slice(0, 10)
        : typeof value === "string"
          ? value.slice(0, 10)
          : null;
    const fields: InvoiceFields = {
      ...emptyFields(),
      invoiceNumber: xmlField(row.invoice_number as string | null),
      issueDate: xmlField(dateText(row.issue_date)),
      saleDate: xmlField(dateText(row.sale_date)),
      sellerName: xmlField(row.seller_name as string | null),
      sellerNip: xmlField(row.seller_nip as string | null),
      buyerName: xmlField(row.buyer_name as string | null),
      buyerNip: xmlField(row.buyer_nip as string | null),
      netMinor: xmlField(row.net_minor === null ? null : Number(row.net_minor)),
      vatMinor: xmlField(row.vat_minor === null ? null : Number(row.vat_minor)),
      grossMinor: xmlField(
        row.gross_minor === null ? null : Number(row.gross_minor),
      ),
      currency: xmlField(row.currency as string | null),
    };
    const result: ExtractionResult = {
      fields,
      issues: consistencyIssues(fields, doc.organizationNip),
    };
    return saveExtraction(pool, {
      organizationId,
      documentId,
      actorUserId,
      evidenceId: doc.evidenceId,
      status: extractionStatusFor(result),
      method: "xml",
      result,
      rawText: null,
      duplicateOfDocumentId: await findDuplicate(pool, organizationId, documentId, fields),
      auditAction: "document.extraction.processed",
    });
  }

  let text: string | null = null;
  let method: "pdf-text" | "ocr-ai" = "pdf-text";
  if (isPdf) {
    try {
      const extracted = await extractPdfText(bytes);
      if (extracted.trim().length >= PDF_TEXT_MIN_CHARS) text = extracted;
    } catch {
      text = null; // unreadable text layer falls through to OCR
    }
  }
  if (text === null) {
    method = "ocr-ai";
    text = await mistralOcrText(bytes, mime).catch((error: unknown) => {
      if (error instanceof OcrProviderError) {
        throw new ExtractionError(error.message, error.status);
      }
      return null;
    });
    if (text === null && isImage) {
      // Vision through the AI Router: confidential-financial policy and
      // budgets apply; without an approved provider this throws 503 and
      // the document waits with an explicit reason instead of a fake read.
      try {
        const answer = await complete(pool, {
          organizationId,
          actorUserId,
          taskClass: "document-vision",
          sensitivity: "confidential-financial",
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Przepisz dokładnie cały tekst widoczny na tej fakturze, zachowując wiersze. Nie dodawaj komentarzy.",
                },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
                  },
                },
              ],
            },
          ],
        });
        text = answer.content;
      } catch (error) {
        if (!(error instanceof AiServiceError)) throw error;
        text = null;
      }
    }
    if (text === null || text.trim().length < PDF_TEXT_MIN_CHARS) {
      return saveExtraction(pool, {
        organizationId,
        documentId,
        actorUserId,
        evidenceId: doc.evidenceId,
        status: "needs_ocr_provider",
        method: null,
        result: { fields: emptyFields(), issues: [OCR_PROVIDER_MESSAGE] },
        rawText: null,
        duplicateOfDocumentId: null,
        auditAction: "document.extraction.needs_ocr_provider",
      });
    }
  }

  let result = extractInvoiceFromText(text, doc.organizationNip);

  // AI fills only deterministic gaps, only via the router policy. A missing
  // or unapproved provider is not an error: the document goes to review
  // with the deterministic fields and the missing ones named.
  if (missingRequiredFields(result.fields).length > 0) {
    try {
      const answer = await complete(pool, {
        organizationId,
        actorUserId,
        taskClass: "extraction",
        sensitivity: "confidential-financial",
        messages: [
          { role: "system", content: AI_EXTRACTION_SYSTEM_PROMPT },
          { role: "user", content: text.slice(0, 30_000) },
        ],
      });
      const ai = parseAiExtraction(answer.content);
      const merged = mergeAiFields(result.fields, ai.fields);
      result = {
        fields: merged,
        issues: [
          ...ai.issues,
          ...consistencyIssues(merged, doc.organizationNip),
        ],
      };
    } catch (error) {
      if (!(error instanceof AiServiceError)) throw error;
      // No approved AI provider: deterministic result stands for review.
    }
  }

  const duplicateOf = await findDuplicate(
    pool,
    organizationId,
    documentId,
    result.fields,
  );
  const issues = [...result.issues];
  if (duplicateOf) {
    issues.push(
      "Faktura o tym samym NIP sprzedawcy i numerze już istnieje w organizacji — możliwy duplikat.",
    );
  }
  const finalResult: ExtractionResult = { fields: result.fields, issues };
  return saveExtraction(pool, {
    organizationId,
    documentId,
    actorUserId,
    evidenceId: doc.evidenceId,
    status: duplicateOf ? "needs_review" : extractionStatusFor(finalResult),
    method,
    result: finalResult,
    rawText: text,
    duplicateOfDocumentId: duplicateOf,
    auditAction: "document.extraction.processed",
  });
}

/** Fire-and-forget variant for upload paths; never blocks document intake. */
export async function tryProcessDocumentExtraction(
  pool: Pool,
  organizationId: string,
  documentId: string,
  actorUserId: string,
): Promise<void> {
  await processDocumentExtraction(pool, organizationId, documentId, actorUserId).catch(
    () => undefined,
  );
}

export async function patchExtractionFields(
  pool: Pool,
  organizationId: string,
  documentId: string,
  actorUserId: string,
  patches: readonly FieldPatch[],
): Promise<ExtractionRecord> {
  const current = await getExtraction(pool, organizationId, documentId);
  if (!current) throw new ExtractionError("Nie znaleziono ekstrakcji dokumentu.", 404);
  if (current.status === "confirmed" || current.status === "rejected") {
    throw new ExtractionError(
      "Ekstrakcja jest już rozstrzygnięta i nie można jej edytować.",
      409,
    );
  }
  const { fields, errors } = applyFieldPatches(current.fields, patches);
  if (errors.length > 0) throw new ExtractionError(errors.join(" "), 400);
  const doc = await loadDocument(pool, organizationId, documentId);
  const duplicateOf = await findDuplicate(pool, organizationId, documentId, fields);
  const issues = consistencyIssues(fields, doc?.organizationNip);
  if (duplicateOf) {
    issues.push(
      "Faktura o tym samym NIP sprzedawcy i numerze już istnieje w organizacji — możliwy duplikat.",
    );
  }
  const result: ExtractionResult = { fields, issues };
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update document_extractions
          set fields = $3, issues = $4, duplicate_of_document_id = $5,
              status = $6, updated_at = now()
        where organization_id = $1 and document_id = $2`,
      [
        organizationId,
        documentId,
        JSON.stringify(fields),
        JSON.stringify(issues),
        duplicateOf,
        duplicateOf ? "needs_review" : extractionStatusFor(result),
      ],
    );
    // Collective learning: each human correction is a verified
    // extraction error (field + method + before/after, no document
    // content). Re-correcting the same field updates the experience.
    for (const patch of patches) {
      const before = current.fields[patch.key]?.value ?? null;
      const after = fields[patch.key]?.value ?? null;
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      await recordExperience(
        client,
        organizationId,
        extractionCorrectionExperience({
          documentId,
          evidenceId: current.evidenceId,
          field: patch.key,
          method: current.method,
          before,
          after,
        }),
      );
    }
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "document.extraction.corrected",
      subject: current.evidenceId,
      occurredAt: new Date().toISOString(),
      details: {
        documentId,
        corrections: patches
          .map((patch) => {
            const before = current.fields[patch.key]?.value;
            const after = fields[patch.key]?.value;
            return `${patch.key}: ${JSON.stringify(before ?? null)} -> ${JSON.stringify(after ?? null)}`;
          })
          .join("; ")
          .slice(0, 1000),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const record = await getExtraction(pool, organizationId, documentId);
  if (!record) throw new ExtractionError("Nie znaleziono ekstrakcji dokumentu.", 404);
  return record;
}

function vatBreakdown(fields: InvoiceFields): Record<string, number> {
  // Same shape as the FA XML parser: P_13_x net / P_14_x VAT per rate.
  const rates = fields.vatRates?.value ?? [];
  if (rates.length !== 1 || !fields.netMinor || !fields.vatMinor) return {};
  const suffix: Record<string, string> = {
    "23": "1",
    "8": "2",
    "5": "3",
    "0": "6_1",
    zw: "7",
  };
  const key = suffix[rates[0]];
  if (!key) return {};
  return {
    [`P_13_${key}`]: fields.netMinor.value,
    ...(rates[0] === "0" || rates[0] === "zw"
      ? {}
      : { [`P_14_${key}`]: fields.vatMinor.value }),
  };
}

export async function confirmExtraction(
  pool: Pool,
  organizationId: string,
  documentId: string,
  actorUserId: string,
): Promise<ExtractionRecord> {
  const current = await getExtraction(pool, organizationId, documentId);
  if (!current) throw new ExtractionError("Nie znaleziono ekstrakcji dokumentu.", 404);
  if (current.status === "confirmed") return current;
  if (current.status === "rejected") {
    throw new ExtractionError("Ekstrakcja została odrzucona.", 409);
  }
  const doc = await loadDocument(pool, organizationId, documentId);
  // A buyer-NIP mismatch may be a stale organization NIP, so a human may
  // confirm past it (audited). Seller = own organization is a sales
  // invoice and can never become a purchase, so that issue still blocks.
  const issues = consistencyIssues(current.fields, doc?.organizationNip).filter(
    (issue) => !issue.startsWith("NIP nabywcy różni się"),
  );
  if (issues.length > 0) {
    throw new ExtractionError(
      `Nie można potwierdzić ekstrakcji: ${issues.join(" ")}`,
      400,
    );
  }
  const duplicateOf = await findDuplicate(
    pool,
    organizationId,
    documentId,
    current.fields,
  );
  if (duplicateOf) {
    throw new ExtractionError(
      "Faktura o tym samym NIP sprzedawcy i numerze już jest zapisana w organizacji. Potwierdzenie zablokowane, aby nie zdublować VAT naliczonego — odrzuć duplikat albo popraw dane.",
      409,
    );
  }
  const fields = current.fields;
  const fx = await purchaseFxFields(pool, {
    currency: fields.currency?.value ?? "PLN",
    issueDate: fields.issueDate?.value ?? null,
    saleDate: fields.saleDate?.value ?? null,
    netMinor: fields.netMinor?.value ?? null,
    vatMinor: fields.vatMinor?.value ?? null,
    grossMinor: fields.grossMinor?.value ?? null,
  });
  const client: PoolClient = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into purchase_invoice_data
         (document_id, organization_id, seller_name, seller_nip, buyer_name,
          buyer_nip, invoice_number, issue_date, sale_date, currency,
          fx_rate_micro, fx_rate_date, fx_table_no, base_net_minor,
          base_vat_minor, base_gross_minor,
          net_minor, vat_minor, gross_minor, vat_breakdown,
          extraction_status, extraction_error, parser_version, payment_due_date)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'extracted',null,$21,$22)
       on conflict (document_id) do update set
         seller_name = excluded.seller_name,
         seller_nip = excluded.seller_nip,
         buyer_name = excluded.buyer_name,
         buyer_nip = excluded.buyer_nip,
         invoice_number = excluded.invoice_number,
         issue_date = excluded.issue_date,
         sale_date = excluded.sale_date,
         currency = excluded.currency,
         fx_rate_micro = excluded.fx_rate_micro,
         fx_rate_date = excluded.fx_rate_date,
         fx_table_no = excluded.fx_table_no,
         base_net_minor = excluded.base_net_minor,
         base_vat_minor = excluded.base_vat_minor,
         base_gross_minor = excluded.base_gross_minor,
         net_minor = excluded.net_minor,
         vat_minor = excluded.vat_minor,
         gross_minor = excluded.gross_minor,
         vat_breakdown = excluded.vat_breakdown,
         extraction_status = 'extracted',
         extraction_error = null,
         parser_version = excluded.parser_version,
         payment_due_date = excluded.payment_due_date,
         extracted_at = now()`,
      [
        documentId,
        organizationId,
        fields.sellerName?.value ?? null,
        fields.sellerNip?.value ?? null,
        fields.buyerName?.value ?? null,
        fields.buyerNip?.value ?? null,
        fields.invoiceNumber?.value ?? null,
        fields.issueDate?.value ?? null,
        fields.saleDate?.value ?? fields.issueDate?.value ?? null,
        fields.currency?.value ?? "PLN",
        fx.fxRateMicro,
        fx.fxRateDate,
        fx.fxTableNo,
        fx.baseNetMinor,
        fx.baseVatMinor,
        fx.baseGrossMinor,
        fields.netMinor?.value ?? null,
        fields.vatMinor?.value ?? null,
        fields.grossMinor?.value ?? null,
        JSON.stringify(vatBreakdown(fields)),
        EXTRACTION_PARSER_VERSION,
        fields.paymentDueDate?.value ?? null,
      ],
    );
    await client.query(
      `update document_extractions
          set status = 'confirmed', confirmed_by = $3, confirmed_at = now(),
              updated_at = now()
        where organization_id = $1 and document_id = $2`,
      [organizationId, documentId, actorUserId],
    );
    await client.query(
      `update documents set status = 'processed'
        where organization_id = $1 and id = $2`,
      [organizationId, documentId],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "document.extraction.confirmed",
      subject: current.evidenceId,
      occurredAt: new Date().toISOString(),
      details: {
        documentId,
        invoiceNumber: fields.invoiceNumber?.value ?? "",
        sellerNip: fields.sellerNip?.value ?? "",
        grossMinor: String(fields.grossMinor?.value ?? ""),
        vatMinor: String(fields.vatMinor?.value ?? ""),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const record = await getExtraction(pool, organizationId, documentId);
  if (!record) throw new ExtractionError("Nie znaleziono ekstrakcji dokumentu.", 404);
  return record;
}

export async function rejectExtraction(
  pool: Pool,
  organizationId: string,
  documentId: string,
  actorUserId: string,
  reason: string,
): Promise<ExtractionRecord> {
  const current = await getExtraction(pool, organizationId, documentId);
  if (!current) throw new ExtractionError("Nie znaleziono ekstrakcji dokumentu.", 404);
  if (current.status === "confirmed") {
    throw new ExtractionError(
      "Potwierdzonej ekstrakcji nie można odrzucić — dane już zasilają obliczenia podatkowe.",
      409,
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update document_extractions
          set status = 'rejected', updated_at = now()
        where organization_id = $1 and document_id = $2`,
      [organizationId, documentId],
    );
    await client.query(
      `update documents set status = 'rejected'
        where organization_id = $1 and id = $2`,
      [organizationId, documentId],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "document.extraction.rejected",
      subject: current.evidenceId,
      occurredAt: new Date().toISOString(),
      details: { documentId, reason: reason.slice(0, 500) },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  const record = await getExtraction(pool, organizationId, documentId);
  if (!record) throw new ExtractionError("Nie znaleziono ekstrakcji dokumentu.", 404);
  return record;
}
