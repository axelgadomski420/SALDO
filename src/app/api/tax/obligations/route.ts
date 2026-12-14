import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  generateTaxObligations,
  listTaxObligations,
  organizationContext,
  setObligationDone,
} from "@/server/tax/service";
import { withApiErrors } from "@/server/apiErrors";

/** Persisted obligation calendar with derived statuses. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  const obligations = await listTaxObligations(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ obligations }));
});

/** Generate/refresh the calendar 12 months ahead (idempotent). */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  const context = await organizationContext(pool, body.organizationId as string);
  if (!context) return await jsonError(404, "Nie znaleziono organizacji.");
  const obligations = await generateTaxObligations(pool, context, guard.user.id);
  return NextResponse.json(await localizePayload({ obligations }));
});

/** Mark an obligation done (or reopen it), with audit. */
export const PATCH = withApiErrors(async function PATCH(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  if (typeof body.obligationId !== "string" || !body.obligationId) {
    return await jsonError(400, "Podaj obligationId.");
  }
  if (body.status !== "done" && body.status !== "open") {
    return await jsonError(400, "Status musi być: done albo open.");
  }
  let actualAmountMinor: number | null = null;
  if (body.actualAmountMinor !== undefined && body.actualAmountMinor !== null) {
    if (
      typeof body.actualAmountMinor !== "number" ||
      !Number.isSafeInteger(body.actualAmountMinor) ||
      body.actualAmountMinor < 0
    ) {
      return await jsonError(
        400,
        "actualAmountMinor musi być nieujemną liczbą całkowitą groszy.",
      );
    }
    actualAmountMinor = body.actualAmountMinor;
  }
  const obligation = await setObligationDone(
    pool,
    body.organizationId as string,
    body.obligationId,
    guard.user.id,
    body.status === "done",
    actualAmountMinor,
  );
  if (!obligation) return await jsonError(404, "Nie znaleziono obowiązku.");
  return NextResponse.json(await localizePayload({ obligation }));
});
