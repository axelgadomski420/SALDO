import { NextResponse } from "next/server";
import { localizedError } from "@/domain/i18n";
import { validateInvoiceInput } from "@/domain/invoices";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import {
  InvoiceError,
  createInvoice,
  invoiceView,
  listInvoices,
} from "@/server/invoices";
import { localeFromRequest } from "@/server/i18n";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";
import { validateIdempotencyKey } from "@/domain/publicApi";
import {
  IdempotencyConflictError,
  stableRequestHash,
  withIdempotentMutation,
} from "@/server/security/idempotency";

/**
 * Sales invoices. Creating a draft requires documents:write; sending to
 * KSeF (separate route) requires ledger:post, because issuing an invoice
 * is an accounting act, not just document handling.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  const invoices = await listInvoices(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ invoices }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "documents:write",
  );
  if (!guard.ok) return guard.response;

  const validation = validateInvoiceInput(body);
  if (!validation.ok) {
    return await jsonError(400, "Faktura zawiera błędy.", {
      fields: validation.errors,
    });
  }
  const idempotencyKey = validateIdempotencyKey(
    request.headers.get("idempotency-key"),
  );
  if (request.headers.get("idempotency-key") && !idempotencyKey) {
    return await jsonError(400, "Nieprawidłowy Idempotency-Key.");
  }
  try {
    // IDEM-01: claim-first idempotency; a repeat with the same key
    // replays the created invoice instead of issuing a second one.
    const result = await withIdempotentMutation(pool, {
      organizationId: body.organizationId as string,
      userId: guard.user.id,
      scope: "invoices:create",
      idempotencyKey,
      requestHash: stableRequestHash(body),
      execute: async () => {
        const row = await createInvoice(pool, {
          organizationId: body.organizationId as string,
          actorUserId: guard.user.id,
          invoice: validation.value,
          totals: validation.totals,
        });
        return { status: 201, body: { invoice: invoiceView(row) } };
      },
    });
    return NextResponse.json(await localizePayload(result.body), {
      status: result.status,
    });
  } catch (error) {
    if (error instanceof IdempotencyConflictError) {
      return await jsonError(error.status, error.message, {
        code: error.code,
      });
    }
    if (error instanceof InvoiceError) {
      const locale = localeFromRequest(request, guard.user.preferredLocale);
      const bodyError =
        error.code === "error.fxRateMissing"
          ? localizedError(locale, "error.fxRateMissing", {
              currency: validation.value.currency ?? "PLN",
              date: error.message.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "",
            })
          : { error: error.message, code: error.code, locale };
      return NextResponse.json(await localizePayload(bodyError), { status: error.status });
    }
    throw error;
  }
});
