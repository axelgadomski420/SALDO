import { NextResponse } from "next/server";
import { validateDocumentBytes } from "@/domain/documents";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { attachJpkUpo } from "@/server/tax/jpk";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Upload the UPO obtained after external submission. Attaching a UPO
 * marks the file accepted in SALDO's records; SALDO itself never
 * submits to MF and never invents a UPO.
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
  const guard = await guardOrganization(pool, organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return await jsonError(400, "Dołącz plik UPO (file).");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateDocumentBytes(bytes);
  if (!validation.ok) return await jsonError(validation.status, validation.error);
  const record = await attachJpkUpo(
    pool,
    organizationId as string,
    guard.user.id,
    String(form.get("fileId") ?? ""),
    file.name || "UPO.xml",
    bytes,
  );
  if (!record) return await jsonError(404, "Nie znaleziono pliku JPK.");
  return NextResponse.json(await localizePayload({ file: record }));
});
