import { NextResponse } from "next/server";
import type { AdjustmentKind, AnnualForm } from "@/domain/tax/annual";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  AnnualTaxError,
  addAdjustment,
  addLoss,
  approveAnnualReturn,
  createAnnualReturn,
  deleteAdjustment,
  exportAnnualReturn,
  markAnnualFiled,
  previewAnnualReturn,
} from "@/server/tax/annual";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Annual tax returns CIT-8 / PIT-36 / PIT-36L / PIT-28.
 * GET ?organizationId=&form=&year=        preview + adjustments + saved
 * GET ?organizationId=&id=&format=xml|html export download
 * POST actions: create | approve (owner+MFA) | mark-filed |
 *               adjustment-add | adjustment-delete | loss-add
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  try {
    const id = params.get("id");
    const format = params.get("format");
    if (id && format) {
      if (!["xml", "html"].includes(format)) {
        return await jsonError(422, "Format eksportu: xml albo html.");
      }
      const exported = await exportAnnualReturn(
        pool,
        orgId,
        id,
        format as "xml" | "html",
      );
      return new Response(exported.body, {
        headers: {
          "content-type": exported.contentType,
          "content-disposition": `attachment; filename="${exported.filename}"`,
        },
      });
    }
    const year = Number(params.get("year")) || new Date().getUTCFullYear() - 1;
    const preview = await previewAnnualReturn(pool, orgId, {
      form: (params.get("form") as AnnualForm | null) ?? undefined,
      year,
      oneOffLoss: params.get("oneOffLoss") === "1",
    });
    return NextResponse.json(await localizePayload({ preview }));
  } catch (error) {
    if (error instanceof AnnualTaxError)
      return await jsonError(error.status, error.message);
    throw error;
  }
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const userId = guard.user.id;
  const action = str(body, "action");
  const form = str(body, "form") as AnnualForm;
  const year = Number(body.year) || new Date().getUTCFullYear() - 1;
  try {
    switch (action) {
      case "create": {
        const annualReturn = await createAnnualReturn(pool, organizationId, userId, {
          form,
          year,
          correctionOfId: str(body, "correctionOfId") || undefined,
          correctionReason: str(body, "correctionReason") || undefined,
          oneOffLoss: body.oneOffLoss === true,
        });
        return NextResponse.json(await localizePayload({ annualReturn }), {
          status: 201,
        });
      }
      case "approve": {
        const annualReturn = await approveAnnualReturn(
          pool,
          organizationId,
          userId,
          guard.role,
          str(body, "id"),
          str(body, "mfaCode"),
        );
        return NextResponse.json(await localizePayload({ annualReturn }));
      }
      case "mark-filed": {
        const annualReturn = await markAnnualFiled(
          pool,
          organizationId,
          userId,
          str(body, "id"),
          str(body, "upoDocumentId") || null,
        );
        return NextResponse.json(await localizePayload({ annualReturn }));
      }
      case "adjustment-add": {
        const adjustment = await addAdjustment(pool, organizationId, userId, {
          form,
          year,
          kind: str(body, "kind") as AdjustmentKind,
          category: str(body, "category"),
          amountMinor: Math.round(Number(body.amountMinor) || 0),
          justification: str(body, "justification"),
          evidenceId: str(body, "evidenceId") || null,
        });
        return NextResponse.json(await localizePayload({ adjustment }), {
          status: 201,
        });
      }
      case "adjustment-delete": {
        const result = await deleteAdjustment(
          pool,
          organizationId,
          userId,
          str(body, "id"),
        );
        return NextResponse.json(await localizePayload(result));
      }
      case "loss-add": {
        const loss = await addLoss(pool, organizationId, userId, {
          lossYear: Number(body.lossYear) || year - 1,
          source: str(body, "source") as "other" | "capital" | "business",
          amountMinor: Math.round(Number(body.amountMinor) || 0),
          deductedMinor: Math.round(Number(body.deductedMinor) || 0),
          note: str(body, "note"),
        });
        return NextResponse.json(await localizePayload({ loss }), { status: 201 });
      }
      default:
        return await jsonError(422, "Nieznana akcja deklaracji rocznej.");
    }
  } catch (error) {
    if (error instanceof AnnualTaxError)
      return await jsonError(error.status, error.message);
    throw error;
  }
});
