import { NextResponse } from "next/server";
import { TRANSACTION_CATEGORIES } from "@/domain/banking";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { listTransactions, transactionView } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  const category = url.searchParams.get("category");
  if (
    category &&
    !(TRANSACTION_CATEGORIES as readonly string[]).includes(category)
  ) {
    return await jsonError(400, "Nieznana kategoria transakcji.");
  }
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) {
    return await jsonError(400, "Daty podaj w formacie RRRR-MM-DD.");
  }
  const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, Math.floor(requestedLimit)))
    : 100;
  const transactions = await listTransactions(pool, {
    organizationId: organizationId as string,
    accountId: url.searchParams.get("accountId"),
    category,
    from,
    to,
    limit,
  });
  return NextResponse.json(await localizePayload({
    transactions: transactions.map(transactionView),
  }));
});
