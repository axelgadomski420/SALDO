import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { appBaseUrl } from "@/server/auth/email";
import {
  SalesError,
  addPriceListItem,
  advanceForOrder,
  cancelSalesOrder,
  cloneOffer,
  convertOfferToOrder,
  createOffer,
  createPriceList,
  createSalesOrder,
  fulfillOrderWz,
  getSales,
  invoiceOrder,
  offerHtml,
  releaseReservations,
  remindExpiringOffers,
  reserveOrder,
  sendOffer,
  updateOffer,
  updateSalesSettings,
  type OfferInput,
  type SalesLineInput,
} from "@/server/sales/service";
import { InvoiceError } from "@/server/invoices";
import { InventoryError } from "@/server/inventory/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Sales offers and orders.
 * GET  /api/sales?organizationId=            offers, orders, price lists,
 *                                            analytics, pickers
 * GET  /api/sales?organizationId=&offerId=&format=html
 *                                            printable offer HTML
 * POST actions: settings | price-list | price-item | offer-create |
 *      offer-update | offer-clone | offer-send | offer-remind |
 *      offer-convert | order-create | order-reserve | order-release |
 *      order-cancel | order-wz | order-invoice | order-advance
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "sales:read");
  if (!guard.ok) return guard.response;
  try {
    if (params.get("format") === "html" && params.get("offerId")) {
      const html = await offerHtml(
        pool,
        organizationId as string,
        params.get("offerId") as string,
      );
      return new NextResponse(html, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    const data = await getSales(pool, organizationId as string);
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof SalesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field] ? (body[field] as string) : null;
const optNum = (body: Record<string, unknown>, field: string): number | null =>
  typeof body[field] === "number" && Number.isFinite(body[field] as number)
    ? (body[field] as number)
    : null;

function offerInput(body: Record<string, unknown>): OfferInput {
  return {
    counterpartyId: optStr(body, "counterpartyId"),
    opportunityId: optStr(body, "opportunityId"),
    buyerName: str(body, "buyerName") || undefined,
    buyerNip: optStr(body, "buyerNip"),
    buyerAddressLine1: optStr(body, "buyerAddressLine1"),
    buyerAddressLine2: optStr(body, "buyerAddressLine2"),
    buyerEmail: optStr(body, "buyerEmail"),
    currency: str(body, "currency") || "PLN",
    validUntil: optStr(body, "validUntil"),
    paymentTermsDays: optNum(body, "paymentTermsDays"),
    paymentTerms: optStr(body, "paymentTerms"),
    deliveryTerms: optStr(body, "deliveryTerms"),
    overallDiscountBps: optNum(body, "overallDiscountBps") ?? 0,
    exemptionBasis: optStr(body, "exemptionBasis"),
    note: optStr(body, "note"),
    lines: (Array.isArray(body.lines) ? body.lines : []) as SalesLineInput[],
  };
}

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "sales:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  const offerId = str(body, "offerId");
  const orderId = str(body, "orderId");
  try {
    switch (body.action) {
      case "settings": {
        const settings = await updateSalesSettings(pool, organizationId, actorUserId, {
          minMarginBps: optNum(body, "minMarginBps") ?? undefined,
          marginMode: body.marginMode === "block" ? "block" : "warn",
          offerValidityDays: optNum(body, "offerValidityDays") ?? undefined,
          reminderDaysBefore: optNum(body, "reminderDaysBefore") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ settings }));
      }
      case "price-list": {
        const priceList = await createPriceList(pool, organizationId, actorUserId, {
          name: str(body, "name"),
          segment: optStr(body, "segment"),
          currency: str(body, "currency") || "PLN",
        });
        return NextResponse.json(await localizePayload({ priceList }), { status: 201 });
      }
      case "price-item": {
        const item = await addPriceListItem(pool, organizationId, {
          priceListId: str(body, "priceListId"),
          productId: str(body, "productId"),
          unitNetMinor: optNum(body, "unitNetMinor") ?? -1,
          minQuantityMilli: optNum(body, "minQuantityMilli") ?? 0,
          validFrom: optStr(body, "validFrom"),
          validTo: optStr(body, "validTo"),
        });
        return NextResponse.json(await localizePayload({ item }), { status: 201 });
      }
      case "offer-create": {
        const offer = await createOffer(pool, organizationId, actorUserId, offerInput(body));
        return NextResponse.json(await localizePayload({ offer }), { status: 201 });
      }
      case "offer-update": {
        const offer = await updateOffer(pool, organizationId, actorUserId, offerId, offerInput(body));
        return NextResponse.json(await localizePayload({ offer }));
      }
      case "offer-clone": {
        const offer = await cloneOffer(pool, organizationId, actorUserId, offerId);
        return NextResponse.json(await localizePayload({ offer }), { status: 201 });
      }
      case "offer-send": {
        const result = await sendOffer(pool, organizationId, actorUserId, offerId, {
          recipientEmail: optStr(body, "recipientEmail"),
          baseUrl: appBaseUrl(request),
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "offer-remind": {
        const result = await remindExpiringOffers(pool, organizationId, actorUserId, {
          baseUrl: appBaseUrl(request),
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "offer-convert": {
        const result = await convertOfferToOrder(pool, organizationId, actorUserId, offerId, {
          expectedDeliveryDate: optStr(body, "expectedDeliveryDate"),
          reserve: body.reserve === true,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "order-create": {
        const result = await createSalesOrder(pool, organizationId, actorUserId, {
          ...offerInput(body),
          expectedDeliveryDate: optStr(body, "expectedDeliveryDate"),
          reserve: body.reserve === true,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "order-reserve": {
        const result = await reserveOrder(pool, organizationId, actorUserId, orderId, {
          warehouseId: optStr(body, "warehouseId"),
          allowPartial: body.allowPartial === true,
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "order-release": {
        const result = await releaseReservations(pool, organizationId, orderId);
        return NextResponse.json(await localizePayload({ result }));
      }
      case "order-cancel": {
        const order = await cancelSalesOrder(pool, organizationId, actorUserId, orderId);
        return NextResponse.json(await localizePayload({ order }));
      }
      case "order-wz": {
        const result = await fulfillOrderWz(pool, organizationId, actorUserId, orderId, {
          lines: (Array.isArray(body.lines) ? body.lines : []) as never[],
          warehouseId: optStr(body, "warehouseId"),
          occurredOn: optStr(body, "occurredOn"),
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "order-invoice": {
        const result = await invoiceOrder(pool, organizationId, actorUserId, orderId, {
          lines: (Array.isArray(body.lines) ? body.lines : []) as never[],
          issueDate: optStr(body, "issueDate"),
          saleDate: optStr(body, "saleDate"),
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      case "order-advance": {
        const result = await advanceForOrder(pool, organizationId, actorUserId, orderId, {
          advanceGrossMinor: optNum(body, "advanceGrossMinor") ?? 0,
          issueDate: optStr(body, "issueDate") ?? undefined,
          receivedDate: optStr(body, "receivedDate") ?? undefined,
        });
        return NextResponse.json(await localizePayload({ result }), { status: 201 });
      }
      default:
        return await jsonError(400, "Nieznana akcja sprzedaży.");
    }
  } catch (error) {
    if (error instanceof SalesError) {
      return await jsonError(error.status, error.message);
    }
    if (error instanceof InvoiceError) {
      return await jsonError(error.status, error.message);
    }
    if (error instanceof InventoryError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
