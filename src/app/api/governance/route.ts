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
  GovernanceError,
  addBody,
  addConflict,
  addMeeting,
  addMember,
  addResolution,
  addShareholder,
  addShareholderLoan,
  addStatuteVersion,
  addVolunteer,
  completeObligation,
  getGovernance,
  mapActivityAccount,
  updateGovernanceProfile,
} from "@/server/governance/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SALDO GOVERNANCE: COMPANY (organy, wspólnicy, zgromadzenia,
 * uchwały z kworum, obowiązki zarządu, KRS/CRBR) i FOUNDATION
 * (statut, organy, rozdzielenie działalności, sprawozdanie do
 * ministra/OPP, wolontariat). Zgłoszenia do rejestrów są ręczne;
 * SALDO tworzy zadania i terminy, nie udaje złożenia.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "governance:read");
  if (!guard.ok) return guard.response;
  try {
    const data = await getGovernance(
      pool, organizationId as string, guard.user.id);
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof GovernanceError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

function intOr(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function optionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function optionalStr(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "governance:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actorUserId = guard.user.id;
  const today = new Date().toISOString().slice(0, 10);
  try {
    switch (body.action) {
      case "profile": {
        const result = await updateGovernanceProfile(pool, {
          organizationId: orgId, actorUserId,
          fiscalYearEndMonth: optionalInt(body.fiscalYearEndMonth) ?? undefined,
          fiscalYearEndDay: optionalInt(body.fiscalYearEndDay) ?? undefined,
          shareCapitalMinor: optionalInt(body.shareCapitalMinor),
          meetingQuorumBps: optionalInt(body.meetingQuorumBps),
          bodyQuorumBps: optionalInt(body.bodyQuorumBps),
          majorityBps: optionalInt(body.majorityBps) ?? undefined,
          supervisingMinister: optionalStr(body.supervisingMinister),
          oppStatus: optionalStr(body.oppStatus) ?? undefined,
          oppSince: optionalStr(body.oppSince),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "body": {
        const result = await addBody(pool, {
          organizationId: orgId, actorUserId,
          kind: String(body.kind ?? ""), name: String(body.name ?? ""),
          termYears: optionalInt(body.termYears),
        });
        return NextResponse.json(await localizePayload({ body: result }), { status: 201 });
      }
      case "member": {
        const result = await addMember(pool, {
          organizationId: orgId, actorUserId,
          bodyId: String(body.bodyId ?? ""),
          personName: String(body.personName ?? ""),
          role: String(body.role ?? "member"),
          termStart: String(body.termStart ?? today),
          termEnd: optionalStr(body.termEnd),
        });
        return NextResponse.json(await localizePayload({ member: result }), { status: 201 });
      }
      case "shareholder": {
        const result = await addShareholder(pool, {
          organizationId: orgId, actorUserId,
          name: String(body.name ?? ""),
          sharesCount: intOr(body.sharesCount, 0),
          shareValueMinor: intOr(body.shareValueMinor, 0),
          votesPerShare: intOr(body.votesPerShare, 1),
          acquiredDate: optionalStr(body.acquiredDate),
        });
        return NextResponse.json(await localizePayload({ shareholder: result }), { status: 201 });
      }
      case "meeting": {
        const result = await addMeeting(pool, {
          organizationId: orgId, actorUserId,
          bodyKind: String(body.bodyKind ?? "shareholders"),
          kind: String(body.kind ?? "ordinary"),
          title: String(body.title ?? ""),
          meetingDate: String(body.meetingDate ?? today),
          agenda: optionalStr(body.agenda),
          status: String(body.status ?? "planned"),
          protocolDocumentId: optionalStr(body.protocolDocumentId),
          protocolText: optionalStr(body.protocolText),
        });
        return NextResponse.json(await localizePayload({ meeting: result }), { status: 201 });
      }
      case "resolution": {
        const result = await addResolution(pool, {
          organizationId: orgId, actorUserId,
          meetingId: optionalStr(body.meetingId),
          bodyKind: String(body.bodyKind ?? "shareholders"),
          number: String(body.number ?? ""),
          title: String(body.title ?? ""),
          subjectKind: String(body.subjectKind ?? "other"),
          fiscalYear: optionalInt(body.fiscalYear),
          adoptedDate: optionalStr(body.adoptedDate),
          votesFor: intOr(body.votesFor, 0),
          votesAgainst: intOr(body.votesAgainst, 0),
          votesAbstain: intOr(body.votesAbstain, 0),
          documentId: optionalStr(body.documentId),
        });
        return NextResponse.json(await localizePayload({ resolution: result }), { status: 201 });
      }
      case "obligation-complete": {
        const result = await completeObligation(pool, {
          organizationId: orgId, actorUserId,
          obligationId: String(body.obligationId ?? ""),
          evidenceDocumentId: optionalStr(body.evidenceDocumentId),
          note: optionalStr(body.note),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "statute": {
        const result = await addStatuteVersion(pool, {
          organizationId: orgId, actorUserId,
          effectiveFrom: String(body.effectiveFrom ?? today),
          goals: optionalStr(body.goals),
          activityUnpaid: body.activityUnpaid !== false,
          activityPaid: body.activityPaid === true,
          activityBusiness: body.activityBusiness === true,
          documentId: optionalStr(body.documentId),
        });
        return NextResponse.json(await localizePayload({ statute: result }), { status: 201 });
      }
      case "activity-account": {
        const result = await mapActivityAccount(pool, {
          organizationId: orgId, actorUserId,
          accountCode: String(body.accountCode ?? ""),
          activityKind: String(body.activityKind ?? ""),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "volunteer": {
        const result = await addVolunteer(pool, {
          organizationId: orgId, actorUserId,
          fullName: String(body.fullName ?? ""),
          scope: String(body.scope ?? ""),
          startDate: String(body.startDate ?? today),
          endDate: optionalStr(body.endDate),
          writtenAgreement: body.writtenAgreement === true,
          documentId: optionalStr(body.documentId),
        });
        return NextResponse.json(await localizePayload({ volunteer: result }), { status: 201 });
      }
      case "conflict": {
        const result = await addConflict(pool, {
          organizationId: orgId, actorUserId,
          personName: String(body.personName ?? ""),
          description: String(body.description ?? ""),
          declaredDate: String(body.declaredDate ?? today),
          mitigation: optionalStr(body.mitigation),
        });
        return NextResponse.json(await localizePayload({ conflict: result }), { status: 201 });
      }
      case "shareholder-loan": {
        const result = await addShareholderLoan(pool, {
          organizationId: orgId, actorUserId,
          shareholderName: String(body.shareholderName ?? ""),
          direction: String(body.direction ?? "to_company"),
          principalMinor: intOr(body.principalMinor, 0),
          interestRateBps: optionalInt(body.interestRateBps),
          startDate: String(body.startDate ?? today),
          dueDate: optionalStr(body.dueDate),
          documentId: optionalStr(body.documentId),
        });
        return NextResponse.json(await localizePayload({ loan: result }), { status: 201 });
      }
      default:
        return await jsonError(400, "Nieznana akcja governance.");
    }
  } catch (error) {
    if (error instanceof GovernanceError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
