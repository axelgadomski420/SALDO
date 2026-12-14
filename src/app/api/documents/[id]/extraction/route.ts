import { NextResponse } from "next/server";
import type { FieldPatch } from "@/domain/extraction";
import { guardDocument } from "@/server/documents/apiGuard";
import {
  ExtractionError,
  getExtraction,
  patchExtractionFields,
} from "@/server/documents/extraction";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guarded = await guardDocument(id, "documents:read");
  if (!guarded.ok) return guarded.response;
  const { pool, organizationId } = guarded.guard;
  const extraction = await getExtraction(pool, organizationId, id);
  if (!extraction) {
    return await jsonError(404, "Dokument nie ma jeszcze ekstrakcji. Uruchom ją przyciskiem ekstrakcji.");
  }
  return NextResponse.json(await localizePayload({ extraction }));
});

export const PATCH = withApiErrors(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guarded = await guardDocument(id, "documents:write");
  if (!guarded.ok) return guarded.response;
  const { pool, user, organizationId } = guarded.guard;
  const body = await readJsonBody(request);
  const patches = body?.patches;
  if (!Array.isArray(patches) || patches.length === 0) {
    return await jsonError(400, "Podaj listę korekt pól (patches).");
  }
  try {
    const extraction = await patchExtractionFields(
      pool,
      organizationId,
      id,
      user.id,
      patches as FieldPatch[],
    );
    return NextResponse.json(await localizePayload({ extraction }));
  } catch (error) {
    if (error instanceof ExtractionError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
