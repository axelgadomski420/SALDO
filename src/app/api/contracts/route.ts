import { NextResponse } from "next/server";
import { CONTRACT_TYPES, type ContractStatus, type ContractType } from "@/domain/contracts";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  ContractsError,
  amendContract,
  analyzeContract,
  completeObligation,
  createContract,
  listContracts,
  transitionContract,
} from "@/server/contracts/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * CONTRACT INTELLIGENCE: registry, draft templates, risk analysis
 * with quotes, obligations. Templates are drafts for lawyer
 * verification; signing requires evidence until AutoSignly (Etap D).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "contracts:read");
  if (!guard.ok) return guard.response;
  const data = await listContracts(pool, organizationId as string);
  return NextResponse.json(await localizePayload(data));
});

function optionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "contracts:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "create": {
        const type = String(body.type ?? "") as ContractType;
        if (!CONTRACT_TYPES.includes(type)) {
          return await jsonError(400, "Nieznany typ umowy.");
        }
        const result = await createContract(pool, {
          organizationId: orgId,
          actorUserId,
          type,
          title: String(body.title ?? ""),
          partyAName: String(body.partyAName ?? ""),
          partyBName: String(body.partyBName ?? ""),
          counterpartyId: (body.counterpartyId as string | null) ?? null,
          caseId: (body.caseId as string | null) ?? null,
          parentContractId: (body.parentContractId as string | null) ?? null,
          valueMinor: optionalInt(body.valueMinor),
          currency: String(body.currency ?? "PLN"),
          startDate: (body.startDate as string | null) ?? null,
          endDate: (body.endDate as string | null) ?? null,
          noticePeriodDays: optionalInt(body.noticePeriodDays),
          recurringAmountMinor: optionalInt(body.recurringAmountMinor),
          recurringPeriod: (body.recurringPeriod as string | null) ?? null,
          paymentDay: optionalInt(body.paymentDay),
          templateData:
            body.templateData && typeof body.templateData === "object"
              ? (body.templateData as Record<string, string>)
              : null,
          body: (body.body as string | null) ?? null,
          documentId: (body.documentId as string | null) ?? null,
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "amend": {
        const result = await amendContract(pool, {
          organizationId: orgId,
          actorUserId,
          contractId: String(body.contractId ?? ""),
          changeNote: String(body.changeNote ?? ""),
          body: (body.body as string | null) ?? null,
          endDate: (body.endDate as string | null) ?? null,
          noticePeriodDays: optionalInt(body.noticePeriodDays),
          recurringAmountMinor: optionalInt(body.recurringAmountMinor),
          valueMinor: optionalInt(body.valueMinor),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "transition": {
        const result = await transitionContract(pool, {
          organizationId: orgId,
          actorUserId,
          contractId: String(body.contractId ?? ""),
          to: String(body.to ?? "") as ContractStatus,
          signatureEvidenceDocumentId:
            (body.signatureEvidenceDocumentId as string | null) ?? null,
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "analyze": {
        const result = await analyzeContract(pool, {
          organizationId: orgId,
          actorUserId,
          contractId: String(body.contractId ?? ""),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "obligation-done": {
        const result = await completeObligation(pool, {
          organizationId: orgId,
          actorUserId,
          obligationId: String(body.obligationId ?? ""),
        });
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja umów.");
    }
  } catch (error) {
    if (error instanceof ContractsError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
