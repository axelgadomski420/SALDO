import { NextResponse } from "next/server";
import { localDateInTimezone } from "@/domain/briefing";
import { monthStart, validateReportPeriod } from "@/domain/reports";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { buildReportForOrganization } from "@/server/reports/service";
import { withApiErrors } from "@/server/apiErrors";

/** Financial report for a period (default: current month to today). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const url = new URL(request.url);
  const guard = await guardOrganization(
    pool,
    url.searchParams.get("organizationId"),
    "reports:read",
  );
  if (!guard.ok) return guard.response;
  const today = localDateInTimezone(new Date(), "Europe/Warsaw");
  const from = url.searchParams.get("from") ?? monthStart(today);
  const to = url.searchParams.get("to") ?? today;
  const validated = validateReportPeriod(from, to, today);
  if (!validated.ok) return await jsonError(400, validated.error);
  try {
    const { context, report } = await buildReportForOrganization(
      pool,
      url.searchParams.get("organizationId") as string,
      validated.period,
    );
    return NextResponse.json(await localizePayload({
      organization: { id: context.id, legalName: context.legalName, kind: context.kind },
      report,
    }));
  } catch (error) {
    return await jsonError(
      500,
      error instanceof Error ? error.message : "Nie udało się zbudować raportu.",
    );
  }
});
