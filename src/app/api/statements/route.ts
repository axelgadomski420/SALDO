import { NextResponse } from "next/server";
import type {
  PnlVariant,
  StatementNotes,
  StatementVariant,
} from "@/domain/financialStatements";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  StatementError,
  approveStatement,
  closeYear,
  createStatement,
  exportStatement,
  markFiled,
  previewStatement,
  saveMapping,
  updateNotes,
  updateProfile,
} from "@/server/statements/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Financial statements.
 * GET ?organizationId=&year=&variant=&pnlVariant=  preview + saved versions
 * GET ?organizationId=&id=&format=xml|html|csv     export download
 * POST actions: create | update-notes | approve (owner+MFA) | mark-filed |
 *               mapping | profile | close-year-plan | close-year-post
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "statements:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  try {
    const id = params.get("id");
    const format = params.get("format");
    if (id && format) {
      if (!["xml", "html", "csv"].includes(format)) {
        return await jsonError(422, "Format eksportu: xml, html albo csv.");
      }
      const exported = await exportStatement(
        pool,
        orgId,
        id,
        format as "xml" | "html" | "csv",
      );
      return new Response(exported.body, {
        headers: {
          "content-type": exported.contentType,
          "content-disposition": `attachment; filename="${exported.filename}"`,
        },
      });
    }
    const year = Number(params.get("year")) || new Date().getUTCFullYear() - 1;
    const preview = await previewStatement(pool, orgId, {
      year,
      variant: (params.get("variant") as StatementVariant | null) ?? undefined,
      pnlVariant:
        (params.get("pnlVariant") as PnlVariant | null) ?? undefined,
    });
    return NextResponse.json(await localizePayload({ preview }));
  } catch (error) {
    if (error instanceof StatementError)
      return await jsonError(error.status, error.message);
    throw error;
  }
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";

function notesFrom(body: Record<string, unknown>): Partial<StatementNotes> {
  const raw = (body.notes ?? {}) as Record<string, unknown>;
  const text = (field: string) =>
    typeof raw[field] === "string" ? (raw[field] as string).slice(0, 10000) : undefined;
  return {
    accountingPolicy: text("accountingPolicy"),
    postBalanceSheetEvents: text("postBalanceSheetEvents"),
    contingentLiabilities: text("contingentLiabilities"),
    loansToBodies: text("loansToBodies"),
    ownShares: text("ownShares"),
    other: text("other"),
    incomeTaxMinor:
      typeof raw.incomeTaxMinor === "number"
        ? Math.round(raw.incomeTaxMinor)
        : raw.incomeTaxMinor === null
          ? null
          : undefined,
    averageEmploymentFte:
      typeof raw.averageEmploymentFte === "number"
        ? raw.averageEmploymentFte
        : raw.averageEmploymentFte === null
          ? null
          : undefined,
  };
}

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "statements:manage",
  );
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const userId = guard.user.id;
  const action = str(body, "action");
  try {
    switch (action) {
      case "create": {
        const statement = await createStatement(pool, organizationId, userId, {
          year: Number(body.year) || new Date().getUTCFullYear() - 1,
          variant: (str(body, "variant") || undefined) as
            | StatementVariant
            | undefined,
          pnlVariant: (str(body, "pnlVariant") || undefined) as
            | PnlVariant
            | undefined,
          notes: notesFrom(body),
          parentId: str(body, "parentId") || null,
          correctionReason: str(body, "correctionReason") || null,
        });
        return NextResponse.json(await localizePayload({ statement }), {
          status: 201,
        });
      }
      case "update-notes": {
        const statement = await updateNotes(
          pool,
          organizationId,
          userId,
          str(body, "id"),
          notesFrom(body),
        );
        return NextResponse.json(await localizePayload({ statement }));
      }
      case "approve": {
        const statement = await approveStatement(
          pool,
          organizationId,
          userId,
          guard.role,
          str(body, "id"),
          str(body, "mfaCode"),
        );
        return NextResponse.json(await localizePayload({ statement }));
      }
      case "mark-filed": {
        const statement = await markFiled(
          pool,
          organizationId,
          userId,
          str(body, "id"),
          str(body, "filingDocumentId") || null,
        );
        return NextResponse.json(await localizePayload({ statement }));
      }
      case "mapping": {
        await saveMapping(
          pool,
          organizationId,
          userId,
          str(body, "accountCode"),
          typeof body.positionCode === "string" && body.positionCode
            ? body.positionCode
            : null,
        );
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      case "profile": {
        await updateProfile(pool, organizationId, userId, {
          krs: str(body, "krs") || null,
          legalForm: str(body, "legalForm") || null,
        });
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      case "close-year-plan":
      case "close-year-post": {
        const closing = await closeYear(
          pool,
          organizationId,
          userId,
          Number(body.year) || new Date().getUTCFullYear() - 1,
          action === "close-year-post",
        );
        return NextResponse.json(await localizePayload({ closing }));
      }
      default:
        return await jsonError(422, "Nieznana akcja sprawozdań finansowych.");
    }
  } catch (error) {
    if (error instanceof StatementError)
      return await jsonError(error.status, error.message);
    throw error;
  }
});
