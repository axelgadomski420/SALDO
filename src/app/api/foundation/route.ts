import { NextResponse } from "next/server";
import { localizePayload } from "@/server/http";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { withApiErrors } from "@/server/apiErrors";
import {
  addAsset,
  addBeneficiary,
  addBenefit,
  addDues,
  getFoundation,
  planBenefit,
  renderBeneficiaryList,
  updateFoundationProfile,
} from "@/server/foundation/service";
import type { BenefitKind } from "@/domain/family-foundation";

/**
 * SALDO FOUNDATION — podtypy (fundacja, fundacja rodzinna,
 * stowarzyszenia) w ramach jednego profilu FOUNDATION. Świadczenia
 * fundacji rodzinnej liczy deterministyczny silnik ze źródłem
 * prawnym; brak reguł dla roku = jawny błąd 422, nie ekstrapolacja.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const data = await getFoundation(guard.pool, guard.organizationId, today);
    const params = new URL(request.url).searchParams;
    if (params.get("document") === "beneficiary-list") {
      const text = renderBeneficiaryList({
        legalName: data.legalName,
        generatedAt: today,
        beneficiaries: data.beneficiaries.map((b) => ({
          fullName: b.fullName as string,
          taxGroupLabel: b.taxGroupLabel as string,
          relationship: b.relationship as string | null,
          proportionBps: b.proportionBps as number,
          shareBps: b.shareBps as number | null,
          status: b.status as string,
        })),
      });
      return new NextResponse(text, {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});

function optionalDate(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : null;
}

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = (await readJsonBody(request)) ?? {};
  const orgId = guard.organizationId;
  const actorUserId = guard.userId;
  try {
    switch (body.action) {
      case "profile": {
        const result = await updateFoundationProfile(guard.pool, {
          organizationId: orgId,
          actorUserId,
          subtype: body.subtype,
          registrationDate:
            body.registrationDate === undefined
              ? undefined
              : optionalDate(body.registrationDate),
          statutoryAuditRequired:
            body.statutoryAuditRequired === undefined
              ? undefined
              : body.statutoryAuditRequired === true,
          lastAuditDate:
            body.lastAuditDate === undefined
              ? undefined
              : optionalDate(body.lastAuditDate),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "beneficiary": {
        const result = await addBeneficiary(guard.pool, {
          organizationId: orgId,
          actorUserId,
          body: body as Record<string, unknown>,
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "asset": {
        const result = await addAsset(guard.pool, {
          organizationId: orgId,
          actorUserId,
          body: body as Record<string, unknown>,
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "benefit": {
        const kind = (typeof body.kind === "string" ? body.kind : "benefit") as BenefitKind;
        const result = await addBenefit(guard.pool, {
          organizationId: orgId,
          actorUserId,
          beneficiaryId: typeof body.beneficiaryId === "string" ? body.beneficiaryId : "",
          kind: (["benefit", "dissolution", "hidden_profit"].includes(kind)
            ? kind
            : "benefit") as BenefitKind,
          benefitDate: optionalDate(body.benefitDate) ?? "",
          amountMinor: typeof body.amountMinor === "number" ? Math.trunc(body.amountMinor) : 0,
          status: body.status === "paid" ? "paid" : "planned",
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "benefit-plan": {
        const result = await planBenefit(guard.pool, {
          organizationId: orgId,
          beneficiaryId: typeof body.beneficiaryId === "string" ? body.beneficiaryId : "",
          benefitDate: optionalDate(body.benefitDate) ?? "",
          amountMinor: typeof body.amountMinor === "number" ? Math.trunc(body.amountMinor) : 0,
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "dues": {
        const result = await addDues(guard.pool, {
          organizationId: orgId,
          actorUserId,
          body: body as Record<string, unknown>,
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      default:
        return NextResponse.json(
          await localizePayload({ error: "Nieznana akcja." }),
          { status: 400 },
        );
    }
  } catch (error) {
    return await ngoErrorResponse(error);
  }
});
