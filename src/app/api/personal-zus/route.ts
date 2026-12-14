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
  PersonalZusError,
  addZusContribution,
  addZusPeriod,
  checkBenefit,
  createZusLetter,
  getPersonalZus,
  importZusFromPit11,
  registerZusDecision,
  runPensionEstimate,
  upsertZusProfile,
} from "@/server/personal-zus/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * C3 ZUS obywatela.
 * GET  ?organizationId=   profil, okresy, składki, decyzje, szacunki
 * POST actions: profile | period-add | contribution-add |
 *   import-pit11 | estimate | benefit-check | letter | decision
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "zus:read");
  if (!guard.ok) return guard.response;
  try {
    const data = await getPersonalZus(pool, organizationId as string);
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof PersonalZusError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "zus:manage");
  if (!guard.ok) return guard.response;
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (body.action) {
      case "profile":
        return NextResponse.json(await localizePayload({
          profile: await upsertZusProfile(pool, orgId, userId, body),
        }));
      case "period-add":
        return NextResponse.json(await localizePayload({
          period: await addZusPeriod(pool, orgId, userId, body),
        }), { status: 201 });
      case "contribution-add":
        return NextResponse.json(await localizePayload({
          contribution: await addZusContribution(pool, orgId, userId, body),
        }), { status: 201 });
      case "import-pit11":
        return NextResponse.json(await localizePayload(
          await importZusFromPit11(pool, orgId, userId, body.consent),
        ), { status: 201 });
      case "estimate":
        return NextResponse.json(await localizePayload(
          await runPensionEstimate(pool, orgId, userId, body),
        ), { status: 201 });
      case "benefit-check":
        return NextResponse.json(await localizePayload(checkBenefit(body)));
      case "letter":
        return NextResponse.json(await localizePayload(
          await createZusLetter(pool, orgId, userId, body),
        ), { status: 201 });
      case "decision":
        return NextResponse.json(await localizePayload(
          await registerZusDecision(pool, orgId, userId, body),
        ), { status: 201 });
      default:
        return await jsonError(400, "Nieznana akcja ZUS obywatela.");
    }
  } catch (error) {
    if (error instanceof PersonalZusError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
