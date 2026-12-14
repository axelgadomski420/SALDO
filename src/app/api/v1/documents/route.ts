import { createHash, randomBytes } from "node:crypto";
import {
  MAX_DOCUMENT_BYTES,
  decideUpload,
  generateEvidenceId,
  sanitizeOriginalFilename,
  storageKeyFor,
  validateDocumentBytes,
} from "@/domain/documents";
import {
  decodeCursor,
  encodeCursor,
  parseLimit,
  requestHash,
  validateIdempotencyKey,
} from "@/domain/publicApi";
import { appendAudit } from "@/server/audit";
import { billingAccessForOrganization } from "@/server/billing/service";
import { isUniqueViolation } from "@/server/db";
import {
  DOCUMENT_COLUMNS,
  documentMetadata,
  type DocumentRow,
} from "@/server/documents/documents";
import { getExtraction, tryProcessDocumentExtraction } from "@/server/documents/extraction";
import { getDocumentStorage } from "@/server/documents/storage";
import { v1Error, v1Guard, v1Json } from "@/server/publicApi/http";
import {
  PublicApiError,
  auditApiWrite,
  emitWebhookEvent,
  withIdempotency,
} from "@/server/publicApi/service";
import { extractPurchaseInvoiceForDocument } from "@/server/tax/extraction";
import { withApiErrors } from "@/server/apiErrors";

/** GET /api/v1/documents — cursor-paginated document metadata. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await v1Guard(request, "documents:read");
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const limit = parseLimit(params.get("limit"));
  const cursor = decodeCursor(params.get("cursor"));
  if (params.get("cursor") && !cursor) {
    return v1Error(request, new PublicApiError(400, "Nieprawidłowy kursor paginacji."));
  }
  const { rows } = await guard.pool.query(
    `select d.id, d.organization_id, d.evidence_id, d.kind,
            d.original_filename, d.mime_type, d.size_bytes, d.status,
            d.sha256, d.source, d.received_at,
            e.status as extraction_status
       from documents d
       left join document_extractions e on e.document_id = d.id
      where d.organization_id = $1
        and ($2::timestamptz is null
             or (d.received_at, d.id) < ($2::timestamptz, $3::uuid))
      order by d.received_at desc, d.id desc
      limit $4`,
    [
      guard.auth.organizationId,
      cursor?.createdAt ?? null,
      cursor?.id ?? null,
      limit + 1,
    ],
  );
  const page = (rows as DocumentRow[]).slice(0, limit);
  const last = page[page.length - 1] as (DocumentRow & { received_at: string | Date }) | undefined;
  return v1Json(request, {
    documents: page.map(documentMetadata),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor(new Date(last.received_at).toISOString(), last.id)
        : null,
  });
});

/**
 * POST /api/v1/documents — multipart upload through the same intake
 * pipeline as the UI (magic bytes, SHA-256 dedupe, Evidence ID,
 * extraction), with Idempotency-Key support and document.created
 * webhook emission.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await v1Guard(request, "documents:write");
  if (!guard.ok) return guard.response;
  const { pool, auth } = guard;
  const billing = await billingAccessForOrganization(pool, auth.organizationId);
  if (billing && !billing.writable) {
    return v1Error(request, new PublicApiError(402, billing.reasonPl, "error.billingRequired"));
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return v1Error(request, new PublicApiError(400, "Oczekiwano formularza z plikiem (multipart)."));
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return v1Error(request, new PublicApiError(400, "Dołącz plik dokumentu (file)."));
  }
  if (file.size === 0) return v1Error(request, new PublicApiError(400, "Plik jest pusty."));
  if (file.size > MAX_DOCUMENT_BYTES) {
    return v1Error(request, new PublicApiError(413, "Plik jest za duży. Maksymalny rozmiar dokumentu to 25 MB."));
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateDocumentBytes(bytes);
  if (!validation.ok) {
    return v1Error(request, new PublicApiError(validation.status, validation.error));
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const idempotencyKey = validateIdempotencyKey(request.headers.get("idempotency-key"));
  if (request.headers.get("idempotency-key") && !idempotencyKey) {
    return v1Error(request, new PublicApiError(400, "Nieprawidłowy Idempotency-Key."));
  }

  const execute = async (): Promise<{ status: number; body: Record<string, unknown> }> => {
    const findByHash = async (): Promise<DocumentRow | null> => {
      const { rows } = await pool.query(
        `select ${DOCUMENT_COLUMNS} from documents
          where organization_id = $1 and sha256 = $2`,
        [auth.organizationId, sha256],
      );
      return (rows[0] as DocumentRow | undefined) ?? null;
    };
    const decision = decideUpload(await findByHash());
    if (decision.action === "duplicate") {
      return {
        status: 200,
        body: { document: documentMetadata(decision.existing), duplicate: true },
      };
    }
    const storage = getDocumentStorage();
    const storageKey = storageKeyFor(auth.organizationId, sha256, validation.detected.extension);
    const createdFile = await storage.put(storageKey, bytes);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const evidenceId = generateEvidenceId(new Date().getFullYear(), randomBytes(10));
      const client = await pool.connect();
      try {
        await client.query("begin");
        const { rows } = await client.query(
          `insert into documents
             (organization_id, evidence_id, kind, original_filename, mime_type,
              size_bytes, status, storage_key, sha256, source, uploaded_by)
           values ($1,$2,'unclassified',$3,$4,$5,'received',$6,$7,'api',$8)
           returning ${DOCUMENT_COLUMNS}`,
          [
            auth.organizationId, evidenceId, sanitizeOriginalFilename(file.name),
            validation.detected.mimeType, validation.sizeBytes, storageKey,
            sha256, auth.createdBy,
          ],
        );
        const document = rows[0] as DocumentRow;
        await appendAudit(client, {
          organizationId: auth.organizationId,
          actor: `api-key:${auth.prefix}`,
          action: "document.received",
          subject: evidenceId,
          occurredAt: new Date().toISOString(),
          details: { documentId: document.id, sha256, via: "public-api" },
        });
        await client.query("commit");
        await extractPurchaseInvoiceForDocument(pool, auth.organizationId, document.id, bytes)
          .catch(() => undefined);
        if (auth.createdBy) {
          await tryProcessDocumentExtraction(pool, auth.organizationId, document.id, auth.createdBy)
            .catch(() => undefined);
        }
        await emitWebhookEvent(pool, {
          organizationId: auth.organizationId,
          type: "document.created",
          data: { documentId: document.id, evidenceId, sha256 },
        });
        return {
          status: 201,
          body: {
            document: documentMetadata(document),
            duplicate: false,
            extraction: await getExtraction(pool, auth.organizationId, document.id),
          },
        };
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        if (isUniqueViolation(error)) {
          const existing = await findByHash();
          if (existing) {
            return { status: 200, body: { document: documentMetadata(existing), duplicate: true } };
          }
          continue;
        }
        if (createdFile) await storage.delete(storageKey).catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    }
    if (createdFile) await storage.delete(storageKey).catch(() => undefined);
    throw new PublicApiError(500, "Nie udało się nadać dokumentowi Evidence ID. Spróbuj ponownie.");
  };

  try {
    const result = await withIdempotency(pool, {
      auth,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/documents",
      requestHash: requestHash([sha256, file.name]),
      execute,
    });
    if (!result.replayed && result.status === 201) {
      await auditApiWrite(pool, auth, "api.document.uploaded",
        String((result.body.document as { evidenceId?: string })?.evidenceId ?? ""), { sha256 })
        .catch(() => undefined);
    }
    return v1Json(request, result.body, result.status);
  } catch (error) {
    return v1Error(request, error);
  }
});
