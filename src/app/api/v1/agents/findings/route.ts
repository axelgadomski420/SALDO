import { decodeCursor, encodeCursor, parseLimit } from "@/domain/publicApi";
import { listFindings } from "@/server/agents/service";
import { v1Error, v1Guard, v1Json } from "@/server/publicApi/http";
import { PublicApiError } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** GET /api/v1/agents/findings — findings, cursor pagination. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await v1Guard(request, "agents:read");
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const status = params.get("status");
  if (status !== null && !["open", "acknowledged", "dismissed"].includes(status)) {
    return v1Error(request, new PublicApiError(400, "Nieznany status ustaleń."));
  }
  const limit = parseLimit(params.get("limit"));
  const cursor = decodeCursor(params.get("cursor"));
  if (params.get("cursor") && !cursor) {
    return v1Error(request, new PublicApiError(400, "Nieprawidłowy kursor paginacji."));
  }
  const all = await listFindings(guard.pool, guard.auth.organizationId, status);
  const sorted = [...all].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)),
  );
  const start = cursor
    ? sorted.findIndex(
        (f) => String(f.createdAt) < cursor.createdAt ||
          (String(f.createdAt) === cursor.createdAt && String(f.id) < cursor.id),
      )
    : 0;
  const page = start === -1 ? [] : sorted.slice(start, start + limit);
  const last = page[page.length - 1];
  const hasMore = start !== -1 && start + limit < sorted.length;
  return v1Json(request, {
    findings: page as unknown as Record<string, unknown>[],
    nextCursor: hasMore && last ? encodeCursor(String(last.createdAt), String(last.id)) : null,
  });
});
