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
  InventoryError,
  cancelOrder,
  createOrder,
  createProduct,
  createWarehouse,
  getInventorySettings,
  getOrder,
  importProductsCsv,
  inventorySummary,
  issueForInvoice,
  listMovements,
  listOrders,
  listProducts,
  listStock,
  listWarehouses,
  receiveFromPurchase,
  recordMovement,
  transferStock,
  updateInventorySettings,
  updateProduct,
  type MovementType,
} from "@/server/inventory/service";
import {
  InvoiceError,
  createAdvanceInvoice,
  createSettlementInvoice,
  getInvoice,
  invoiceView,
} from "@/server/invoices";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Inventory (magazyn) + sales orders + advance invoices.
 * GET  /api/inventory?organizationId=  products, warehouses, stock,
 *      movements, orders, settings, summary
 * POST actions: product-create | product-update | products-import |
 *      warehouse-create | settings | movement | transfer |
 *      receive-from-purchase | issue-for-invoice | order-create |
 *      order-cancel | advance-create | settlement-create
 * Booking stays a proposal (human or post-proposal mandate); sending
 * ZAL/ROZ to KSeF uses the existing invoice send route (ledger:post).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "inventory:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const orderId = params.get("orderId");
  if (orderId) {
    const order = await getOrder(pool, orgId, orderId);
    if (!order) return await jsonError(404, "Nie znaleziono zamówienia.");
    return NextResponse.json(await localizePayload({ order }));
  }
  const [products, warehouses, stock, movements, orders, settings, summary] =
    await Promise.all([
      listProducts(pool, orgId),
      listWarehouses(pool, orgId),
      listStock(pool, orgId),
      listMovements(pool, orgId),
      listOrders(pool, orgId),
      getInventorySettings(pool, orgId),
      inventorySummary(pool, orgId),
    ]);
  return NextResponse.json(
    await localizePayload({
      products,
      warehouses,
      stock,
      movements,
      orders,
      settings,
      summary,
    }),
  );
});

const num = (body: Record<string, unknown>, field: string): number =>
  typeof body[field] === "number" && Number.isFinite(body[field])
    ? Math.round(body[field] as number)
    : 0;
const optNum = (body: Record<string, unknown>, field: string): number | null =>
  typeof body[field] === "number" && Number.isFinite(body[field])
    ? Math.round(body[field] as number)
    : null;
