import { NextResponse } from "next/server";
import { getAdminOverview, requirePlatformAdmin } from "@/server/admin/service";
import { withApiErrors } from "@/server/apiErrors";
import { localizePayload } from "@/server/http";

/**
 * GET /api/admin/overview — kokpit administratora platformy.
 * Tylko PLATFORM_ADMIN_EMAILS; każdy podgląd trafia do
 * platform_audit_log (admin.overview.view). Parametr q wyszukuje
 * użytkowników (e-mail/nazwa) i organizacje (nazwa/NIP).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await requirePlatformAdmin();
  if ("error" in guard) return guard.error;
  const q = new URL(request.url).searchParams.get("q") ?? undefined;
  const overview = await getAdminOverview(guard.pool, guard.user, q);
  return NextResponse.json(await localizePayload(overview));
});
