import { NextResponse } from "next/server";
import { withApiErrors } from "@/server/apiErrors";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { getInvoiceDefaults } from "@/server/invoices/defaults";
import { guardOrganization } from "@/server/ksef/guard";

/**
 * Sugestie autofill formularza faktury (PRZEGLĄD UPRASZCZAJĄCY).
 *
 * GET ?organizationId=&buyerNip= → termin płatności i waluta z karty
 * CRM / historii faktur nabywcy oraz adres sprzedawcy z danych
 * organizacji. Każda sugestia niesie źródło; formularz pokazuje je
 * przy polu i pozwala wszystko nadpisać. Sam odczyt — niczego nie
 * zapisuje.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  const buyerNip = (params.get("buyerNip") ?? "").replace(/[\s-]/g, "");
  if (!/^\d{10}$/.test(buyerNip)) {
    return await jsonError(400, "Podaj poprawny NIP nabywcy (10 cyfr).");
  }
  const defaults = await getInvoiceDefaults(
    pool,
    organizationId as string,
    buyerNip,
  );
  return NextResponse.json(await localizePayload({ defaults }));
});
