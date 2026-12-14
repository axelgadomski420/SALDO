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
  CollectionsError,
  addCostCharge,
  createInstallmentPlan,
  escalateCase,
  generateDemandLetter,
  getCollections,
  issueInterestNote,
  recordPayment,
  runCollections,
  sendReminderNow,
  setBadDebtRelief,
  setCaseState,
  updateSettings,
  upsertSequence,
} from "@/server/collections/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Collections and payment reminders.
 * GET  /api/collections?organizationId=   queue, sequences, log, analytics
 * POST actions: settings | sequence | run | send-reminder |
 *      interest-note | cost | payment | promise | dispute | pause |
 *      resume | close | installments | demand | escalate | bad-debt
 * Automatic sending goes through PCAFE mandates only; a human send
 * uses SMTP directly and is journaled either way.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "collections:read");
  if (!guard.ok) return guard.response;
  const data = await getCollections(pool, organizationId as string);
  return NextResponse.json(await localizePayload(data));
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field] ? (body[field] as string) : null;
const optNum = (body: Record<string, unknown>, field: string): number | null =>
  typeof body[field] === "number" && Number.isFinite(body[field] as number)
    ? (body[field] as number)
    : null;

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "collections:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  const invoiceId = str(body, "invoiceId");
  try {
    switch (body.action) {
      case "settings": {
        const settings = await updateSettings(pool, organizationId, actorUserId, {
          enabled: body.enabled === true,
          interestKind: body.interestKind === "statutory" ? "statutory" : "commercial",
          includeCompensation: body.includeCompensation !== false,
          allocationOrder: str(body, "allocationOrder") || undefined,
        });
        return NextResponse.json(await localizePayload({ settings }));
      }
      case "sequence": {
        const sequence = await upsertSequence(pool, organizationId, actorUserId, {
          counterpartyId: optStr(body, "counterpartyId"),
          name: optStr(body, "name") ?? undefined,
          enabled: body.enabled !== false,
          steps: body.steps,
        });
        return NextResponse.json(await localizePayload({ sequence }), { status: 201 });
      }
      case "run": {
        const result = await runCollections(pool, organizationId, actorUserId);
        return NextResponse.json(await localizePayload({ result }));
      }
      case "send-reminder": {
        const result = await sendReminderNow(pool, organizationId, actorUserId, {
          invoiceId,
          stepOffsetDays: optNum(body, "stepOffsetDays") ?? undefined,
          recipientEmail: optStr(body, "recipientEmail") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "interest-note": {
        const result = await issueInterestNote(pool, organizationId, actorUserId, {
          invoiceId, includeCompensation: body.includeCompensation === true,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "cost": {
        const result = await addCostCharge(pool, organizationId, actorUserId, {
          invoiceId, amountMinor: optNum(body, "amountMinor") ?? 0,
          note: optStr(body, "note") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "payment": {
        const result = await recordPayment(pool, organizationId, actorUserId, {
          invoiceId, amountMinor: optNum(body, "amountMinor") ?? 0,
          paidOn: optStr(body, "paidOn") ?? undefined,
          note: optStr(body, "note") ?? undefined,
          allocationOrder: optStr(body, "allocationOrder") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "promise":
      case "dispute":
      case "pause":
      case "resume":
      case "close": {
        const result = await setCaseState(pool, organizationId, actorUserId, {
          invoiceId,
          action: body.action,
          promisedDate: optStr(body, "promisedDate") ?? undefined,
          amountMinor: optNum(body, "amountMinor"),
          note: optStr(body, "note") ?? undefined,
          pausedUntil: optStr(body, "pausedUntil"),
          publicHealthcareDebtor:
            typeof body.publicHealthcareDebtor === "boolean"
              ? body.publicHealthcareDebtor : undefined,
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "installments": {
        const result = await createInstallmentPlan(pool, organizationId, actorUserId, {
          invoiceId, count: optNum(body, "count") ?? 0,
          firstDueDate: str(body, "firstDueDate"),
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "demand": {
        const result = await generateDemandLetter(pool, organizationId, actorUserId, {
          invoiceId, paymentDays: optNum(body, "paymentDays") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "escalate": {
        const result = await escalateCase(pool, organizationId, actorUserId, {
          invoiceId,
          target: str(body, "target") as "external-collector" | "lawyer" | "court",
          recipientName: optStr(body, "recipientName") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "bad-debt": {
        const result = await setBadDebtRelief(pool, organizationId, actorUserId, {
          invoiceId,
          action: body.badDebtAction === "reverse" ? "reverse" : "apply",
          period: optStr(body, "period") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      default:
        return await jsonError(400, "Nieznana akcja windykacji.");
    }
  } catch (error) {
    if (error instanceof CollectionsError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
