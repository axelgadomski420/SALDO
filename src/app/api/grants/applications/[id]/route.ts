import { NextResponse } from "next/server";
import { localizePayload } from "@/server/http";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import {
  GrantsError,
  markApplicationReady,
  markApplicationSubmittedManual,
} from "@/server/grants/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Package mutations: amounts, checklist item presence (with an optional
 * document link as evidence), the ready gate and the manual-submission
 * marking. "Ready" and "submitted" are blocked while any required
 * checklist item is missing — the gate lives in the service.
 */
export const PATCH = withApiErrors(async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(
      await localizePayload({ error: "Nieprawidłowe dane JSON." }),
      { status: 400 },
    );
  }
  try {
    if (typeof body.itemId === "string") {
      const status = body.present === true ? "present" : "missing";
      const { rows } = await guard.pool.query(
        `update grant_application_items
            set status = $3,
                document_id = $4,
                updated_at = now()
          where application_id = $1 and organization_id = $2 and id = $5
          returning id`,
        [id, guard.organizationId, status,
         typeof body.documentId === "string" ? body.documentId : null,
         body.itemId],
      );
      if (rows.length === 0) {
        throw new GrantsError(404, "Nie znaleziono pozycji checklisty.");
      }
      // Editing a package reopens it: a submitted/ready package with a
      // newly missing item must not keep its status.
      await guard.pool.query(
        `update grant_applications set status = 'draft', updated_at = now()
          where organization_id = $1 and id = $2 and status = 'ready'`,
        [guard.organizationId, id],
      );
      return NextResponse.json(await localizePayload({ updated: true }));
    }
    const amounts: Record<string, number | null> = {};
    for (const field of ["requestedMinor", "projectBudgetMinor", "ownContributionMinor"] as const) {
      if (field in body) {
        const value = body[field];
        amounts[field] = typeof value === "number" ? Math.trunc(value) : null;
      }
    }
    if (Object.keys(amounts).length > 0) {
      await guard.pool.query(
        `update grant_applications
            set requested_minor = coalesce($3, requested_minor),
                project_budget_minor = coalesce($4, project_budget_minor),
                own_contribution_minor = coalesce($5, own_contribution_minor),
                ai_assisted = coalesce($6, ai_assisted),
                updated_at = now()
          where organization_id = $1 and id = $2`,
        [guard.organizationId, id,
         amounts.requestedMinor ?? null, amounts.projectBudgetMinor ?? null,
         amounts.ownContributionMinor ?? null,
         typeof body.aiAssisted === "boolean" ? body.aiAssisted : null],
      );
    }
    return NextResponse.json(await localizePayload({ updated: true }));
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});

export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const body = await readJsonBody(request);
  const action = body?.action;
  try {
    if (action === "ready") {
      await markApplicationReady(guard.pool, guard.organizationId, guard.userId, id);
      return NextResponse.json(await localizePayload({ status: "ready" }));
    }
    if (action === "submit-manual") {
      if (body?.confirm !== true) {
        return NextResponse.json(
          await localizePayload({
            error: "Złożenie ręczne wymaga świadomego potwierdzenia człowieka (confirm=true). SALDO nie składa wniosków samo.",
          }),
          { status: 422 },
        );
      }
      await markApplicationSubmittedManual(
        guard.pool, guard.organizationId, guard.userId, id,
        typeof body.note === "string" ? body.note : "",
      );
      return NextResponse.json(
        await localizePayload({ status: "submitted_manual" }),
      );
    }
    return NextResponse.json(
      await localizePayload({ error: "Nieznana akcja." }),
      { status: 422 },
    );
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});
