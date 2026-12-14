import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { CasesError } from "@/server/cases/service";
import {
  analyzeDecision,
  createCaseFromProcedure,
  listProcedures,
  listUserTemplates,
  renderUserTemplate,
  saveUserTemplate,
} from "@/server/cases/templates";
import { withApiErrors } from "@/server/apiErrors";

/**
 * C4 szablony spraw i pism.
 * GET  ?organizationId=&q=   katalog procedur + szablony własne
 * POST actions: create-case | analyze-decision | template-save |
 *      template-render
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "cases:read");
  if (!guard.ok) return guard.response;
  try {
    const catalog = listProcedures(params.get("q") ?? "");
    const own = await listUserTemplates(pool, organizationId as string);
    return NextResponse.json(await localizePayload({ ...catalog, ...own }));
  } catch (error) {
    if (error instanceof CasesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "cases:manage");
  if (!guard.ok) return guard.response;
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (body.action) {
      case "create-case":
        return NextResponse.json(
          await localizePayload(
            await createCaseFromProcedure(pool, orgId, userId, body),
          ),
          { status: 201 },
        );
      case "analyze-decision":
        return NextResponse.json(
          await localizePayload(await analyzeDecision(pool, orgId, userId, body)),
          { status: body.createCase ? 201 : 200 },
        );
      case "template-save":
        return NextResponse.json(
          await localizePayload(await saveUserTemplate(pool, orgId, userId, body)),
          { status: 201 },
        );
      case "template-render":
        return NextResponse.json(
          await localizePayload(await renderUserTemplate(pool, orgId, userId, body)),
          { status: 201 },
        );
      default:
        return await jsonError(400, "Nieznana akcja szablonów spraw.");
    }
  } catch (error) {
    if (error instanceof CasesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
