import { NextResponse } from "next/server";
import type { LetterKind } from "@/domain/personal-tax";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  PersonalTaxError,
  addIncomeSource,
  addPit11FromDocument,
  addRelief,
  approvePersonalReturn,
  confirmSource,
  createCorrection,
  createPersonalReturn,
  createTaxLetter,
  exportPersonalReturn,
  getPersonalTax,
  getPersonalTaxDetail,
  markPersonalFiled,
} from "@/server/personal-tax/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * C2 PIT osoby prywatnej.
 * GET  ?organizationId=                 list + documents
 * GET  ?organizationId=&id=             detail
 * GET  ?organizationId=&id=&format=xml|html
 * POST actions: create | source-add | pit11-from-document |
 *   source-confirm | relief-add | approve | mark-filed |
 *   correction | letter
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
      const exported = await exportPersonalReturn(
        pool, orgId, id, format as "xml" | "html",
      );
      return new Response(exported.body, {
        headers: {
          "content-type": exported.contentType,
          "content-disposition": `attachment; filename="${exported.filename}"`,
        },
      });
    }
    const data = id
      ? await getPersonalTaxDetail(pool, orgId, id)
      : await getPersonalTax(pool, orgId);
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof PersonalTaxError) {
      return await jsonError(error.status, error.message);
    }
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
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (body.action) {
      case "create": {
        const created = await createPersonalReturn(pool, orgId, userId, {
          year: Number(body.year),
          form: str(body, "form") || "PIT-37",
          filingMode: str(body, "filingMode") || undefined,
          spouse: body.spouse,
        });
        return NextResponse.json(
          await localizePayload({ return: created }), { status: 201 },
        );
      }
      case "source-add": {
        const data = await addIncomeSource(
          pool, orgId, userId, str(body, "returnId"), body,
        );
        return NextResponse.json(await localizePayload(data), { status: 201 });
      }
      case "pit11-from-document": {
        const data = await addPit11FromDocument(
          pool, orgId, userId, str(body, "returnId"), str(body, "documentId"),
        );
        return NextResponse.json(await localizePayload(data), { status: 201 });
      }
      case "source-confirm": {
        const data = await confirmSource(
          pool, orgId, userId, str(body, "returnId"), str(body, "sourceId"),
        );
        return NextResponse.json(await localizePayload(data));
      }
      case "relief-add": {
        const data = await addRelief(
          pool, orgId, userId, str(body, "returnId"), body,
        );
        return NextResponse.json(await localizePayload(data), { status: 201 });
      }
      case "approve": {
        const approved = await approvePersonalReturn(
          pool, orgId, userId, guard.role, str(body, "returnId"),
          str(body, "mfaCode"),
        );
        return NextResponse.json(await localizePayload({ return: approved }));
      }
      case "mark-filed": {
        const filed = await markPersonalFiled(
          pool, orgId, userId, str(body, "returnId"), str(body, "upoDocumentId"),
        );
        return NextResponse.json(await localizePayload({ return: filed }));
      }
      case "correction": {
        const data = await createCorrection(
          pool, orgId, userId, str(body, "returnId"), str(body, "justification"),
        );
        return NextResponse.json(await localizePayload(data), { status: 201 });
      }
      case "letter": {
        const data = await createTaxLetter(pool, orgId, userId, {
          returnId: str(body, "returnId") || undefined,
          kind: str(body, "kind") as LetterKind,
          taxpayerName: str(body, "taxpayerName"),
          taxOffice: str(body, "taxOffice"),
          justification: str(body, "justification"),
        });
        return NextResponse.json(await localizePayload(data), { status: 201 });
      }
      default:
        return await jsonError(400, "Nieznana akcja PIT osoby prywatnej.");
    }
  } catch (error) {
    if (error instanceof PersonalTaxError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
