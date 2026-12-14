import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import {
  MAX_DOCUMENT_BYTES,
  decideUpload,
  generateEvidenceId,
  sanitizeOriginalFilename,
  storageKeyFor,
  validateDocumentBytes,
} from "@/domain/documents";
import { can } from "@/domain/organizations";
import { appendAudit } from "@/server/audit";
import { billingAccessForOrganization } from "@/server/billing/service";
import { mfaPolicyBlock } from "@/server/auth/policy";
import { currentUser } from "@/server/currentUser";
import { getPool, isUniqueViolation } from "@/server/db";
import {
  DOCUMENT_COLUMNS,
  documentMetadata,
  membershipRole,
  type DocumentRow,
} from "@/server/documents/documents";
import {
  avUnscannedPolicy,
  scanBytes,
} from "@/server/documents/antivirus";
import { avUploadDecision } from "@/domain/runtime-guards";
import { getDocumentStorage } from "@/server/documents/storage";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { extractPurchaseInvoiceForDocument } from "@/server/tax/extraction";
import { emitWebhookEvent } from "@/server/publicApi/service";
import {
  getExtraction,
  tryProcessDocumentExtraction,
} from "@/server/documents/extraction";
import { withApiErrors } from "@/server/apiErrors";

async function findByHash(
  organizationId: string,
  sha256: string,
): Promise<DocumentRow | null> {
  const pool = getPool();
  if (!pool) return null;
  const { rows } = await pool.query(
    `select ${DOCUMENT_COLUMNS} from documents
      where organization_id = $1 and sha256 = $2`,
    [organizationId, sha256],
  );
  return (rows[0] as DocumentRow | undefined) ?? null;
}

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Nie jesteś zalogowany.");

  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");
  if (!organizationId) {
    return await jsonError(400, "Podaj organizację (organizationId).");
  }
  const role = await membershipRole(pool, user.id, organizationId);
  if (!role || !can(role, "documents:read")) {
    return await jsonError(404, "Nie znaleziono organizacji.");
  }
  const policyBlock = await mfaPolicyBlock(pool, user, organizationId, role);
  if (policyBlock) return await jsonError(403, policyBlock, { mfaEnrollmentRequired: true });
  const requestedLimit = Number(url.searchParams.get("limit") ?? 50);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(100, Math.max(1, Math.floor(requestedLimit)))
    : 50;

  const { rows } = await pool.query(
    `select d.id, d.organization_id, d.evidence_id, d.kind,
            d.original_filename, d.mime_type, d.size_bytes, d.status,
            d.sha256, d.source, d.received_at,
            e.status as extraction_status
       from documents d
       left join document_extractions e on e.document_id = d.id
      where d.organization_id = $1
      order by d.received_at desc, d.id desc
      limit $2`,
    [organizationId, limit],
  );
  return NextResponse.json(await localizePayload({
    documents: (rows as DocumentRow[]).map(documentMetadata),
  }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Zaloguj się, aby dodać dokument.");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return await jsonError(400, "Oczekiwano formularza z plikiem (multipart).");
  }
  const organizationId = form.get("organizationId");
  const file = form.get("file");
  if (typeof organizationId !== "string" || !organizationId) {
    return await jsonError(400, "Podaj organizację (organizationId).");
  }
  if (!(file instanceof File)) {
    return await jsonError(400, "Dołącz plik dokumentu (file).");
  }

  const role = await membershipRole(pool, user.id, organizationId);
  if (!role) return await jsonError(404, "Nie znaleziono organizacji.");
  if (!can(role, "documents:write")) {
    return await jsonError(403, "Twoja rola nie pozwala dodawać dokumentów.");
  }
  const policyBlock = await mfaPolicyBlock(pool, user, organizationId, role);
  if (policyBlock) return await jsonError(403, policyBlock, { mfaEnrollmentRequired: true });
  const billingAccess = await billingAccessForOrganization(pool, organizationId);
  if (billingAccess && !billingAccess.writable) {
    return await jsonError(402, billingAccess.reasonPl, {
      billingRequired: true,
      billingState: billingAccess.state,
    });
  }

  if (file.size === 0) return await jsonError(400, "Plik jest pusty.");
  if (file.size > MAX_DOCUMENT_BYTES) {
    return await jsonError(
      413,
      `Plik jest za duży. Maksymalny rozmiar dokumentu to ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MB.`,
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateDocumentBytes(bytes);
  if (!validation.ok) return await jsonError(validation.status, validation.error);
  const { detected } = validation;

  // SEC-06: antivirus scan before anything is stored. Infected files
  // are quarantined (never written to storage); unscanned files follow
  // the operator policy and are flagged, never shown as clean.
  const avScan = await scanBytes(bytes);
  const avDecision = avUploadDecision({
    scanStatus: avScan.status,
    unscannedPolicy: avUnscannedPolicy(),
  });
  if (!avDecision.store) {
    return await jsonError(422, avDecision.reason ?? "Plik odrzucony przez skaner antywirusowy.");
  }

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const decision = decideUpload(await findByHash(organizationId, sha256));
  if (decision.action === "duplicate") {
    await extractPurchaseInvoiceForDocument(
      pool, organizationId, decision.existing.id, bytes,
    ).catch(() => undefined);
    await tryProcessDocumentExtraction(
      pool, organizationId, decision.existing.id, user.id,
    );
    return NextResponse.json(await localizePayload({
      document: documentMetadata(decision.existing),
      duplicate: true,
      extraction: await getExtraction(pool, organizationId, decision.existing.id),
    }));
  }

  const storage = getDocumentStorage();
  const storageKey = storageKeyFor(organizationId, sha256, detected.extension);
  const createdFile = await storage.put(storageKey, bytes);

  // Metadata + audit in one transaction. On failure the just-written file
  // is removed so storage never holds orphans without an Evidence ID —
  // unless a concurrent upload of the same content won the race, in which
  // case that document is the duplicate answer and its file must stay.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const evidenceId = generateEvidenceId(
      new Date().getFullYear(),
      randomBytes(10),
    );
    const client = await pool.connect();
    try {
      await client.query("begin");
      const { rows } = await client.query(
        `insert into documents
           (organization_id, evidence_id, kind, original_filename, mime_type,
            size_bytes, status, storage_key, sha256, source, uploaded_by,
            av_scan_status, av_scanned_at, av_engine, av_detail)
         values ($1, $2, 'unclassified', $3, $4, $5, 'received', $6, $7, 'upload', $8,
                 $9, $10, $11, $12)
         returning ${DOCUMENT_COLUMNS}`,
        [
          organizationId,
          evidenceId,
          sanitizeOriginalFilename(file.name),
          detected.mimeType,
          validation.sizeBytes,
          storageKey,
          sha256,
          user.id,
          avDecision.documentAvStatus,
          avScan.status === "clean" || avScan.status === "infected"
            ? new Date().toISOString()
            : null,
          avScan.engine,
          avScan.detail,
        ],
      );
      const document = rows[0] as DocumentRow;
      await appendAudit(client, {
        organizationId,
        actor: user.id,
        action: "document.received",
        subject: evidenceId,
        occurredAt: new Date().toISOString(),
        details: {
          documentId: document.id,
          sha256,
          mimeType: detected.mimeType,
          sizeBytes: String(validation.sizeBytes),
        },
      });
      await client.query("commit");
      await extractPurchaseInvoiceForDocument(
        pool, organizationId, document.id, bytes,
      ).catch(() => undefined);
      // Synchronous extraction attempt (bounded): PDF text layer locally,
      // scans/images only via an approved OCR provider. Failure or a
      // missing provider leaves the document in the review queue with an
      // explicit reason — intake itself never fails because of extraction.
      await tryProcessDocumentExtraction(
        pool, organizationId, document.id, user.id,
      );
      await emitWebhookEvent(pool, {
        organizationId,
        type: "document.created",
        data: { documentId: document.id, evidenceId, sha256 },
      });
      return NextResponse.json(
        await localizePayload({
          document: documentMetadata(document),
          duplicate: false,
          extraction: await getExtraction(pool, organizationId, document.id),
        }),
        { status: 201 },
      );
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      if (isUniqueViolation(error)) {
        const existing = await findByHash(organizationId, sha256);
        if (existing) {
          return NextResponse.json(await localizePayload({
            document: documentMetadata(existing),
            duplicate: true,
          }));
        }
        continue; // Evidence ID collision: retry with fresh entropy.
      }
      if (createdFile) {
        await storage.delete(storageKey).catch(() => undefined);
      }
      throw error;
    } finally {
      client.release();
    }
  }
  if (createdFile) await storage.delete(storageKey).catch(() => undefined);
  return await jsonError(500, "Nie udało się nadać dokumentowi Evidence ID. Spróbuj ponownie.");
});
