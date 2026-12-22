import { NextResponse } from "next/server";
import {
  DOCUMENT_TEMPLATE_CATEGORIES,
  DOCUMENT_TEMPLATE_CATEGORY_DESCRIPTIONS_PL,
  DOCUMENT_TEMPLATE_CATEGORY_LABELS_PL,
  DOCUMENT_TEMPLATES,
  DOCUMENT_TEMPLATE_CLAUSE,
} from "@/domain/documentTemplates";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  createFromDescription,
  generateDocument,
  getTemplateContext,
  listGeneratedDrafts,
} from "@/server/documentTemplates/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * DOCUMENT TEMPLATES: categorized registry with server-side
 * auto-fill from the organization and its CRM counterparties.
 * Missing data stays an explicit placeholder — the generator never
 * invents party data, amounts or dates. Templates are working
 * drafts, not legal advice.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "contracts:read");
  if (!guard.ok) return guard.response;
  const context = await getTemplateContext(pool, organizationId as string);
  const drafts = await listGeneratedDrafts(pool, organizationId as string).catch(
    () => [],
  );
  return NextResponse.json(
    await localizePayload({
      clause: DOCUMENT_TEMPLATE_CLAUSE,
      categories: DOCUMENT_TEMPLATE_CATEGORIES.map((id) => ({
        id,
        label: DOCUMENT_TEMPLATE_CATEGORY_LABELS_PL[id],
        description: DOCUMENT_TEMPLATE_CATEGORY_DESCRIPTIONS_PL[id],
      })),
      templates: DOCUMENT_TEMPLATES,
      context,
      drafts,
    }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "contracts:manage");
  if (!guard.ok) return guard.response;
  try {
    switch (body.action) {
      case "create-from-description": {
        const result = await createFromDescription(pool, {
          organizationId: organizationId as string,
          createdBy: guard.user.id,
          description: String(body.description ?? ""),
          counterpartyId:
            typeof body.counterpartyId === "string" ? body.counterpartyId : null,
          data:
            body.data && typeof body.data === "object"
              ? (body.data as Record<string, string>)
              : {},
        });
        return NextResponse.json(await localizePayload(result));
      }
      case "generate": {
        const rendered = await generateDocument(pool, {
          organizationId: organizationId as string,
          templateId: String(body.templateId ?? ""),
          counterpartyId:
            typeof body.counterpartyId === "string" ? body.counterpartyId : null,
          data:
            body.data && typeof body.data === "object"
              ? (body.data as Record<string, string>)
              : {},
        });
        return NextResponse.json(await localizePayload(rendered));
      }
      default:
        return await jsonError(400, "Nieznana akcja.");
    }
  } catch (error) {
    const status =
      error instanceof Error &&
      typeof (error as unknown as { status?: unknown }).status === "number"
        ? (error as unknown as { status: number }).status
        : 400;
    return await jsonError(
      status,
      error instanceof Error ? error.message : "Nie udało się wygenerować dokumentu.",
    );
  }
});
