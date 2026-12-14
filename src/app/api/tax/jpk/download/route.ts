import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { downloadJpkXml } from "@/server/tax/jpk";
import { withApiErrors } from "@/server/apiErrors";

/** Download a generated JPK_V7 XML file (audited). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  const result = await downloadJpkXml(
    pool,
    organizationId as string,
    guard.user.id,
    params.get("fileId") ?? "",
  );
  if (!result) return await jsonError(404, "Nie znaleziono pliku JPK.");
  return new Response(Buffer.from(result.bytes), {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "content-disposition": `attachment; filename="${result.filename}"`,
    },
  });
});
