import { NextResponse } from "next/server";
import { LIFECYCLE_KINDS, stageDefs } from "@/domain/lifecycle";
import { withApiErrors } from "@/server/apiErrors";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  LifecycleError,
  cancelProcess,
  completeProcess,
  completeStage,
  confirmFiling,
  createProcess,
  generateArtifact,
  generateLetter,
  getProcess,
  listProcesses,
  prepareFiling,
} from "@/server/lifecycle/service";

/**
 * Cykl życia firmy.
 * GET  /api/lifecycle?organizationId=            procesy + definicje
 * GET  /api/lifecycle?organizationId=&processId= szczegóły procesu
 * POST actions: create-process | generate-artifact | generate-letter |
 *      prepare-filing | confirm-filing | complete-stage |
 *      complete-process | cancel-process
 *
 * SALDO prowadzi sprawę i przygotowuje dokumenty/dane. Złożenia do
 * CEIDG/KRS/ZUS wykonuje człowiek; status złożenia istnieje wyłącznie
 * z dowodem (data + sygnatura/UPO) — patrz docs/COMPANY_LIFECYCLE.md.
 */

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "lifecycle:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const processId = url.searchParams.get("processId");
  if (processId) {
    const detail = await getProcess(pool, orgId, processId);
    return NextResponse.json(await localizePayload(detail));
  }
  const processes = await listProcesses(pool, orgId);
  const definitions = LIFECYCLE_KINDS.map((kind) => ({
    kind,
    stagesFoundation: stageDefs(kind, "foundation").map((s) => ({
      key: s.key, titlePl: s.titlePl, titleEn: s.titleEn,
    })),
    stages: stageDefs(kind, null).map((s) => ({
      key: s.key, titlePl: s.titlePl, titleEn: s.titleEn,
      requiredArtifacts: s.requiredArtifacts, requiredFiling: s.requiredFiling,
    })),
  }));
  return NextResponse.json(await localizePayload({ processes, definitions }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane JSON.");
  const action = typeof body.action === "string" ? body.action : "";
  const guard = await guardOrganization(pool, body.organizationId, "lifecycle:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const userId = guard.user.id;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  try {
    if (action === "create-process") {
      const created = await createProcess(pool, {
        organizationId, userId,
        kind: str(body.kind),
        subtype: str(body.subtype) || null,
        params: (body.params as Record<string, unknown>) ?? {},
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "generate-artifact") {
      const created = await generateArtifact(pool, {
        organizationId, userId,
        processId: str(body.processId),
        artifactKind: str(body.artifactKind),
        payload: (body.payload as Record<string, unknown>) ?? undefined,
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "generate-letter") {
      const created = await generateLetter(pool, {
        organizationId, userId,
        processId: str(body.processId),
        filingKind: str(body.filingKind),
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "prepare-filing") {
      const created = await prepareFiling(pool, {
        organizationId, userId,
        processId: str(body.processId),
        filingKind: str(body.filingKind),
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "confirm-filing") {
      const confirmed = await confirmFiling(pool, {
        organizationId, userId,
        processId: str(body.processId),
        filingKind: str(body.filingKind),
        submittedOn: str(body.submittedOn),
        reference: str(body.reference),
        note: str(body.note) || null,
        evidenceDocumentId: str(body.evidenceDocumentId) || null,
      });
      return NextResponse.json(await localizePayload(confirmed));
    }
    if (action === "complete-stage") {
      const result = await completeStage(pool, {
        organizationId, userId,
        processId: str(body.processId),
        stageKey: str(body.stageKey),
      });
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "complete-process") {
      const result = await completeProcess(pool, {
        organizationId, userId, processId: str(body.processId),
      });
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "cancel-process") {
      const result = await cancelProcess(pool, {
        organizationId, userId, processId: str(body.processId),
      });
      return NextResponse.json(await localizePayload(result));
    }
    return await jsonError(400, `Nieznana akcja: ${action}`);
  } catch (error) {
    if (error instanceof LifecycleError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
