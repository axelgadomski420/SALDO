import { NextResponse } from "next/server";
import { MAX_DOCUMENT_BYTES, validateDocumentBytes } from "@/domain/documents";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { bankingErrorResponse } from "@/server/banking/http";
import { importStatement } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Statement import (MT940/CSV) — the working path without a banking
 * provider. The file goes through the document pipeline (Evidence ID,
 * SHA-256 dedupe) and transactions are inserted idempotently.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return await jsonError(400, "Oczekiwano formularza z plikiem (multipart).");
  }
  const organizationId = form.get("organizationId");
  const file = form.get("file");
  const accountId = form.get("accountId");
  if (typeof organizationId !== "string" || !organizationId) {
    return await jsonError(400, "Podaj organizację (organizationId).");
  }
  if (!(file instanceof File)) {
    return await jsonError(400, "Dołącz plik wyciągu (file).");
  }
  const guard = await guardOrganization(pool, organizationId, "documents:write");
  if (!guard.ok) return guard.response;
  if (file.size === 0) return await jsonError(400, "Plik jest pusty.");
  if (file.size > MAX_DOCUMENT_BYTES) {
    return await jsonError(413, "Plik wyciągu jest za duży (maks. 25 MB).");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateDocumentBytes(bytes);
  if (
    !validation.ok ||
    (validation.detected.type !== "mt940" && validation.detected.type !== "csv")
  ) {
    return await jsonError(
      415,
      "Wyciąg musi być plikiem MT940 (.sta/.mt940) albo CSV z nagłówkiem daty i kwoty.",
    );
  }
  try {
    const report = await importStatement(pool, {
      organizationId,
      actorUserId: guard.user.id,
      filename: file.name,
      bytes,
      accountId: typeof accountId === "string" && accountId ? accountId : null,
    });
    return NextResponse.json(await localizePayload({ report }), { status: 201 });
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});
