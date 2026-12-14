import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  getTaxSettings,
  organizationContext,
  saveTaxSettings,
  validateTaxSettings,
} from "@/server/tax/service";
import { withApiErrors } from "@/server/apiErrors";

/** Tax settings of the organization (defaults until user confirms). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  const context = await organizationContext(pool, organizationId as string);
  if (!context) return await jsonError(404, "Nie znaleziono organizacji.");
  const settings = await getTaxSettings(pool, context);
  return NextResponse.json(await localizePayload({
    organization: {
      id: context.id,
      kind: context.kind,
      taxRegime: context.taxRegime,
      legalName: context.legalName,
    },
    settings,
  }));
});

/** Save user-confirmed tax settings and regenerate the obligation calendar. */
export const PUT = withApiErrors(async function PUT(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  const context = await organizationContext(pool, body.organizationId as string);
  if (!context) return await jsonError(404, "Nie znaleziono organizacji.");
  const settingsInput =
    typeof body.settings === "object" && body.settings !== null
      ? (body.settings as Record<string, unknown>)
      : body;
  const validation = validateTaxSettings(context, settingsInput);
  if (!validation.ok) {
    return await jsonError(400, "Popraw ustawienia podatkowe.", {
      errors: validation.errors,
    });
  }
  const result = await saveTaxSettings(
    pool,
    context,
    guard.user.id,
    validation.value,
  );
  return NextResponse.json(await localizePayload(result));
});
