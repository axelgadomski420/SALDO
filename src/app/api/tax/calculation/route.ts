import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  calculateTax,
  organizationContext,
  type TaxCalculationKind,
} from "@/server/tax/service";
import { withApiErrors } from "@/server/apiErrors";
import { verifyTaxCalculation } from "@/domain/redteam";
import { recordVerification } from "@/server/redteam/service";

const KINDS: readonly string[] = ["vat", "pit", "cit", "zus"];

/**
 * Deterministic Tax Engine calculation for a period:
 * GET /api/tax/calculation?organizationId=&kind=vat|pit|cit|zus&period=YYYY-MM|YYYY-Qn
 * The result is an estimate with rules, inputs and completeness —
 * never a declaration.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  const kind = params.get("kind") ?? "";
  if (!KINDS.includes(kind)) {
    return await jsonError(400, "Rodzaj obliczenia musi być: vat, pit, cit albo zus.");
  }
  const period = params.get("period") ?? "";
  if (!/^\d{4}-(\d{2}|Q[1-4])$/.test(period)) {
    return await jsonError(400, "Okres musi mieć format RRRR-MM albo RRRR-Qn.");
  }
  const context = await organizationContext(pool, organizationId as string);
  if (!context) return await jsonError(404, "Nie znaleziono organizacji.");
  try {
    const calculation = await calculateTax(
      pool,
      context,
      kind as TaxCalculationKind,
      period,
    );
    // F-04 RED TEAM: independent check of the breakdown identity and
    // rule sources; a discrepancy marks the result for explanation.
    const redTeam = verifyTaxCalculation(calculation);
    await recordVerification(pool, {
      organizationId: organizationId as string,
      subjectId: `tax:${kind}:${period}`,
      checkedBy: guard.user.id,
      verification: redTeam,
    });
    return NextResponse.json(await localizePayload({ calculation, redTeam }));
  } catch (error) {
    return await jsonError(
      400,
      error instanceof Error ? error.message : "Nie można wykonać obliczenia.",
    );
  }
});
