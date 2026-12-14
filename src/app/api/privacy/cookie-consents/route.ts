import { NextResponse } from "next/server";
import { requestMetadata } from "@/server/auth/audit";
import { requireUser } from "@/server/auth/http";
import { jsonError, readJsonBody, localizePayload } from "@/server/http";
import { privacyErrorResponse } from "@/server/privacy/http";
import {
  buildConsentHistoryCsv,
  listCookieConsents,
  listLegalConsentHistory,
  recordCookieConsent,
} from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Cookie-category consent decisions of the signed-in user.
 * GET  — decision history; ?format=csv downloads the combined consent
 *        history (legal documents + cookie categories) as CSV.
 * POST — record a new decision (banner / privacy settings / footer).
 * Anonymous decisions are never sent here: they live in the browser.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const format = new URL(request.url).searchParams.get("format");
  if (format === "csv") {
    const [legal, cookies] = await Promise.all([
      listLegalConsentHistory(context.pool, context.user.id),
      listCookieConsents(context.pool, context.user.id),
    ]);
    const csv = buildConsentHistoryCsv({ legal, cookies });
    return new NextResponse(`\uFEFF${csv}`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="saldo-historia-zgod.csv"',
      },
    });
  }
  const cookieConsents = await listCookieConsents(
    context.pool,
    context.user.id,
  );
  return NextResponse.json(await localizePayload({ cookieConsents }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  try {
    const cookieConsents = await recordCookieConsent(context.pool, {
      userId: context.user.id,
      choice: body,
      source: body.source,
      metadata: requestMetadata(request),
    });
    return NextResponse.json(await localizePayload({ cookieConsents }));
  } catch (error) {
    return await privacyErrorResponse(error);
  }
});
