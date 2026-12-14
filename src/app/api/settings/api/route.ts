import { NextResponse } from "next/server";
import { API_SCOPES, WEBHOOK_EVENTS } from "@/domain/publicApi";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  listApiKeys,
  listWebhookDeliveries,
  listWebhookEndpoints,
} from "@/server/publicApi/service";
import { withApiErrors } from "@/server/apiErrors";

/** API keys + webhooks overview for /settings/api (owner/admin). */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "api:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const [keys, webhooks, deliveries] = await Promise.all([
    listApiKeys(pool, orgId),
    listWebhookEndpoints(pool, orgId),
    listWebhookDeliveries(pool, orgId),
  ]);
  return NextResponse.json(await localizePayload({
    keys, webhooks, deliveries,
    scopes: [...API_SCOPES],
    webhookEvents: [...WEBHOOK_EVENTS],
  }));
});
