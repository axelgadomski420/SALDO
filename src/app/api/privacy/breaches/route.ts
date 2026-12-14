import { NextResponse } from "next/server";
import { requireUser } from "@/server/auth/http";
import { jsonError, localizePayload, readJsonBody } from "@/server/http";
import {
  OperationsError,
  createBreachIncident,
  listBreachIncidents,
  updateBreachIncident,
} from "@/server/operations/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * GDPR breach register (RODO art. 33): incidents with a 72-hour
 * assessment deadline counted from detection. SALDO tracks the
 * deadline and statuses only — filing with UODO stays an owner action
 * outside the system (documented process assumption).
 * GET  ?organizationId= — list incidents with overdue flags.
 * POST — register an incident (deadline computed server-side).
 * PATCH — status / risk assessment update (owner/admin only).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const organizationId = new URL(request.url).searchParams.get("organizationId") ?? "";
  try {
    const incidents = await listBreachIncidents(context.pool, organizationId, context.user.id);
    return NextResponse.json(await localizePayload({ incidents }));
  } catch (error) {
    if (error instanceof OperationsError) return await jsonError(error.status, error.message);
    throw error;
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const incident = await createBreachIncident(context.pool, {
      organizationId: typeof body.organizationId === "string" ? body.organizationId : "",
      userId: context.user.id,
      title: body.title,
      description: body.description,
      dataCategories: body.dataCategories,
      subjectsCount: body.subjectsCount,
      detectedAt: body.detectedAt,
    });
    return NextResponse.json(await localizePayload({ incident }), { status: 201 });
  } catch (error) {
    if (error instanceof OperationsError) return await jsonError(error.status, error.message);
    throw error;
  }
});

export const PATCH = withApiErrors(async function PATCH(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const incident = await updateBreachIncident(context.pool, {
      organizationId: typeof body.organizationId === "string" ? body.organizationId : "",
      userId: context.user.id,
      incidentId: typeof body.incidentId === "string" ? body.incidentId : "",
      status: body.status,
      riskLevel: body.riskLevel,
      resolutionNote: body.resolutionNote,
    });
    return NextResponse.json(await localizePayload({ incident }));
  } catch (error) {
    if (error instanceof OperationsError) return await jsonError(error.status, error.message);
    throw error;
  }
});