const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field] ? (body[field] as string) : null;

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "inventory:manage",
  );
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "product-create": {
        const product = await createProduct(pool, {
          organizationId,
          actorUserId,
          product: body.product ?? body,
        });
        return NextResponse.json(await localizePayload({ product }), {
          status: 201,
        });
      }
      case "product-update": {
        const product = await updateProduct(pool, {
          organizationId,
          actorUserId,
          productId: str(body, "productId"),
          product: body.product ?? body,
          active: typeof body.active === "boolean" ? body.active : undefined,
        });
        return NextResponse.json(await localizePayload({ product }));
      }
      case "products-import": {
        const result = await importProductsCsv(pool, {
          organizationId,
          actorUserId,
          csv: str(body, "csv"),
        });
        return NextResponse.json(await localizePayload({ result }));
      }
      case "warehouse-create": {
        const warehouse = await createWarehouse(pool, {
          organizationId,
          actorUserId,
          code: str(body, "code"),
          name: str(body, "name"),
          isDefault: body.isDefault === true,
        });
        return NextResponse.json(await localizePayload({ warehouse }), {
          status: 201,
        });
      }
      case "settings": {
        const settings = await updateInventorySettings(pool, {
          organizationId,
          actorUserId,
          valuationMethod: str(body, "valuationMethod") || "fifo",
          allowNegativeStock: body.allowNegativeStock === true,
          autoIssueOnInvoice: body.autoIssueOnInvoice === true,
        });
        return NextResponse.json(await localizePayload({ settings }));
      }
      case "movement": {
        const result = await recordMovement(pool, {
          organizationId,
          actorUserId,
          movementType: str(body, "movementType") as MovementType,
          warehouseId: optStr(body, "warehouseId"),
          productId: str(body, "productId"),
          occurredOn: str(body, "occurredOn"),
          quantityMilli: num(body, "quantityMilli"),
          unitCostMinor: optNum(body, "unitCostMinor"),
          note: optStr(body, "note"),
        });
        return NextResponse.json(await localizePayload({ result }), {
          status: 201,
        });
      }
      case "transfer": {
        const result = await transferStock(pool, {
          organizationId,
          actorUserId,
          fromWarehouseId: str(body, "fromWarehouseId"),
          toWarehouseId: str(body, "toWarehouseId"),
          productId: str(body, "productId"),
          occurredOn: str(body, "occurredOn"),
          quantityMilli: num(body, "quantityMilli"),
          note: optStr(body, "note"),
        });
        return NextResponse.json(await localizePayload({ result }), {
          status: 201,
        });
      }
      case "receive-from-purchase": {
        const lines = Array.isArray(body.lines)
          ? (body.lines as Record<string, unknown>[]).map((line) => ({
              productId: typeof line.productId === "string" ? line.productId : "",
              quantityMilli:
                typeof line.quantityMilli === "number"
                  ? Math.round(line.quantityMilli)
                  : 0,
              unitCostMinor:
                typeof line.unitCostMinor === "number"
                  ? Math.round(line.unitCostMinor)
                  : 0,
            }))
          : [];
        const result = await receiveFromPurchase(pool, {
          organizationId,
          actorUserId,
          documentId: str(body, "documentId"),
          warehouseId: optStr(body, "warehouseId"),
          occurredOn: str(body, "occurredOn"),
          lines,
        });
        return NextResponse.json(await localizePayload({ result }), {
          status: 201,
        });
      }
      case "issue-for-invoice": {
        const result = await issueForInvoice(pool, {
          organizationId,
          actorUserId,
          invoiceId: str(body, "invoiceId"),
          warehouseId: optStr(body, "warehouseId"),
          occurredOn: optStr(body, "occurredOn"),
        });
        return NextResponse.json(await localizePayload({ result }), {
          status: 201,
        });
      }
      case "order-create": {
        const lines = Array.isArray(body.lines)
          ? (body.lines as Record<string, unknown>[]).map((line) => ({
              name: typeof line.name === "string" ? line.name : "",
              unit: typeof line.unit === "string" && line.unit ? line.unit : null,
              quantityMilli:
                typeof line.quantityMilli === "number"
                  ? Math.round(line.quantityMilli)
                  : 0,
              unitNetMinor:
                typeof line.unitNetMinor === "number"
                  ? Math.round(line.unitNetMinor)
                  : 0,
              vatRate: (typeof line.vatRate === "string"
                ? line.vatRate
                : "23") as "23" | "8" | "5" | "0" | "zw",
              productId:
                typeof line.productId === "string" && line.productId
                  ? line.productId
                  : null,
              gtuCode:
                typeof line.gtuCode === "string" && line.gtuCode
                  ? line.gtuCode
                  : null,
            }))
          : [];
        const order = await createOrder(pool, {
          organizationId,
          actorUserId,
          buyerName: str(body, "buyerName"),
          buyerNip: optStr(body, "buyerNip"),
          buyerAddressLine1: optStr(body, "buyerAddressLine1"),
          buyerAddressLine2: optStr(body, "buyerAddressLine2"),
          currency: str(body, "currency") || "PLN",
          exemptionBasis: optStr(body, "exemptionBasis"),
          note: optStr(body, "note"),
          lines,
        });
        return NextResponse.json(await localizePayload({ order }), {
          status: 201,
        });
      }
      case "order-cancel": {
        const order = await cancelOrder(pool, {
          organizationId,
          actorUserId,
          orderId: str(body, "orderId"),
        });
        return NextResponse.json(await localizePayload({ order }));
      }
      case "advance-create": {
        const row = await createAdvanceInvoice(pool, {
          organizationId,
          actorUserId,
          orderId: str(body, "orderId"),
          issueDate: str(body, "issueDate"),
          receivedDate: str(body, "receivedDate"),
          advanceGrossMinor: num(body, "advanceGrossMinor"),
          paymentDueDate: optStr(body, "paymentDueDate"),
          sellerName: optStr(body, "sellerName"),
          sellerNip: optStr(body, "sellerNip"),
          sellerAddressLine1: optStr(body, "sellerAddressLine1"),
          sellerAddressLine2: optStr(body, "sellerAddressLine2"),
        });
        const found = await getInvoice(pool, organizationId, row.id);
        return NextResponse.json(
          await localizePayload({
            invoice: invoiceView(row, found?.lines ?? []),
          }),
          { status: 201 },
        );
      }
      case "settlement-create": {
        const finalLines = Array.isArray(body.finalLines)
          ? (body.finalLines as Record<string, unknown>[]).map((line) => ({
              name: typeof line.name === "string" ? line.name : "",
              unit: typeof line.unit === "string" && line.unit ? line.unit : null,
              quantityMilli:
                typeof line.quantityMilli === "number"
                  ? Math.round(line.quantityMilli)
                  : 0,
              unitNetMinor:
                typeof line.unitNetMinor === "number"
                  ? Math.round(line.unitNetMinor)
                  : 0,
              vatRate: (typeof line.vatRate === "string"
                ? line.vatRate
                : "23") as "23" | "8" | "5" | "0" | "zw",
              productId:
                typeof line.productId === "string" && line.productId
                  ? line.productId
                  : null,
            }))
          : null;
        const row = await createSettlementInvoice(pool, {
          organizationId,
          actorUserId,
          orderId: str(body, "orderId"),
          issueDate: str(body, "issueDate"),
          saleDate: str(body, "saleDate"),
          paymentDueDate: optStr(body, "paymentDueDate"),
          finalLines,
          sellerName: optStr(body, "sellerName"),
          sellerNip: optStr(body, "sellerNip"),
          sellerAddressLine1: optStr(body, "sellerAddressLine1"),
          sellerAddressLine2: optStr(body, "sellerAddressLine2"),
        });
        const found = await getInvoice(pool, organizationId, row.id);
        return NextResponse.json(
          await localizePayload({
            invoice: invoiceView(row, found?.lines ?? []),
          }),
          { status: 201 },
        );
      }
      default:
        return await jsonError(
          400,
          "Nieznana akcja magazynu. Dostępne: product-create, product-update, products-import, warehouse-create, settings, movement, transfer, receive-from-purchase, issue-for-invoice, order-create, order-cancel, advance-create, settlement-create.",
        );
    }
  } catch (error) {
    if (error instanceof InventoryError || error instanceof InvoiceError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
