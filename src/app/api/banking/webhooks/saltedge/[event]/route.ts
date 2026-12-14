import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { appBaseUrl, bankingErrorResponse } from "@/server/banking/http";
import { handleSaltEdgeWebhook } from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

const EVENTS = ["success", "failure", "notify", "destroy"] as const;

/**
 * Salt Edge callbacks (success/failure/notify/destroy). The raw body is
 * signature-verified (RSA-SHA256 over "callback_url|post_body") before
 * anything is acted on; without the configured public key the endpoint
 * refuses with 503. Kontomatik documents no AIS webhooks — polling and
 * the OPERATOR schedule cover it, so no Kontomatik endpoint exists.
 */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ event: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const { event } = await context.params;
  if (!(EVENTS as readonly string[]).includes(event)) {
    return NextResponse.json(
      await localizePayload({ error: "Nieznany typ callbacku." }),
      { status: 404 },
    );
  }
  const body = await request.text();
  try {
    const result = await handleSaltEdgeWebhook(pool, {
      callbackUrl: `${appBaseUrl(request)}/api/banking/webhooks/saltedge/${event}`,
      body,
      signature: request.headers.get("signature"),
      eventType: event,
    });
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    return await bankingErrorResponse(error);
  }
});
