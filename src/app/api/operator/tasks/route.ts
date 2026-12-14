import { NextResponse } from "next/server";
import { OPERATOR_TASK_KINDS, OPERATOR_TASK_LABELS } from "@/domain/operator";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  OperatorError,
  enqueueOperatorTask,
  listOperatorTasks,
} from "@/server/operator/service";
import { withApiErrors } from "@/server/apiErrors";

const STATUSES = ["queued", "running", "done", "failed", "blocked", "cancelled"];

/** OPERATOR queue: safe internal tasks only, with PCAFE-lite trails. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "operator:read");
  if (!guard.ok) return guard.response;
  const status = params.get("status");
  if (status !== null && !STATUSES.includes(status)) {
    return await jsonError(400, "Nieznany status zadania.");
  }
  const tasks = await listOperatorTasks(pool, organizationId as string, status);
  return NextResponse.json(await localizePayload({
    tasks,
    kinds: OPERATOR_TASK_KINDS.map((kind) => ({
      kind,
      label: OPERATOR_TASK_LABELS[kind],
    })),
    boundary:
      "OPERATOR wykonuje bezpieczne operacje wewnętrzne oraz zatwierdzone operacje PCAFE z jednorazowym tokenem (mandat Etapu IV albo akceptacja człowieka). Bezpośrednie płatności, wysyłka faktur i księgowanie poza PCAFE są odrzucane; przelewów SALDO nie wykonuje wcale.",
  }));
});

export const POST = withApiErrors(async function POST(request: Request) {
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
  try {
    const scheduledFor =
      typeof body.scheduledFor === "string" && body.scheduledFor
        ? new Date(body.scheduledFor)
        : undefined;
    if (scheduledFor && Number.isNaN(scheduledFor.getTime())) {
      return await jsonError(400, "Nieprawidłowa data scheduledFor.");
    }
    const { task, created } = await enqueueOperatorTask(pool, {
      organizationId: body.organizationId as string,
      kind: body.kind,
      payload:
        typeof body.payload === "object" && body.payload !== null
          ? (body.payload as Record<string, unknown>)
          : {},
      scheduledFor,
      idempotencyKey:
        typeof body.idempotencyKey === "string" && body.idempotencyKey
          ? body.idempotencyKey
          : undefined,
      createdByKind: "human",
      actorUserId: guard.user.id,
    });
    return NextResponse.json(await localizePayload({ task, created }), { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof OperatorError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
