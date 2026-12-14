import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { cancelOperatorTask } from "@/server/operator/service";
import { privacyErrorResponse } from "@/server/privacy/http";
import { cancelDeletion } from "@/server/privacy/service";
import { localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

/** Cancel a deletion request during the grace period. */
export const POST = withApiErrors(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const { id } = await params;
  try {
    const result = await cancelDeletion(context.pool, {
      userId: context.user.id,
      requestId: id,
      metadata: requestMetadata(request),
    });
    // Best effort: cancel the queued purge task too. The purge handler
    // only processes pending requests, so a leftover task is harmless.
    const { rows } = await context.pool.query(
      `select id, organization_id from operator_tasks
        where idempotency_key = $1 and status = 'queued'`,
      [`purge-deleted:${id}`],
    );
    const task = rows[0] as { id: string; organization_id: string } | undefined;
    if (task) {
      await cancelOperatorTask(context.pool, {
        organizationId: task.organization_id,
        taskId: task.id,
        actorUserId: context.user.id,
      }).catch(() => undefined);
    }
    return NextResponse.json(await localizePayload({ deletion: result }));
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
