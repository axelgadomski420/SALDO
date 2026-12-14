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
  ProjectsError,
  addMilestone,
  addProjectCost,
  addTask,
  addTimeEntry,
  approveTimeEntry,
  billTime,
  createProject,
  getProjects,
  rejectTimeEntry,
  setMilestoneStatus,
  setProjectStatus,
  setRate,
  setTaskStatus,
  startTimer,
  stopTimer,
  submitTimeEntry,
} from "@/server/projects/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SALDO PROJECTS & TIME: projekty (klient, budżet godzin/kosztów,
 * centrum kosztów kontrolingu, projekt grantowy NGO), kamienie
 * milowe, zadania, stawki per osoba/projekt, czas pracy (timer
 * i ręczny) z zatwierdzaniem, fakturowanie zatwierdzonego czasu,
 * rentowność i ewidencja czasu pracy.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "projects:read");
  if (!guard.ok) return guard.response;
  try {
    const data = await getProjects(pool, organizationId as string, {
      projectId: params.get("projectId") ?? undefined,
      registerMonth: params.get("registerMonth") ?? undefined,
    });
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof ProjectsError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

function intOr(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function optionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function optionalStr(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "projects:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actorUserId = guard.user.id;
  const today = new Date().toISOString().slice(0, 10);
  try {
    switch (body.action) {
      case "project": {
        const result = await createProject(pool, {
          organizationId: orgId, actorUserId,
          name: String(body.name ?? ""),
          code: optionalStr(body.code),
          counterpartyId: optionalStr(body.counterpartyId),
          costCenterId: optionalStr(body.costCenterId),
          grantProjectId: optionalStr(body.grantProjectId),
          status: String(body.status ?? "planned"),
          startDate: optionalStr(body.startDate),
          endDate: optionalStr(body.endDate),
          budgetMinutes: optionalInt(body.budgetMinutes),
          budgetCostMinor: optionalInt(body.budgetCostMinor),
          defaultBillableRateMinor: optionalInt(body.defaultBillableRateMinor),
          defaultCostRateMinor: optionalInt(body.defaultCostRateMinor),
          alertThresholdBps: optionalInt(body.alertThresholdBps),
          description: optionalStr(body.description),
        });
        return NextResponse.json(
          await localizePayload({ project: result }), { status: 201 });
      }
      case "project-status": {
        const result = await setProjectStatus(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          status: String(body.status ?? ""),
        });
        return NextResponse.json(await localizePayload({ project: result }));
      }
      case "milestone": {
        const result = await addMilestone(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          name: String(body.name ?? ""),
          dueDate: optionalStr(body.dueDate),
        });
        return NextResponse.json(
          await localizePayload({ milestone: result }), { status: 201 });
      }
      case "milestone-status": {
        const result = await setMilestoneStatus(pool, {
          organizationId: orgId, actorUserId,
          milestoneId: String(body.milestoneId ?? ""),
          status: String(body.status ?? ""),
        });
        return NextResponse.json(await localizePayload({ milestone: result }));
      }
      case "task": {
        const result = await addTask(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          milestoneId: optionalStr(body.milestoneId),
          title: String(body.title ?? ""),
          assigneeEmployeeId: optionalStr(body.assigneeEmployeeId),
          assigneeUserId: optionalStr(body.assigneeUserId),
          dueDate: optionalStr(body.dueDate),
          estimateMinutes: optionalInt(body.estimateMinutes),
        });
        return NextResponse.json(
          await localizePayload({ task: result }), { status: 201 });
      }
      case "task-status": {
        const result = await setTaskStatus(pool, {
          organizationId: orgId, actorUserId,
          taskId: String(body.taskId ?? ""),
          status: String(body.status ?? ""),
        });
        return NextResponse.json(await localizePayload({ task: result }));
      }
      case "rate": {
        const result = await setRate(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          employeeId: optionalStr(body.employeeId),
          billableRateMinor: intOr(body.billableRateMinor, -1),
          costRateMinor: intOr(body.costRateMinor, 0),
        });
        return NextResponse.json(
          await localizePayload({ rate: result }), { status: 201 });
      }
      case "time": {
        const result = await addTimeEntry(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          taskId: optionalStr(body.taskId),
          employeeId: optionalStr(body.employeeId),
          entryDate: String(body.entryDate ?? today),
          minutes: intOr(body.minutes, 0),
          billable: body.billable !== false,
          note: optionalStr(body.note),
        });
        return NextResponse.json(
          await localizePayload({ timeEntry: result }), { status: 201 });
      }
      case "timer-start": {
        const result = await startTimer(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          taskId: optionalStr(body.taskId),
          employeeId: optionalStr(body.employeeId),
          billable: body.billable !== false,
          note: optionalStr(body.note),
        });
        return NextResponse.json(
          await localizePayload({ timeEntry: result }), { status: 201 });
      }
      case "timer-stop": {
        const result = await stopTimer(pool, {
          organizationId: orgId, actorUserId,
          entryId: String(body.entryId ?? ""),
        });
        return NextResponse.json(await localizePayload({ timeEntry: result }));
      }
      case "time-submit": {
        const result = await submitTimeEntry(pool, {
          organizationId: orgId, actorUserId,
          entryId: String(body.entryId ?? ""),
        });
        return NextResponse.json(await localizePayload({ timeEntry: result }));
      }
      case "time-approve": {
        const result = await approveTimeEntry(pool, {
          organizationId: orgId, actorUserId,
          entryId: String(body.entryId ?? ""),
        });
        return NextResponse.json(await localizePayload({ timeEntry: result }));
      }
      case "time-reject": {
        const result = await rejectTimeEntry(pool, {
          organizationId: orgId, actorUserId,
          entryId: String(body.entryId ?? ""),
        });
        return NextResponse.json(await localizePayload({ timeEntry: result }));
      }
      case "cost": {
        const result = await addProjectCost(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          kind: String(body.kind ?? ""),
          entryDate: String(body.entryDate ?? today),
          amountMinor: intOr(body.amountMinor, 0),
          title: String(body.title ?? ""),
          documentId: optionalStr(body.documentId),
        });
        return NextResponse.json(
          await localizePayload({ cost: result }), { status: 201 });
      }
      case "bill-time": {
        const result = await billTime(pool, {
          organizationId: orgId, actorUserId,
          projectId: String(body.projectId ?? ""),
          entryIds: Array.isArray(body.entryIds)
            ? body.entryIds.map((id: unknown) => String(id))
            : null,
          issueDate: String(body.issueDate ?? today),
          vatRate: String(body.vatRate ?? "23"),
          paymentDueDate: optionalStr(body.paymentDueDate),
        });
        return NextResponse.json(
          await localizePayload(result), { status: 201 });
      }
      default:
        return await jsonError(400, "Nieznana akcja projects.");
    }
  } catch (error) {
    if (error instanceof ProjectsError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
