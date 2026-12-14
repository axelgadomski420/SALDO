import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { privacyErrorResponse } from "@/server/privacy/http";
import { downloadExport } from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/** One-time ZIP download: session requester + token, file deleted after. */
export const GET = withApiErrors(async function GET(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const token = new URL(request.url).searchParams.get("token") ?? "";
  try {
    const { zip, fileName } = await downloadExport(context.pool, {
      userId: context.user.id,
      token,
      metadata: requestMetadata(request),
    });
    return new NextResponse(new Uint8Array(zip), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${fileName}"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
