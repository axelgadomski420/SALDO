import { NextResponse } from "next/server";
import { MAX_DOCUMENT_BYTES, validateDocumentBytes } from "@/domain/documents";
import {
  IMPORT_FIELDS,
  type ImportField,
  type ImportKind,
} from "@/domain/onboarding";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  importInvoicesCsv,
  previewInvoiceImport,
} from "@/server/onboarding/importInvoices";
import { OnboardingError } from "@/server/onboarding/service";

/**
 * Historical invoice CSV import. Multipart fields: organizationId, file,
 * kind (sales|purchase), mode (all-or-nothing|partial), preview=1 for a
 * dry-run report, mapping as JSON {field: headerName} for manual column
 * mapping. The import file becomes an evidence document (Evidence ID).
 */
export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, "Oczekiwano formularza z plikiem (multipart).");
  }
  const organizationId = form.get("organizationId");
  const file = form.get("file");
  const kindRaw = form.get("kind");
  const modeRaw = form.get("mode");
  const preview = form.get("preview") === "1" || form.get("preview") === "true";
  if (typeof organizationId !== "string" || !organizationId) {
    return jsonError(400, "Podaj organizację (organizationId).");
  }
  if (!(file instanceof File)) {
    return jsonError(400, "Dołącz plik CSV z fakturami (file).");
  }
  if (kindRaw !== "sales" && kindRaw !== "purchase") {
    return jsonError(400, "Podaj rodzaj importu: sales (sprzedażowe) albo purchase (zakupowe).");
  }
  const kind = kindRaw as ImportKind;
  const mode = modeRaw === "partial" ? "partial" : "all-or-nothing";

  let mapping: Partial<Record<ImportField, string>> = {};
  const mappingRaw = form.get("mapping");
  if (typeof mappingRaw === "string" && mappingRaw.trim()) {
    try {
      const parsed = JSON.parse(mappingRaw) as Record<string, unknown>;
      for (const field of IMPORT_FIELDS) {
        if (typeof parsed[field] === "string" && parsed[field]) {
          mapping[field] = parsed[field] as string;
        }
      }
    } catch {
      return jsonError(400, "Mapowanie kolumn musi być poprawnym JSON-em.");
    }
  }

  const guard = await guardOrganization(pool, organizationId, "import:write");
  if (!guard.ok) return guard.response;
  if (file.size === 0) return jsonError(400, "Plik jest pusty.");
  if (file.size > MAX_DOCUMENT_BYTES) {
    return jsonError(413, "Plik importu jest za duży (maks. 25 MB).");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateDocumentBytes(bytes);
  if (!validation.ok || validation.detected.type !== "csv") {
    return jsonError(
      415,
      "Import historyczny przyjmuje plik CSV z nagłówkiem (np. numer;data wystawienia;kontrahent;nip;netto;vat;brutto).",
    );
  }

  try {
    if (preview) {
      const report = await previewInvoiceImport(pool, {
        organizationId,
        kind,
        bytes,
        mapping,
      });
      return NextResponse.json({ preview: report });
    }
    const report = await importInvoicesCsv(pool, {
      organizationId,
      actorUserId: guard.user.id,
      kind,
      mode,
      filename: file.name,
      bytes,
      mapping,
    });
    return NextResponse.json({ report }, { status: 201 });
  } catch (error) {
    if (error instanceof OnboardingError) {
      return jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
}
