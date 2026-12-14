import { NextResponse } from "next/server";
import {
  AccountingError,
  loadRegisters,
  registerCsv,
} from "@/server/accounting/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

const CSV_KINDS = ["vat-sales", "vat-purchases", "kpir", "trial-balance"] as const;

/**
 * Registers for one period: VAT sales/purchases with rate totals and Tax
 * Engine consistency, KPiR (JDG), trial balance, period result and
 * receivables/payables aging. ?format=csv&kind=… downloads a register.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const period =
    params.get("period") ?? new Date().toISOString().slice(0, 7);
  const guard = await guardOrganization(pool, organizationId, "ledger:read");
  if (!guard.ok) return guard.response;
  try {
    const registers = await loadRegisters(
      pool,
      organizationId as string,
      period,
    );
    if (params.get("format") === "csv") {
      const kind = params.get("kind") ?? "";
      if (!CSV_KINDS.includes(kind as (typeof CSV_KINDS)[number])) {
        return await jsonError(
          400,
          `Eksport CSV wymaga kind: ${CSV_KINDS.join(", ")}.`,
        );
      }
      const csv = registerCsv(
        registers,
        kind as (typeof CSV_KINDS)[number],
      );
      return new NextResponse(`\uFEFF${csv}`, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="saldo-${kind}-${period}.csv"`,
        },
      });
    }
    return NextResponse.json(await localizePayload({ registers }));
  } catch (error) {
    if (error instanceof AccountingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
