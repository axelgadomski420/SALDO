import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { OperatorError, cancelOperatorTask } from "@/server/operator/service";
import { withApiErrors } from "@/server/apiErrors";

/** Cancel a queued OPERATOR task (tenant-scoped; running/done → 409). */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "operator:manage",
  );
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  try {
    const task = await cancelOperatorTask(pool, {
      organizationId: body.organizationId as string,
      taskId: id,
      actorUserId: guard.user.id,
    });
    if (!task) return await jsonError(404, "Nie znaleziono zadania.");
    return NextResponse.json(await localizePayload({ task }));
  } catch (error) {
    if (error instanceof OperatorError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
