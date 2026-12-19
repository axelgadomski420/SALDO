import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { GovernanceError } from "@/server/governance/service";
import {
  addBeneficialOwner,
  addOrgPerson,
  addServiceFirm,
  importBoardFromKrsExtract,
  importBoardFromLatestSnapshot,
  listBeneficialOwners,
  listOrgPeople,
  listOrganizationPeople,
  listServiceFirms,
  updateBeneficialOwner,
  updateOrgPerson,
  updateServiceFirm,
} from "@/server/governance/people";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SALDO MODEL LUDZI W ORGANIZACJI (COMPANY + FOUNDATION): widok
 * zbiorczy wszystkich ludzi organizacji, import zarządu z odpisu
 * KRS, rejestr beneficjentów rzeczywistych (CRBR — zgłoszenie ręczne,
 * SALDO prowadzi termin), podmioty obsługi (kancelaria podatkowa,
 * biuro rachunkowe) i osoby współpracujące spoza organów.
 * Kontrola dostępu jak w trasie governance: governance:read /
 * governance:manage.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "governance:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  try {
    const view = params.get("view") ?? "all";
    const data =
      view === "beneficial-owners"
        ? { beneficialOwners: await listBeneficialOwners(pool, orgId) }
        : view === "service-firms"
          ? { serviceFirms: await listServiceFirms(pool, orgId) }
          : view === "collaborators"
            ? { collaborators: await listOrgPeople(pool, orgId) }
            : await listOrganizationPeople(pool, orgId);
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof GovernanceError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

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
      case "import_krs_board": {
        const result = body.payload !== undefined && body.payload !== null
          ? await importBoardFromKrsExtract(pool, {
              organizationId: orgId, actorUserId,
              payload: body.payload,
              register: body.register === "S" ? "S" : "P",
            })
          : await importBoardFromLatestSnapshot(pool, {
              organizationId: orgId, actorUserId,
            });
        return NextResponse.json(await localizePayload({ import: result }));
      }
      case "beneficial_owner": {
        const result = await addBeneficialOwner(pool, {
          organizationId: orgId, actorUserId,
          personName: String(body.personName ?? ""),
          controlBasis: String(body.controlBasis ?? ""),
          shareBps: optionalInt(body.shareBps),
          votingBps: optionalInt(body.votingBps),
          source: String(body.source ?? "manual"),
          validFrom: String(body.validFrom ?? today),
          crbrStatus: String(body.crbrStatus ?? "unknown"),
          notes: optionalStr(body.notes),
        });
        return NextResponse.json(
          await localizePayload({ beneficialOwner: result }), { status: 201 });
      }
      case "beneficial_owner_update": {
        const result = await updateBeneficialOwner(pool, {
          organizationId: orgId, actorUserId,
          ownerId: String(body.ownerId ?? ""),
          personName: optionalStr(body.personName) ?? undefined,
          controlBasis: optionalStr(body.controlBasis) ?? undefined,
          shareBps: optionalInt(body.shareBps),
          votingBps: optionalInt(body.votingBps),
          validFrom: optionalStr(body.validFrom) ?? undefined,
          validTo: optionalStr(body.validTo),
          status: optionalStr(body.status) ?? undefined,
          crbrStatus: optionalStr(body.crbrStatus) ?? undefined,
          crbrFiledAt: optionalStr(body.crbrFiledAt),
          notes: optionalStr(body.notes),
        });
        return NextResponse.json(await localizePayload({ beneficialOwner: result }));
      }
      case "service_firm": {
        const result = await addServiceFirm(pool, {
          organizationId: orgId, actorUserId,
          kind: String(body.kind ?? "other"),
          firmName: String(body.firmName ?? ""),
          firmNip: optionalStr(body.firmNip),
          contactName: optionalStr(body.contactName),
          contactEmail: optionalStr(body.contactEmail),
          contactPhone: optionalStr(body.contactPhone),
          scope: optionalStr(body.scope),
          validFrom: optionalStr(body.validFrom),
          validTo: optionalStr(body.validTo),
        });
        return NextResponse.json(
          await localizePayload({ serviceFirm: result }), { status: 201 });
      }
      case "service_firm_update": {
        const result = await updateServiceFirm(pool, {
          organizationId: orgId, actorUserId,
          firmId: String(body.firmId ?? ""),
          firmName: optionalStr(body.firmName) ?? undefined,
          contactName: optionalStr(body.contactName),
          contactEmail: optionalStr(body.contactEmail),
          contactPhone: optionalStr(body.contactPhone),
          scope: optionalStr(body.scope),
          validFrom: optionalStr(body.validFrom),
          validTo: optionalStr(body.validTo),
          status: optionalStr(body.status) ?? undefined,
        });
        return NextResponse.json(await localizePayload({ serviceFirm: result }));
      }
      case "org_person": {
        const result = await addOrgPerson(pool, {
          organizationId: orgId, actorUserId,
          personName: String(body.personName ?? ""),
          kind: String(body.kind ?? "other"),
          accessLevel: String(body.accessLevel ?? "none"),
          validFrom: optionalStr(body.validFrom),
          validTo: optionalStr(body.validTo),
          source: String(body.source ?? "manual"),
          registryRef: optionalStr(body.registryRef),
          linkedUserId: optionalStr(body.linkedUserId),
          notes: optionalStr(body.notes),
        });
        return NextResponse.json(
          await localizePayload({ orgPerson: result }), { status: 201 });
      }
      case "org_person_update": {
        const result = await updateOrgPerson(pool, {
          organizationId: orgId, actorUserId,
          personId: String(body.personId ?? ""),
          personName: optionalStr(body.personName) ?? undefined,
          accessLevel: optionalStr(body.accessLevel) ?? undefined,
          validFrom: optionalStr(body.validFrom),
          validTo: optionalStr(body.validTo),
          linkedUserId: optionalStr(body.linkedUserId),
          notes: optionalStr(body.notes),
          status: optionalStr(body.status) ?? undefined,
        });
        return NextResponse.json(await localizePayload({ orgPerson: result }));
      }
      default:
        return await jsonError(400, "Nieznana akcja modelu ludzi organizacji.");
    }
  } catch (error) {
    if (error instanceof GovernanceError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
