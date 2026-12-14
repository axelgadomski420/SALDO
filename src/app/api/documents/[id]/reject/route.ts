import { NextResponse } from "next/server";
import { guardDocument } from "@/server/documents/apiGuard";
import {
  ExtractionError,
  rejectExtraction,
} from "@/server/documents/extraction";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guarded = await guardDocument(id, "documents:write");
  if (!guarded.ok) return guarded.response;
  const { pool, user, organizationId } = guarded.guard;
  const body = await readJsonBody(request);
  const reason = typeof body?.reason === "string" ? body.reason : "";
  try {
    const extraction = await rejectExtraction(
      pool,
      organizationId,
      id,
      user.id,
      reason,
    );
    return NextResponse.json(await localizePayload({ extraction }));
  } catch (error) {
    if (error instanceof ExtractionError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
