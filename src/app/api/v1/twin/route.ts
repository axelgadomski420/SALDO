import { loadTwinBundle } from "@/server/twin/service";
import { v1Guard, v1Json } from "@/server/publicApi/http";
import { withApiErrors } from "@/server/apiErrors";

/** GET /api/v1/twin — Digital Twin (scope twin:read, ETag). */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await v1Guard(request, "twin:read");
  if (!guard.ok) return guard.response;
  const { twin } = await loadTwinBundle(guard.pool, guard.auth.organizationId);
  return v1Json(request, { twin: twin as unknown as Record<string, unknown> });
});
