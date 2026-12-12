import { NextResponse } from "next/server";
import { localDateInTimezone } from "@/domain/briefing";
import { validateReportPeriod } from "@/domain/reports";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { generateAndSaveReport } from "@/server/reports/service";

/**
 * Generate and save a report on demand. Idempotent per kind+period
 * unless force=true regenerates the payload from current data.
 */
export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Nieprawidłowe dane żądania.");
  const guard = await guardOrganization(pool, body.organizationId, "reports:manage");
  if (!guard.ok) return guard.response;
  const today = localDateInTimezone(new Date(), "Europe/Warsaw");
  const validated = validateReportPeriod(body.from, body.to, today);
  if (!validated.ok) return jsonError(400, validated.error);
  const kind = body.kind === "monthly" ? "monthly" : "summary";
  try {
    const result = await generateAndSaveReport(
      pool,
      body.organizationId as string,
      validated.period,
      {
        kind,
        source: "manual",
        userId: guard.user.id,
        force: body.force === true,
      },
    );
    return NextResponse.json(
      {
        report: result.saved,
        created: result.created,
        organizationName: result.organizationName,
      },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return jsonError(
      500,
      error instanceof Error ? error.message : "Nie udało się wygenerować raportu.",
    );
  }
}
