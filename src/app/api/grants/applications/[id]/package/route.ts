import { ngoErrorResponse, ngoGuard } from "@/server/ngo/guard";
import { buildApplicationPackage, GrantsError } from "@/server/grants/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Downloadable application package (ZIP + manifest). This is the
 * honest submission route when no authorized integration with the
 * grantor's portal exists: the human submits the package through the
 * official channel named in the call regulation.
 */
export const GET = withApiErrors(async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  try {
    const { zip, filename } = await buildApplicationPackage(
      guard.pool, guard.organizationId, guard.userId, id,
    );
    return new Response(new Uint8Array(zip), {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});
