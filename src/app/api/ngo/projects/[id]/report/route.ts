import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard } from "@/server/ngo/guard";
import { localizePayload } from "@/server/http";
import {
  projectReport,
  renderGrantReportCsv,
  renderGrantReportHtml,
} from "@/server/ngo/service";
import { withApiErrors } from "@/server/apiErrors";

/** Grantor report: JSON by default, ?format=csv or ?format=html. */
export const GET = withApiErrors(async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const params = new URL(request.url).searchParams;
  try {
    const report = await projectReport(guard.pool, guard.organizationId, id, {
      from: params.get("from") ?? undefined,
      to: params.get("to") ?? undefined,
    });
    if (!report) {
      return NextResponse.json(
        await localizePayload({ error: "Nie znaleziono projektu." }),
        { status: 404 },
      );
    }
    const format = params.get("format");
    if (format === "csv") {
      return new NextResponse(renderGrantReportCsv(report), {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="rozliczenie-${id}.csv"`,
        },
      });
    }
    if (format === "html") {
      return new NextResponse(renderGrantReportHtml(report), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return NextResponse.json(await localizePayload({ report }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
