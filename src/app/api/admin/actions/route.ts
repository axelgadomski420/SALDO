import { NextResponse } from "next/server";
import {
  AdminActionError,
  performAdminAction,
  requirePlatformAdmin,
} from "@/server/admin/service";
import { withApiErrors } from "@/server/apiErrors";
import { jsonError, localizePayload, readJsonBody } from "@/server/http";

/**
 * POST /api/admin/actions — akcje administratora platformy:
 * obsługa żądań RODO, komunikaty systemowe, ponawianie zadań
 * dead-letter i globalny kill switch autonomii. Akcje niebezpieczne
 * wymagają confirm: true i powodu ≥10 znaków; każda akcja jest
 * zapisywana w platform_audit_log.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await requirePlatformAdmin();
  if ("error" in guard) return guard.error;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const result = await performAdminAction(guard.pool, guard.user, body);
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof AdminActionError) {
      return await jsonError(400, error.message);
    }
    throw error;
  }
});
