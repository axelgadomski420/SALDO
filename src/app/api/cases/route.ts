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
  CasesError,
  addDeadline,
  createCase,
  createCaseFromDocument,
  decideDeadline,
  getCaseDetail,
  getCases,
  runCaseAlerts,
  updateCase,
  updateStep,
} from "@/server/cases/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Cases (sprawy).
 * GET  /api/cases?organizationId=            list, deadlines, alerts
 * GET  /api/cases?organizationId=&caseId=    detail with plan/history
 * POST actions: create | from-document | update | deadline-add |
 *      deadline-decide | step-update | alerts-run
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "cases:read");
  if (!guard.ok) return guard.response;
  try {
    const caseId = params.get("caseId");
    const data = caseId
      ? await getCaseDetail(pool, organizationId as string, caseId)
      : await getCases(pool, organizationId as string);
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof CasesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field]
    ? (body[field] as string)
    : null;

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "cases:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "create": {
        const created = await createCase(pool, organizationId, actorUserId, {
          title: str(body, "title"),
          category: str(body, "category") || undefined,
          institution: optStr(body, "institution"),
          institutionKind: optStr(body, "institutionKind"),
          summary: optStr(body, "summary"),
          priority: str(body, "priority") || undefined,
        });
        return NextResponse.json(await localizePayload({ case: created }), {
          status: 201,
        });
      }
      case "from-document": {
        const created = await createCaseFromDocument(
          pool,
          organizationId,
          actorUserId,
          str(body, "documentId"),
        );
        return NextResponse.json(await localizePayload({ case: created }), {
          status: 201,
        });
      }
      case "update": {
        const updated = await updateCase(
          pool,
          organizationId,
          actorUserId,
          str(body, "caseId"),
          {
            status: str(body, "status") || undefined,
            automationPaused:
              typeof body.automationPaused === "boolean"
                ? body.automationPaused
                : undefined,
            note: str(body, "note") || undefined,
          },
        );
        return NextResponse.json(await localizePayload({ case: updated }));
      }
      case "deadline-add": {
        const deadline = await addDeadline(
          pool,
          organizationId,
          actorUserId,
          str(body, "caseId"),
          {
            title: str(body, "title"),
            dueDate: str(body, "dueDate"),
            kind: str(body, "kind"),
            source: optStr(body, "source"),
          },
        );
        return NextResponse.json(await localizePayload({ deadline }), {
          status: 201,
        });
      }
      case "deadline-decide": {
        const decision = str(body, "decision");
        if (!["confirm", "done", "cancel"].includes(decision)) {
          return await jsonError(400, "Nieznana decyzja dotycząca terminu.");
        }
        const result = await decideDeadline(
          pool,
          organizationId,
          actorUserId,
          str(body, "deadlineId"),
          decision as "confirm" | "done" | "cancel",
        );
        return NextResponse.json(await localizePayload({ deadline: result }));
      }
      case "step-update": {
        const step = await updateStep(
          pool,
          organizationId,
          actorUserId,
          str(body, "stepId"),
          str(body, "status"),
        );
        return NextResponse.json(await localizePayload({ step }));
      }
      case "alerts-run": {
        const result = await runCaseAlerts(pool, organizationId);
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja spraw.");
    }
  } catch (error) {
    if (error instanceof CasesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
