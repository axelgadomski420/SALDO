import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { logEvent } from "@/server/logger";
import {
  SignSmsError,
  handleAutosignlyWebhook,
} from "@/server/sign-sms/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * AutoSignly webhook. The RAW body is required for HMAC verification —
 * never parse-then-verify. Without AUTOSIGNLY_WEBHOOK_KEY: 503. Bad
 * signature: 401 and nothing changes. Duplicate event ids are
 * idempotent. DOCUMENT_ALL_SIGNATURES_DONE downloads the signed PDF
 * and only then marks the contract signed with an Evidence ID.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const rawBody = await request.text();
  try {
    const result = await handleAutosignlyWebhook(pool, rawBody, {
      timestamp:
        request.headers.get("x-autosignly-timestamp") ??
        request.headers.get("webhook-timestamp") ??
        request.headers.get("x-timestamp") ??
        request.headers.get("timestamp"),
      signature:
        request.headers.get("x-autosignly-signature") ??
        request.headers.get("webhook-signature") ??
        request.headers.get("x-signature") ??
        request.headers.get("signature"),
    });
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof SignSmsError) {
      if (error.status === 401) {
        logEvent("warn", "autosignly_webhook_signature_rejected", {});
      }
      return await jsonError(error.status, error.message, { code: error.code });
    }
    throw error;
  }
});
