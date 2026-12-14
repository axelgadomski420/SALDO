import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  EcommerceError,
  automateShopOrder,
  createConnection,
  enqueueStockSync,
  getEcommerceSettings,
  getShopOrder,
  importShopOrder,
  listConnections,
  listShopOrders,
  listStockSyncQueue,
  listSyncEvents,
  ossSummary,
  pollShopOrders,
  processStockSync,
  updateConnection,
  updateEcommerceSettings,
  upsertProductMapping,
} from "@/server/ecommerce/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * E-commerce (Allegro/Shopify/WooCommerce).
 * GET  /api/ecommerce?organizationId=  connections, orders, settings,
 *      OSS summary, stock-sync queue, sync events
 * POST actions: connection-create | connection-update | settings |
 *      order-import (fixture payload) | order-automate | poll |
 *      stock-sync-enqueue | stock-sync-process | product-mapping
 * Without credentials a connection is explicitly not_configured and
 * polling/stock sync refuse — no fake shop connection. Inbound
 * webhooks live at /api/ecommerce/webhook/[connectionId].
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "ecommerce:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const orderId = params.get("orderId");
  if (orderId) {
    const order = await getShopOrder(pool, orgId, orderId);
    if (!order) return await jsonError(404, "Nie znaleziono zamówienia sklepu.");
    return NextResponse.json(await localizePayload({ order }));
  }
  const [connections, orders, settings, oss, stockSync, events] =
    await Promise.all([
      listConnections(pool, orgId),
      listShopOrders(pool, orgId),
      getEcommerceSettings(pool, orgId),
      ossSummary(pool, orgId, params.get("quarter") ?? undefined),
      listStockSyncQueue(pool, orgId),
      listSyncEvents(pool, orgId),
    ]);
  return NextResponse.json(
    await localizePayload({ connections, orders, settings, oss, stockSync, events }),
  );
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field] ? (body[field] as string) : null;
const credentials = (
  body: Record<string, unknown>,
): Record<string, string> | null => {
  const raw = body.credentials;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value.trim()) out[key] = value.trim();
  }
  return Object.keys(out).length > 0 ? out : null;
};

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "ecommerce:manage",
  );
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "connection-create": {
        const connection = await createConnection(pool, {
          organizationId,
          actorUserId,
          platform: str(body, "platform"),
          name: str(body, "name"),
          shopUrl: optStr(body, "shopUrl"),
          externalShopId: optStr(body, "externalShopId"),
          credentials: credentials(body),
        });
        return NextResponse.json(await localizePayload({ connection }), { status: 201 });
      }
      case "connection-update": {
        const connection = await updateConnection(pool, {
          organizationId,
          actorUserId,
          connectionId: str(body, "connectionId"),
          shopUrl: optStr(body, "shopUrl"),
          externalShopId: optStr(body, "externalShopId"),
          credentials: credentials(body),
          disabled: body.disabled === true,
        });
        return NextResponse.json(await localizePayload({ connection }));
      }
      case "settings": {
        const settings = await updateEcommerceSettings(pool, {
          organizationId,
          actorUserId,
          settings: {
            b2cDocumentMode:
              body.b2cDocumentMode === "b2c_receipt" ? "b2c_receipt" : "b2c_invoice",
            autoInvoice: body.autoInvoice === true,
            autoWz: body.autoWz === true,
            ksefViaMandate: body.ksefViaMandate === true,
            ossRegistered: body.ossRegistered === true,
            ossThresholdPlnMinor:
              typeof body.ossThresholdPlnMinor === "number"
                ? Math.round(body.ossThresholdPlnMinor)
                : undefined,
            priorYearWstoNetPlnMinor:
              typeof body.priorYearWstoNetPlnMinor === "number"
                ? Math.round(body.priorYearWstoNetPlnMinor)
                : undefined,
          },
        });
        return NextResponse.json(await localizePayload({ settings }));
      }
      case "order-import": {
        const result = await importShopOrder(pool, {
          organizationId,
          actorUserId,
          connectionId: str(body, "connectionId"),
          payload: body.payload,
          source: "fixture",
        });
        return NextResponse.json(await localizePayload(result), {
          status: result.created ? 201 : 200,
        });
      }
      case "order-automate": {
        const result = await automateShopOrder(pool, {
          organizationId,
          actorUserId,
          orderId: str(body, "orderId"),
          issueDate: optStr(body, "issueDate") ?? undefined,
          forceInvoice: body.forceInvoice === true,
          issueWz: body.issueWz === true,
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "poll": {
        const result = await pollShopOrders(pool, {
          organizationId,
          actorUserId,
          connectionId: str(body, "connectionId"),
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "stock-sync-enqueue": {
        const result = await enqueueStockSync(pool, {
          organizationId,
          actorUserId,
          connectionId: optStr(body, "connectionId"),
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "stock-sync-process": {
        const result = await processStockSync(pool, organizationId);
        return NextResponse.json(await localizePayload({ result }));
      }
      case "product-mapping": {
        const mapping = await upsertProductMapping(pool, {
          organizationId,
          connectionId: str(body, "connectionId"),
          productId: str(body, "productId"),
          externalProductId: str(body, "externalProductId"),
          externalVariantId: optStr(body, "externalVariantId"),
          sku: optStr(body, "sku"),
        });
        return NextResponse.json(await localizePayload({ mapping }), { status: 201 });
      }
      default:
        return await jsonError(400, "Nieznana akcja e-commerce.");
    }
  } catch (error) {
    if (error instanceof EcommerceError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
