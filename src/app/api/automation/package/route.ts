import { withApiErrors } from "@/server/apiErrors";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";
import {
  buildMonthPackage,
  OfficePackageError,
} from "@/server/officePackage/service";

/**
 * PACZKA MIESIĄCA (LUMEN+, migracja 0058): eksport jednego miesiąca
 * klienta biura jako jeden ZIP z manifestem (lista plików + sumy
 * SHA-256). Tylko dane tej organizacji; wywołujący musi mieć w niej
 * rolę właściciela, administratora albo księgowego. Eksport trafia
 * do audytu organizacji.
 * GET ?organizationId=&period=RRRR-MM
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Nie jesteś zalogowany.");
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId") ?? "";
  const period = params.get("period") ?? "";
  try {
    const result = await buildMonthPackage(pool, {
      organizationId,
      userId: user.id,
      period,
    });
    return new Response(new Uint8Array(result.zip), {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${result.filename}"`,
        "x-saldo-package-files": String(result.manifest.fileCount),
        "x-saldo-package-bytes": String(result.manifest.totalBytes),
      },
    });
  } catch (error) {
    if (error instanceof OfficePackageError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
