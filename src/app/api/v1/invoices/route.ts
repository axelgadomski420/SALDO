import { validateInvoiceInput } from "@/domain/invoices";
import {
  decodeCursor,
  encodeCursor,
  parseLimit,
  requestHash,
  validateIdempotencyKey,
} from "@/domain/publicApi";
import { billingAccessForOrganization } from "@/server/billing/service";
import { InvoiceError, createInvoice, invoiceView, listInvoices } from "@/server/invoices";
import { readJsonBody } from "@/server/http";
import { v1Error, v1Guard, v1Json } from "@/server/publicApi/http";
import {
  PublicApiError,
  auditApiWrite,
  withIdempotency,
} from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** GET /api/v1/invoices — sales invoices, cursor pagination. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await v1Guard(request, "invoices:read");
  if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const limit = parseLimit(params.get("limit"));
  const cursor = decodeCursor(params.get("cursor"));
  if (params.get("cursor") && !cursor) {
    return v1Error(request, new PublicApiError(400, "Nieprawidłowy kursor paginacji."));
  }
  const all = await listInvoices(guard.pool, guard.auth.organizationId);
  const sorted = [...all].sort((a, b) =>
    String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")) ||
    String(b.id).localeCompare(String(a.id)),
  );
  const start = cursor
    ? sorted.findIndex(
        (inv) => String(inv.createdAt ?? "") < cursor.createdAt ||
          (String(inv.createdAt ?? "") === cursor.createdAt && String(inv.id) < cursor.id),
      )
    : 0;
  const page = start === -1 ? [] : sorted.slice(start, start + limit);
  const last = page[page.length - 1];
  return v1Json(request, {
    invoices: page as unknown as Record<string, unknown>[],
    nextCursor:
      start !== -1 && start + limit < sorted.length && last
        ? encodeCursor(String(last.createdAt ?? ""), String(last.id))
        : null,
  });
});

/**
 * POST /api/v1/invoices — create a draft. Seller data comes from the
 * organization profile; sending to KSeF is NOT available to API keys
 * (accounting act, UI/mandate only).
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await v1Guard(request, "invoices:write");
  if (!guard.ok) return guard.response;
  const { pool, auth } = guard;
  const billing = await billingAccessForOrganization(pool, auth.organizationId);
  if (billing && !billing.writable) {
    return v1Error(request, new PublicApiError(402, billing.reasonPl, "error.billingRequired"));
  }
  const body = await readJsonBody(request);
  if (!body) return v1Error(request, new PublicApiError(400, "Oczekiwano danych JSON."));
  const { rows } = await pool.query(
    `select legal_name, nip, address_line1, address_line2
       from organizations where id = $1`,
    [auth.organizationId],
  );
  const org = rows[0] as Record<string, string | null> | undefined;
  if (!org) return v1Error(request, new PublicApiError(404, "Nie znaleziono organizacji."));
  const lines = Array.isArray(body.lines)
    ? body.lines.map((raw) => {
        const line = (raw ?? {}) as Record<string, unknown>;
        return {
          ...line,
          quantityMilli:
            typeof line.quantityMilli === "number"
              ? line.quantityMilli
              : typeof line.quantity === "number"
                ? Math.round(line.quantity * 1000)
                : undefined,
        };
      })
    : body.lines;
  const validation = validateInvoiceInput({
    ...body,
    lines,
    sellerName: org.legal_name ?? undefined,
    sellerNip: org.nip ?? undefined,
    sellerAddressLine1: org.address_line1 ?? undefined,
    sellerAddressLine2: org.address_line2 ?? undefined,
    paymentDueDate: (body.paymentDueDate ?? body.dueDate) as string | undefined,
  });
  if (!validation.ok) {
    return v1Error(
      request,
      new PublicApiError(400, "Faktura zawiera błędy.", "error.validation", {
        fields: validation.errors,
      }),
    );
  }
  const idempotencyKey = validateIdempotencyKey(request.headers.get("idempotency-key"));
  if (request.headers.get("idempotency-key") && !idempotencyKey) {
    return v1Error(request, new PublicApiError(400, "Nieprawidłowy Idempotency-Key."));
  }
  try {
    const result = await withIdempotency(pool, {
      auth,
      idempotencyKey,
      method: "POST",
      path: "/api/v1/invoices",
      requestHash: requestHash([JSON.stringify(body)]),
      execute: async () => {
        const row = await createInvoice(pool, {
          organizationId: auth.organizationId,
          actorUserId: auth.createdBy ?? "",
          invoice: validation.value,
          totals: validation.totals,
        });
        return { status: 201, body: { invoice: invoiceView(row) } };
      },
    });
    if (!result.replayed) {
      await auditApiWrite(pool, auth, "api.invoice.draft_created",
        String((result.body.invoice as { number?: string })?.number ?? "")).catch(() => undefined);
    }
    return v1Json(request, result.body, result.status);
  } catch (error) {
    if (error instanceof InvoiceError) {
      return v1Error(request, new PublicApiError(error.status, error.message, error.code ?? "error.invoice"));
    }
    return v1Error(request, error);
  }
});
