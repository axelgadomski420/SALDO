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
  LegalIdentityError,
  ceidgLookup,
  checkPowerOfAttorney,
  createPowerOfAttorney,
  fetchKrsRepresentation,
  listIdentity,
  revokePowerOfAttorney,
  upsertIdentityProfile,
} from "@/server/legal-identity/service";
import { SecretBoxError } from "@/server/secretBox";
import { withApiErrors } from "@/server/apiErrors";

/**
 * IDENTITY: person/organization profile (identifiers encrypted and
 * masked), KRS representation, CEIDG status when a token is
 * configured, powers of attorney. mojeID/mObywatel/e-dowód remain
 * ACCESS_REQUIRES_AGREEMENT — never faked as connected.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "identity:read");
  if (!guard.ok) return guard.response;
  const data = await listIdentity(pool, organizationId as string);
  return NextResponse.json(await localizePayload(data));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "identity:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "upsert-profile": {
        const profile = await upsertIdentityProfile(pool, {
          organizationId: orgId,
          actorUserId,
          subjectKind: body.subjectKind === "organization" ? "organization" : "person",
          fullName: String(body.fullName ?? ""),
          pesel: typeof body.pesel === "string" ? body.pesel : null,
          nip: typeof body.nip === "string" ? body.nip : null,
          regon: typeof body.regon === "string" ? body.regon : null,
          krs: typeof body.krs === "string" ? body.krs : null,
          addresses: body.addresses,
          verificationMethod:
            typeof body.verificationMethod === "string"
              ? body.verificationMethod
              : null,
          evidenceDocumentId:
            typeof body.evidenceDocumentId === "string"
              ? body.evidenceDocumentId
              : null,
          notes: typeof body.notes === "string" ? body.notes : null,
        });
        return NextResponse.json(await localizePayload({ profile }), { status: 201 });
      }
      case "krs-representation": {
        const result = await fetchKrsRepresentation(pool, {
          organizationId: orgId,
          actorUserId,
          krs: String(body.krs ?? ""),
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "ceidg-lookup": {
        const result = await ceidgLookup(String(body.nip ?? ""));
        return NextResponse.json(await localizePayload(result));
      }
      case "poa-create": {
        const poa = await createPowerOfAttorney(pool, {
          organizationId: orgId,
          actorUserId,
          grantor: String(body.grantor ?? ""),
          attorneyName: String(body.attorneyName ?? ""),
          scope: String(body.scope ?? ""),
          scopeCodes: Array.isArray(body.scopeCodes)
            ? body.scopeCodes.filter((c): c is string => typeof c === "string")
            : [],
          validFrom: String(body.validFrom ?? ""),
          validTo: typeof body.validTo === "string" && body.validTo ? body.validTo : null,
          documentId: typeof body.documentId === "string" ? body.documentId : null,
          evidenceId: typeof body.evidenceId === "string" ? body.evidenceId : null,
        });
        return NextResponse.json(await localizePayload({ poa }), { status: 201 });
      }
      case "poa-revoke": {
        const result = await revokePowerOfAttorney(pool, {
          organizationId: orgId,
          actorUserId,
          poaId: String(body.poaId ?? ""),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "poa-check": {
        const result = await checkPowerOfAttorney(pool, {
          organizationId: orgId,
          poaId: String(body.poaId ?? ""),
          asOf: typeof body.asOf === "string" ? body.asOf : undefined,
        });
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja IDENTITY.");
    }
  } catch (error) {
    if (error instanceof LegalIdentityError || error instanceof SecretBoxError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
