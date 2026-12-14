import { localDateInTimezone } from "@/domain/briefing";
import { monthStart, validateReportPeriod } from "@/domain/reports";
import { buildReportForOrganization } from "@/server/reports/service";
import { v1Error, v1Guard, v1Json } from "@/server/publicApi/http";
import { PublicApiError } from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** GET /api/v1/reports/summary?from&to — financial report. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await v1Guard(request, "reports:read");
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const today = localDateInTimezone(new Date(), "Europe/Warsaw");
  const from = params.get("from") ?? monthStart(today);
  const to = params.get("to") ?? today;
  const validated = validateReportPeriod(from, to, today);
  if (!validated.ok) return v1Error(request, new PublicApiError(400, validated.error));
  const { context, report } = await buildReportForOrganization(
    guard.pool,
    guard.auth.organizationId,
    validated.period,
  );
  return v1Json(request, {
    organization: { id: context.id, legalName: context.legalName, kind: context.kind },
    report: report as unknown as Record<string, unknown>,
  });
});
