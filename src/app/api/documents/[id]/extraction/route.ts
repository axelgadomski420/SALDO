import { NextResponse } from "next/server";
import type { FieldPatch } from "@/domain/extraction";
import { guardDocument } from "@/server/documents/apiGuard";
import {
  ExtractionError,
  getExtraction,
  patchExtractionFields,
} from "@/server/documents/extraction";
import { jsonError, readJsonBody } from "@/server/http";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guarded = await guardDocument(id, "documents:read");
  if (!guarded.ok) return guarded.response;
  const { pool, organizationId } = guarded.guard;
  const extraction = await getExtraction(pool, organizationId, id);
  if (!extraction) {
    return jsonError(404, "Dokument nie ma jeszcze ekstrakcji. Uruchom ją przyciskiem ekstrakcji.");
  }
  return NextResponse.json({ extraction });
}

export async function PATCH(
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
    return jsonError(400, "Podaj listę korekt pól (patches).");
  }
  try {
    const extraction = await patchExtractionFields(
      pool,
      organizationId,
      id,
      user.id,
      patches as FieldPatch[],
    );
    return NextResponse.json({ extraction });
  } catch (error) {
    if (error instanceof ExtractionError) {
      return jsonError(error.status, error.message);
    }
    throw error;
  }
}
