import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { logEvent } from "@/server/logger";
import {
  SignSmsError,
  handleJustsendPostback,
} from "@/server/sign-sms/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * JustSend delivery postback (raw body). JustSend documents no HMAC
 * signature, so authenticity is our own operator secret
 * JUSTSEND_WEBHOOK_SECRET — header x-saldo-webhook-secret or ?secret=
 * in the postback URL configured in the JustSend panel — compared
 * timing-safe in the service. Without the secret in env: 503.
 * Idempotent by provider message id + status.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const rawBody = await request.text();
  const providedSecret =
    request.headers.get("x-saldo-webhook-secret") ??
    new URL(request.url).searchParams.get("secret");
  try {
    const result = await handleJustsendPostback(pool, rawBody, providedSecret);
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof SignSmsError) {
      if (error.status === 401) {
        logEvent("warn", "justsend_postback_secret_rejected", {});
      }
      return await jsonError(error.status, error.message, { code: error.code });
    }
    throw error;
  }
});
