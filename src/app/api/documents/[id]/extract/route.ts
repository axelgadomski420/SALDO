import { NextResponse } from "next/server";
import { guardDocument } from "@/server/documents/apiGuard";
import {
  ExtractionError,
  processDocumentExtraction,
} from "@/server/documents/extraction";
import { jsonError, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guarded = await guardDocument(id, "documents:write");
  if (!guarded.ok) return guarded.response;
  const { pool, user, organizationId } = guarded.guard;
  try {
    const extraction = await processDocumentExtraction(
      pool,
      organizationId,
      id,
      user.id,
    );
    return NextResponse.json(await localizePayload({ extraction }));
  } catch (error) {
    if (error instanceof ExtractionError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
