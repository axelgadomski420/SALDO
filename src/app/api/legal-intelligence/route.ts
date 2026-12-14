import { NextResponse } from "next/server";
import { LEGAL_DISCLAIMER } from "@/domain/legal";
import { validateManualLegalChange } from "@/domain/legal-intelligence";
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
  completeLegalTask,
  confirmTransitional,
  createManualLegalAct,
  fetchEliAct,
  listLegalIntelligence,
} from "@/server/legal-identity/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * LEGAL INTELLIGENCE: act registry from the Sejm ELI API + manual
 * MF/ZUS/RCL entries with an https source. A draft is never law in
 * force. Informational only, not legal advice.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "legal:read");
  if (!guard.ok) return guard.response;
  const data = await listLegalIntelligence(pool, organizationId as string);
  return NextResponse.json(
    await localizePayload({ disclaimer: LEGAL_DISCLAIMER, ...data }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "legal:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "fetch-eli": {
        const result = await fetchEliAct(pool, {
          organizationId: orgId,
          actorUserId,
          identifier: String(body.identifier ?? ""),
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "manual-change": {
        const validation = validateManualLegalChange(body);
        if (!validation.ok) {
          return await jsonError(400, "Popraw dane zmiany prawnej.", {
            errors: validation.errors,
          });
        }
        const result = await createManualLegalAct(pool, {
          organizationId: orgId,
          actorUserId,
          value: validation.value,
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "confirm-transitional": {
        const result = await confirmTransitional(pool, {
          organizationId: orgId,
          actorUserId,
          actId: String(body.actId ?? ""),
          notes: String(body.notes ?? ""),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "task-done": {
        const result = await completeLegalTask(pool, {
          organizationId: orgId,
          actorUserId,
          taskId: String(body.taskId ?? ""),
        });
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja LEGAL INTELLIGENCE.");
    }
  } catch (error) {
    if (error instanceof LegalIdentityError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
