import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { enqueueOperatorTask } from "@/server/operator/service";
import { privacyErrorResponse } from "@/server/privacy/http";
import { processExportJob, requestExport } from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Request a GDPR data export. Organization export is owner-only and
 * works in billing read-only. Generation runs as OPERATOR export-data;
 * accounts without an organization are processed inline. The one-time
 * download token is returned once here and stored only as a hash.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const result = await requestExport(context.pool, {
      userId: context.user.id,
      scope: body.scope,
      organizationId: body.organizationId,
      metadata: requestMetadata(request),
    });
    let status = "queued";
    if (result.anchorOrganizationId) {
      await enqueueOperatorTask(context.pool, {
        organizationId: result.anchorOrganizationId,
        kind: "export-data",
        payload: { exportJobId: result.jobId, scope: result.scope },
        idempotencyKey: `export-data:${result.jobId}`,
        createdByKind: "human",
        actorUserId: context.user.id,
      });
    } else {
      status = (await processExportJob(context.pool, result.jobId)).status;
    }
    return NextResponse.json(
      await localizePayload({
        export: {
          jobId: result.jobId,
          scope: result.scope,
          organizationId: result.organizationId,
          status,
          downloadPath: result.downloadPath,
          note: "Link pobrania jest jednorazowy i ważny 24 h od gotowości pakietu. Zapisz go teraz — serwer przechowuje wyłącznie hash tokenu.",
        },
      }),
      { status: 201 },
    );
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
