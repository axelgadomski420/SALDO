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
  ControllingError,
  addActualEntry,
  addBudgetLine,
  addCostCenter,
  approveBudget,
  checkExpense,
  createBudget,
  createRevision,
  getControlling,
  importBudgetCsv,
  mapAccount,
} from "@/server/controlling/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SALDO CONTROLLING: centra kosztów/zysku, budżety z wersjami,
 * wariancja plan/wykonanie, prognoza, KPI, rentowność centrów
 * i miękka blokada wydatków ponad budżet (uzasadnienie wymagane).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "controlling:read");
  if (!guard.ok) return guard.response;
  try {
    const year = params.get("year");
    const throughMonth = params.get("throughMonth");
    const data = await getControlling(
      pool, organizationId as string, guard.user.id, {
        year: year ? Number(year) : undefined,
        budgetId: params.get("budgetId") ?? undefined,
        throughMonth: throughMonth ? Number(throughMonth) : undefined,
      });
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof ControllingError) {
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
  const guard = await guardOrganization(pool, organizationId, "controlling:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actorUserId = guard.user.id;
  const today = new Date().toISOString().slice(0, 10);
  try {
    switch (body.action) {
      case "center": {
        const result = await addCostCenter(pool, {
          organizationId: orgId, actorUserId,
          code: String(body.code ?? ""), name: String(body.name ?? ""),
          kind: String(body.kind ?? "cost"),
          managerName: optionalStr(body.managerName),
          isActive: body.isActive !== false,
        });
        return NextResponse.json(
          await localizePayload({ center: result }), { status: 201 });
      }
      case "budget": {
        const result = await createBudget(pool, {
          organizationId: orgId, actorUserId,
          fiscalYear: intOr(body.fiscalYear ?? body.year, new Date().getFullYear()),
          name: String(body.name ?? ""),
          alertThresholdBps: optionalInt(body.alertThresholdBps),
        });
        return NextResponse.json(
          await localizePayload({ budget: result }), { status: 201 });
      }
      case "line": {
        const result = await addBudgetLine(pool, {
          organizationId: orgId, actorUserId,
          budgetId: String(body.budgetId ?? ""),
          costCenterId: optionalStr(body.costCenterId),
          category: String(body.category ?? ""),
          accountCode: optionalStr(body.accountCode),
          month: intOr(body.month, 0),
          plannedMinor: intOr(body.plannedMinor, -1),
          costBehavior: String(body.costBehavior ?? "na"),
        });
        return NextResponse.json(
          await localizePayload({ line: result }), { status: 201 });
      }
      case "approve": {
        const result = await approveBudget(pool, {
          organizationId: orgId, actorUserId,
          budgetId: String(body.budgetId ?? ""),
        });
        return NextResponse.json(await localizePayload({ budget: result }));
      }
      case "revision": {
        const result = await createRevision(pool, {
          organizationId: orgId, actorUserId,
          budgetId: String(body.budgetId ?? ""),
        });
        return NextResponse.json(
          await localizePayload({ budget: result }), { status: 201 });
      }
      case "import-csv": {
        const result = await importBudgetCsv(pool, {
          organizationId: orgId, actorUserId,
          budgetId: String(body.budgetId ?? ""),
          csv: String(body.csv ?? ""),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "map-account": {
        const result = await mapAccount(pool, {
          organizationId: orgId, actorUserId,
          accountCode: String(body.accountCode ?? ""),
          costCenterId: optionalStr(body.costCenterId),
          category: String(body.category ?? ""),
          costBehavior: String(body.costBehavior ?? "na"),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "actual": {
        const result = await addActualEntry(pool, {
          organizationId: orgId, actorUserId,
          costCenterId: optionalStr(body.costCenterId),
          category: String(body.category ?? ""),
          accountCode: optionalStr(body.accountCode),
          entryDate: String(body.entryDate ?? today),
          amountMinor: intOr(body.amountMinor, 0),
          title: String(body.title ?? ""),
          source: String(body.source ?? "manual"),
          documentId: optionalStr(body.documentId),
        });
        return NextResponse.json(
          await localizePayload({ actualEntry: result }), { status: 201 });
      }
      case "check-expense": {
        const result = await checkExpense(pool, {
          organizationId: orgId, actorUserId,
          budgetId: String(body.budgetId ?? ""),
          costCenterId: optionalStr(body.costCenterId),
          category: String(body.category ?? ""),
          month: intOr(body.month, 0),
          amountMinor: intOr(body.amountMinor, 0),
          justification: optionalStr(body.justification),
        });
        return NextResponse.json(
          await localizePayload({ check: result }), { status: 201 });
      }
      default:
        return await jsonError(400, "Nieznana akcja controlling.");
    }
  } catch (error) {
    if (error instanceof ControllingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
