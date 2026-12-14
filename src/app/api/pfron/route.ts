import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  PfronError,
  buildPackage,
  calculateSubsidyForPeriod,
  createCertificate,
  createWnugCalculation,
  listCertificates,
  listPackages,
  listSubsidyCalculations,
  markPackagePaid,
  markPackageSubmitted,
  revealCauseSymbol,
} from "@/server/pfron/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * PFRON / SODiR (etap 1). Dane orzeczeń to szczególna kategoria RODO:
 * odczyty wymagają hr:read, zapisy i wyliczenia payroll:run (jak
 * deklaracje płacowe), każdy odczyt jest audytowany w serwisie,
 * symbol przyczyny nie występuje w odpowiedziach list — odsłonięcie
 * wyłącznie osobną, audytowaną akcją.
 *
 * GET  ?organizationId=                       orzeczenia + pakiety
 * GET  ?organizationId=&period=YYYY-MM        wyliczenia okresu
 * GET  ?organizationId=&revealCauseSymbol=<certificateId>
 * POST actions: create-certificate | calculate-subsidy | build-package |
 *               package-submitted | package-paid | create-wnug
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const reveal = params.get("revealCauseSymbol");
  const guard = await guardOrganization(
    pool,
    organizationId,
    reveal ? "payroll:run" : "hr:read",
  );
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  try {
    if (reveal) {
      const causeSymbol = await revealCauseSymbol(
        pool, orgId, guard.user.id, reveal,
      );
      return NextResponse.json(await localizePayload({ causeSymbol }));
    }
    const period = params.get("period");
    if (period) {
      const calculations = await listSubsidyCalculations(
        pool, orgId, guard.user.id, period,
      );
      return NextResponse.json(await localizePayload({ calculations }));
    }
    const today = new Date().toISOString().slice(0, 10);
    const [certificates, packages] = await Promise.all([
      listCertificates(pool, orgId, guard.user.id, today),
      listPackages(pool, orgId, guard.user.id),
    ]);
    return NextResponse.json(await localizePayload({ certificates, packages }));
  } catch (error) {
    if (error instanceof PfronError) return await jsonError(error.status, error.message);
    throw error;
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowy JSON.");
  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId : null;
  const guard = await guardOrganization(pool, organizationId, "payroll:run");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const action = typeof body.action === "string" ? body.action : "";
  const today = new Date().toISOString().slice(0, 10);
  try {
    switch (action) {
      case "create-certificate": {
        const certificate = await createCertificate(
          pool, orgId, guard.user.id,
          {
            employeeId: typeof body.employeeId === "string" ? body.employeeId : "",
            degree: body.degree,
            specialCondition: body.specialCondition === true,
            causeSymbol: typeof body.causeSymbol === "string" ? body.causeSymbol : null,
            certificateNumber: typeof body.certificateNumber === "string" ? body.certificateNumber : null,
            validFrom: body.validFrom,
            validTo: typeof body.validTo === "string" && body.validTo ? body.validTo : null,
            issuingAuthority: typeof body.issuingAuthority === "string" ? body.issuingAuthority : null,
          },
          today,
        );
        return NextResponse.json(await localizePayload({ certificate }));
      }
      case "calculate-subsidy": {
        const calculations = await calculateSubsidyForPeriod(
          pool, orgId, guard.user.id, body.period,
          { businessActivity: body.businessActivity !== false },
        );
        return NextResponse.json(await localizePayload({ calculations }));
      }
      case "build-package": {
        const pkg = await buildPackage(pool, orgId, guard.user.id, body.period);
        return NextResponse.json(await localizePayload({ package: pkg }));
      }
      case "package-submitted": {
        const pkg = await markPackageSubmitted(
          pool, orgId, guard.user.id,
          typeof body.packageId === "string" ? body.packageId : "",
          typeof body.evidence === "string" ? body.evidence : "",
        );
        return NextResponse.json(await localizePayload({ package: pkg }));
      }
      case "package-paid": {
        const pkg = await markPackagePaid(
          pool, orgId, guard.user.id,
          typeof body.packageId === "string" ? body.packageId : "",
        );
        return NextResponse.json(await localizePayload({ package: pkg }));
      }
      case "create-wnug": {
        const wnug = await createWnugCalculation(pool, orgId, guard.user.id, {
          period: body.period,
          degree: body.degree,
          pensionContributionsMinor: body.pensionContributionsMinor,
          paidInFullAndOnTime: body.paidInFullAndOnTime !== false,
        });
        return NextResponse.json(await localizePayload({ wnug }));
      }
      default:
        return await jsonError(400, "Nieznana akcja PFRON.");
    }
  } catch (error) {
    if (error instanceof PfronError) return await jsonError(error.status, error.message);
    throw error;
  }
});
