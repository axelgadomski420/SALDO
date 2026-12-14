import { NextResponse } from "next/server";
import {
  FACTORING_TARIFFS,
  FINANCING_LEGAL_NOTE,
  INSURANCE_COMPARISON_PORTAL,
  INSURANCE_LEGAL_NOTE,
  INSURANCE_PRODUCTS,
  LOAN_TARIFFS,
  calculateFactoring,
  calculateLoan,
} from "@/domain/financing";
import { withApiErrors } from "@/server/apiErrors";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  FinancingError,
  listReceivables,
  recordFinancingCost,
  recordRedirectClick,
  suggestionFor,
} from "@/server/financing/service";

/**
 * Kalkulator finansowania: faktoring, pożyczka, ubezpieczenia.
 * GET  /api/financing?organizationId=  taryfy, należności, katalog
 *      ubezpieczeń, sugestia faktoringu, noty prawne
 * POST actions: calculate-factoring | calculate-loan | redirect-click
 *      | record-cost
 *
 * Obliczenia są czyste i deterministyczne (src/domain/financing.ts).
 * SALDO nie wysyła nic do dostawców; redirect-click zapisuje wyłącznie
 * fakt kliknięcia w link zewnętrzny.
 */

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "financing:read");
  if (!guard.ok) return guard.response;
  const receivables = await listReceivables(pool, organizationId as string, today());
  return NextResponse.json(
    await localizePayload({
      receivables,
      suggestion: suggestionFor(receivables),
      factoringTariffs: FACTORING_TARIFFS,
      loanTariffs: LOAN_TARIFFS,
      insuranceProducts: INSURANCE_PRODUCTS,
      insuranceComparisonPortal: INSURANCE_COMPARISON_PORTAL,
      legalNote: FINANCING_LEGAL_NOTE,
      insuranceLegalNote: INSURANCE_LEGAL_NOTE,
    }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane JSON.");
  const action = typeof body.action === "string" ? body.action : "";
  const readOnly = action === "calculate-factoring" || action === "calculate-loan";
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    readOnly ? "financing:read" : "financing:manage",
  );
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  try {
    if (action === "calculate-factoring") {
      let grossMinor: number | null = null;
      let termDays: number | null = null;
      if (typeof body.invoiceId === "string" && body.invoiceId) {
        const receivables = await listReceivables(pool, organizationId, today());
        const invoice = receivables.find((r) => r.invoiceId === body.invoiceId);
        if (!invoice) {
          return await jsonError(404, "Nie znaleziono otwartej należności.");
        }
        grossMinor = invoice.openMinor;
        termDays = Math.max(0, invoice.daysToDue);
        if (termDays === 0) {
          return await jsonError(
            422,
            "Faktura jest już po terminie płatności — faktoring liczony jest do terminu płatności. Dla należności przeterminowanej podaj kwotę i liczbę dni ręcznie (np. do spodziewanej zapłaty) albo skorzystaj z windykacji.",
          );
        }
      } else {
        grossMinor =
          typeof body.grossMinor === "number" ? Math.floor(body.grossMinor) : null;
        termDays =
          typeof body.termDays === "number" ? Math.floor(body.termDays) : null;
      }
      if (!grossMinor || grossMinor <= 0 || !termDays || termDays <= 0) {
        return await jsonError(
          422,
          "Podaj dodatnią kwotę faktury (grosze) i termin płatności w dniach.",
        );
      }
      const offers = calculateFactoring({
        grossMinor,
        termDays,
        firstInvoice: body.firstInvoice === true,
        asOf: today(),
      });
      return NextResponse.json(await localizePayload({ offers }));
    }
    if (action === "calculate-loan") {
      const amountMinor =
        typeof body.amountMinor === "number" ? Math.floor(body.amountMinor) : 0;
      const months = typeof body.months === "number" ? Math.floor(body.months) : 0;
      if (amountMinor <= 0 || months < 1 || months > 60) {
        return await jsonError(
          422,
          "Podaj dodatnią kwotę pożyczki (grosze) i okres 1–60 miesięcy.",
        );
      }
      const offers = calculateLoan({ amountMinor, months, asOf: today() });
      return NextResponse.json(await localizePayload({ offers }));
    }
    if (action === "redirect-click") {
      const result = await recordRedirectClick(pool, {
        organizationId,
        userId: guard.user.id,
        providerId: typeof body.providerId === "string" ? body.providerId : "",
        productKind: typeof body.productKind === "string" ? body.productKind : "",
      });
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "record-cost") {
      const productKind = body.productKind === "loan" ? "loan" : "factoring";
      const result = await recordFinancingCost(pool, {
        organizationId,
        userId: guard.user.id,
        providerLabel:
          typeof body.providerLabel === "string" ? body.providerLabel : "",
        productKind,
        amountMinor:
          typeof body.amountMinor === "number" ? Math.floor(body.amountMinor) : 0,
        costDate: typeof body.costDate === "string" ? body.costDate : "",
      });
      return NextResponse.json(await localizePayload(result));
    }
    return await jsonError(400, "Nieznana akcja.");
  } catch (error) {
    if (error instanceof FinancingError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
