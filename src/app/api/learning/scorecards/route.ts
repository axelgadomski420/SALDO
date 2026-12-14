import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  listLearningParameters,
  loadScorecards,
  loadWeeklyLearningLines,
} from "@/server/learning/service";
import { withApiErrors } from "@/server/apiErrors";

/** LEARNING scorecards: effectiveness, false alarms, calibration, drift. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "learning:read");
  if (!guard.ok) return guard.response;
  const [scorecards, parameters, weeklyReport] = await Promise.all([
    loadScorecards(pool, organizationId as string),
    listLearningParameters(pool, organizationId as string),
    loadWeeklyLearningLines(pool, organizationId as string),
  ]);
  return NextResponse.json(await localizePayload({
    scorecards,
    parameters,
    weeklyReport,
    boundary:
      "LEARNING proponuje zmiany parametrów priorytetów w granicach ±15 pkt po backteście shadow; aktywuje je wyłącznie decyzja człowieka. Reguły podatkowe, uprawnienia i kod nigdy nie zmieniają się automatycznie.",
  }));
});
