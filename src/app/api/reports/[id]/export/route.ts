import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { exportSavedReport } from "@/server/reports/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Export a saved report as CSV (Polish Excel) or printable HTML
 * (print to PDF from the browser — native PDF is out of scope).
 */
export const GET = withApiErrors(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "reports:read");
  if (!guard.ok) return guard.response;
  const format = url.searchParams.get("format") ?? "csv";
  if (format !== "csv" && format !== "html") {
    return await jsonError(400, "Format eksportu musi być csv albo html.");
  }
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return await jsonError(404, "Nie znaleziono raportu.");
  }
  const exported = await exportSavedReport(
    pool,
    organizationId as string,
    id,
    format,
    guard.user.id,
  );
  if (!exported) return await jsonError(404, "Nie znaleziono raportu.");
  return new Response(exported.content, {
    headers: {
      "content-type": exported.contentType,
      "content-disposition": `attachment; filename="${exported.filename}"`,
    },
  });
});
