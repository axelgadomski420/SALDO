import { NextResponse } from "next/server";
import { verifyStripeWebhookSignature } from "@/domain/billing";
import { applyStripeWebhookEvent } from "@/server/billing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { logEvent } from "@/server/logger";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Stripe webhook. The raw body is required for signature verification —
 * never parse-then-verify. Bad signature answers 400 and changes
 * nothing; duplicate deliveries are idempotent by event id.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return await jsonError(
      503,
      "Webhook Stripe nie jest skonfigurowany (brak STRIPE_WEBHOOK_SECRET).",
    );
  }
  const rawBody = await request.text();
  const verification = verifyStripeWebhookSignature({
    rawBody,
    signatureHeader: request.headers.get("stripe-signature"),
    secret,
  });
  if (!verification.ok) {
    logEvent("warn", "stripe_webhook_signature_rejected", {
      reason: verification.reason,
    });
    return await jsonError(400, "Nieprawidłowy podpis webhooka Stripe.");
  }
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return await jsonError(400, "Treść webhooka nie jest poprawnym JSON.");
  }
  const result = await applyStripeWebhookEvent(pool, event);
  return NextResponse.json(await localizePayload({ received: true, duplicate: result.duplicate }));
});
