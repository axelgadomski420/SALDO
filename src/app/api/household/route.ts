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
  HouseholdError,
  addBill,
  addDebt,
  addGoal,
  addHouseholdEntry,
  addSubscription,
  cancelSubscription,
  contributeGoal,
  correctEntryCategory,
  getHousehold,
  importBankTransactions,
  payBill,
  payDebtInstallment,
  setBudgetPlan,
  updateSubscriptionPrice,
} from "@/server/household/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SALDO HOUSEHOLD: budżet domowy PRIVATE — plan vs wykonanie z
 * transakcji bankowych i wpisów ręcznych, rachunki cykliczne z
 * wykrywaniem duplikatów, subskrypcje z kosztem rocznym i alertami,
 * cele i fundusz awaryjny, zobowiązania, prognoza końca miesiąca
 * Future Engine.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "household:read");
  if (!guard.ok) return guard.response;
  const monthParam = params.get("month") ?? "";
  const month = /^\d{4}-\d{2}$/.test(monthParam)
    ? monthParam
    : new Date().toISOString().slice(0, 7);
  const data = await getHousehold(pool, organizationId as string, month);
  return NextResponse.json(await localizePayload(data));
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

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "household:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actorUserId = guard.user.id;
  const today = new Date().toISOString().slice(0, 10);
  const month =
    typeof body.month === "string" && /^\d{4}-\d{2}$/.test(body.month)
      ? body.month
      : today.slice(0, 7);
  try {
    switch (body.action) {
      case "plan": {
        const result = await setBudgetPlan(pool, {
          organizationId: orgId, actorUserId, month,
          category: String(body.category ?? ""),
          plannedMinor: intOr(body.plannedMinor, -1),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "entry": {
        const result = await addHouseholdEntry(pool, {
          organizationId: orgId, actorUserId,
          kind: String(body.kind ?? ""),
          category: String(body.category ?? "other"),
          amountMinor: intOr(body.amountMinor, 0),
          entryDate: String(body.entryDate ?? today),
          title: String(body.title ?? ""),
          documentId: (body.documentId as string | null) ?? null,
        });
        return NextResponse.json(await localizePayload({ entry: result }), { status: 201 });
      }
      case "import-bank": {
        const result = await importBankTransactions(pool, {
          organizationId: orgId, actorUserId, month,
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "recategorize": {
        const result = await correctEntryCategory(pool, {
          organizationId: orgId, actorUserId,
          entryId: String(body.entryId ?? ""),
          category: String(body.category ?? ""),
        });
        return NextResponse.json(await localizePayload({ entry: result }));
      }
      case "bill": {
        const result = await addBill(pool, {
          organizationId: orgId, actorUserId,
          title: String(body.title ?? ""),
          payee: (body.payee as string | null) ?? null,
          category: String(body.category ?? "other"),
          amountMinor: intOr(body.amountMinor, 0),
          nextDueDate: String(body.nextDueDate ?? today),
          recurrence: String(body.recurrence ?? "monthly"),
        });
        return NextResponse.json(await localizePayload({ bill: result }), { status: 201 });
      }
      case "bill-pay": {
        const result = await payBill(pool, {
          organizationId: orgId, actorUserId,
          billId: String(body.billId ?? ""),
          paidDate: String(body.paidDate ?? today),
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "subscription": {
        const result = await addSubscription(pool, {
          organizationId: orgId, actorUserId,
          name: String(body.name ?? ""),
          amountMinor: intOr(body.amountMinor, 0),
          period: String(body.period ?? "monthly"),
          nextRenewalDate: String(body.nextRenewalDate ?? today),
        });
        return NextResponse.json(
          await localizePayload({ subscription: result }), { status: 201 });
      }
      case "subscription-price": {
        const result = await updateSubscriptionPrice(pool, {
          organizationId: orgId, actorUserId,
          subscriptionId: String(body.subscriptionId ?? ""),
          amountMinor: intOr(body.amountMinor, 0),
          nextRenewalDate: (body.nextRenewalDate as string | null) ?? null,
        });
        return NextResponse.json(await localizePayload({ subscription: result }));
      }
      case "subscription-cancel": {
        const result = await cancelSubscription(pool, {
          organizationId: orgId, actorUserId,
          subscriptionId: String(body.subscriptionId ?? ""),
        });
        return NextResponse.json(await localizePayload({ subscription: result }));
      }
      case "goal": {
        const result = await addGoal(pool, {
          organizationId: orgId, actorUserId,
          name: String(body.name ?? ""),
          kind: String(body.kind ?? "savings"),
          targetMinor: intOr(body.targetMinor, 0),
          currentMinor: intOr(body.currentMinor, 0),
          deadline: (body.deadline as string | null) ?? null,
        });
        return NextResponse.json(await localizePayload({ goal: result }), { status: 201 });
      }
      case "goal-contribute": {
        const result = await contributeGoal(pool, {
          organizationId: orgId, actorUserId,
          goalId: String(body.goalId ?? ""),
          amountMinor: intOr(body.amountMinor, 0),
        });
        return NextResponse.json(await localizePayload({ goal: result }));
      }
      case "debt": {
        const result = await addDebt(pool, {
          organizationId: orgId, actorUserId,
          name: String(body.name ?? ""),
          lender: (body.lender as string | null) ?? null,
          balanceMinor: intOr(body.balanceMinor, -1),
          installmentMinor: intOr(body.installmentMinor, 0),
          dueDay: intOr(body.dueDay, 10),
          interestRateBps: optionalInt(body.interestRateBps),
          endDate: (body.endDate as string | null) ?? null,
        });
        return NextResponse.json(await localizePayload({ debt: result }), { status: 201 });
      }
      case "debt-pay": {
        const result = await payDebtInstallment(pool, {
          organizationId: orgId, actorUserId,
          debtId: String(body.debtId ?? ""),
          paidDate: String(body.paidDate ?? today),
        });
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja budżetu domowego.");
    }
  } catch (error) {
    if (error instanceof HouseholdError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
