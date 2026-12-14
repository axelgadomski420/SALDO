import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured } from "@/server/http";
import { handleShopWebhook } from "@/server/ecommerce/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Inbound shop webhooks. The raw body is read before any JSON parsing
 * because Shopify (X-Shopify-Hmac-SHA256) and WooCommerce
 * (X-WC-Webhook-Signature) sign the exact bytes with HMAC-SHA256.
 * Allegro has no order webhooks — polling the order journal is used.
 */
export const POST = withApiErrors(async function POST(
  request: Request,
  context: { params: Promise<{ connectionId: string }> },
) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const { connectionId } = await context.params;
  const rawBody = await request.text();
  if (rawBody.length > 1_000_000) {
    return NextResponse.json(
      { error: "Payload webhooka przekracza 1 MB." },
      { status: 413 },
    );
  }
  const signature =
    request.headers.get("x-shopify-hmac-sha256") ??
    request.headers.get("x-wc-webhook-signature");
  const topic =
    request.headers.get("x-shopify-topic") ??
    request.headers.get("x-wc-webhook-topic");
  const result = await handleShopWebhook(pool, {
    connectionId,
    rawBody,
    signature,
    topic,
  });
  return NextResponse.json(result.body, { status: result.status });
});
