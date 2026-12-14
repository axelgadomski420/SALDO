import { NextResponse } from "next/server";
import type { RefundTerm } from "@/domain/jpk";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { organizationContext } from "@/server/tax/service";
import {
  generateJpk,
  JpkBlockedError,
  listJpkFiles,
  markJpkSubmitted,
  parseJpkPeriod,
  previewJpk,
  saveJpkSettings,
  updatePurchaseJpkMarkers,
  updateSalesJpkMarkers,
  type JpkOptions,
} from "@/server/tax/jpk";
import { withApiErrors } from "@/server/apiErrors";

/**
 * JPK_V7 preview + history.
 * GET /api/tax/jpk?organizationId=&period=YYYY-MM
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  const period = params.get("period") ?? "";
  if (!parseJpkPeriod(period)) {
    return await jsonError(400, "Okres JPK musi mieć format RRRR-MM.");
  }
  const context = await organizationContext(pool, organizationId as string);
  if (!context) return await jsonError(404, "Nie znaleziono organizacji.");
  const preview = await previewJpk(pool, context, period, {
    fallbackEmail: guard.user.email,
  });
  const files = await listJpkFiles(pool, context.id);
  return NextResponse.json(await localizePayload({ preview, files }));
});

function optionsFrom(body: Record<string, unknown>, email: string): JpkOptions {
  const minor = (field: string) =>
    typeof body[field] === "number" && Number.isFinite(body[field])
      ? Math.round(body[field] as number)
      : undefined;
  return {
    previousExcessMinor: minor("previousExcessMinor"),
    refundMinor: minor("refundMinor"),
    refundTerm: (body.refundTerm as RefundTerm | null) ?? null,
    correctionReason:
      typeof body.correctionReason === "string" ? body.correctionReason : null,
    fallbackEmail: email,
  };
}

/**
 * JPK actions: generate | settings | mark-submitted |
 * sales-markers | purchase-markers. Generation stores the XML as an
 * Evidence ID document; marking submitted only records an external
 * filing — SALDO does not submit to MF.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  const context = await organizationContext(pool, body.organizationId as string);
  if (!context) return await jsonError(404, "Nie znaleziono organizacji.");
  const action = body.action;

  try {
    if (action === "settings") {
      const result = await saveJpkSettings(pool, context, guard.user.id, body);
      if ("errors" in result) {
        return await jsonError(400, "Popraw ustawienia JPK.", {
          errors: result.errors,
        });
      }
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "generate") {
      const period = typeof body.period === "string" ? body.period : "";
      if (!parseJpkPeriod(period)) {
        return await jsonError(400, "Okres JPK musi mieć format RRRR-MM.");
      }
      const result = await generateJpk(pool, context, guard.user.id, period, {
        ...optionsFrom(body, guard.user.email),
        correction: body.correction === true,
      });
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "mark-submitted") {
      const status = body.status;
      if (status !== "submitted" && status !== "accepted" && status !== "rejected") {
        return await jsonError(400, "Status złożenia musi być: submitted, accepted albo rejected.");
      }
      const file = await markJpkSubmitted(
        pool, context.id, guard.user.id, String(body.fileId ?? ""), status,
      );
      if (!file) return await jsonError(404, "Nie znaleziono pliku JPK.");
      return NextResponse.json(await localizePayload({ file }));
    }
    if (action === "sales-markers") {
      const ok = await updateSalesJpkMarkers(
        pool, context.id, guard.user.id, String(body.invoiceId ?? ""), body,
      );
      if (!ok) return await jsonError(400, "Nieprawidłowe oznaczenia JPK faktury sprzedaży.");
      return NextResponse.json(await localizePayload({ ok: true }));
    }
    if (action === "purchase-markers") {
      const ok = await updatePurchaseJpkMarkers(
        pool, context.id, guard.user.id, String(body.documentId ?? ""), body,
      );
      if (!ok) return await jsonError(400, "Nieprawidłowe oznaczenia JPK dokumentu zakupu.");
      return NextResponse.json(await localizePayload({ ok: true }));
    }
    return await jsonError(400, "Nieznana akcja JPK.");
  } catch (error) {
    if (error instanceof JpkBlockedError) {
      return await jsonError(422, error.message, { issues: error.issues });
    }
    throw error;
  }
});
