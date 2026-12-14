import { NextResponse } from "next/server";
import { applicationCompleteness, type GrantChecklistItem } from "@/domain/grants";
import { localizePayload } from "@/server/http";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { createGrantApplication, GrantsError } from "@/server/grants/service";
import { withApiErrors } from "@/server/apiErrors";

/** Application packages (komplety) with live completeness. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  const { rows } = await guard.pool.query(
    `select a.id, a.call_id, a.title, a.status, a.requested_minor,
            a.project_budget_minor, a.own_contribution_minor, a.ai_assisted,
            a.package_generated_at, a.submitted_at, a.created_at,
            c.grantor, c.deadline::text as deadline
       from grant_applications a
       join grant_calls c on c.id = a.call_id
      where a.organization_id = $1
      order by a.created_at desc`,
    [guard.organizationId],
  );
  const result = [];
  for (const application of rows as Record<string, unknown>[]) {
    const itemsResult = await guard.pool.query(
      `select id, label, kind, required, status, document_id
         from grant_application_items where application_id = $1 order by sort`,
      [application.id],
    );
    const items = (itemsResult.rows as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      label: String(r.label),
      kind: r.kind as GrantChecklistItem["kind"],
      required: Boolean(r.required),
      status: r.status as GrantChecklistItem["status"],
      documentId: (r.document_id as string | null) ?? null,
    }));
    result.push({ ...application, items, completeness: applicationCompleteness(items) });
  }
  return NextResponse.json(await localizePayload({ applications: result }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (!body || typeof body.callId !== "string") {
    return NextResponse.json(
      await localizePayload({ error: "Brak naboru (callId)." }),
      { status: 422 },
    );
  }
  try {
    const created = await createGrantApplication(
      guard.pool, guard.organizationId, guard.userId,
      {
        callId: body.callId,
        requestedMinor: typeof body.requestedMinor === "number"
          ? Math.trunc(body.requestedMinor)
          : null,
      },
    );
    return NextResponse.json(await localizePayload(created), { status: 201 });
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});
