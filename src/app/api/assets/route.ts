import { NextResponse } from "next/server";
import { KST_RATES, type DepreciationMethod } from "@/domain/fixedAssets";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  addAssetEvent,
  assetsCsv,
  completeInventory,
  createAsset,
  createAssetFromPurchase,
  disposeAsset,
  getAsset,
  inventoryItems,
  listAssets,
  listInventories,
  markInventoryItem,
  runDepreciation,
  startInventory,
} from "@/server/assets/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Fixed assets register.
 * GET /api/assets?organizationId=            list + KŚT seed + inventories
 * GET /api/assets?organizationId=&assetId=   one asset with schedules
 * GET /api/assets?organizationId=&format=csv register export
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "assets:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const assetId = params.get("assetId");
  if (assetId) {
    const asset = await getAsset(pool, orgId, assetId);
    if (!asset) return await jsonError(404, "Nie znaleziono środka trwałego.");
    return NextResponse.json(await localizePayload({ asset }));
  }
  const inventoryId = params.get("inventoryId");
  if (inventoryId) {
    const items = await inventoryItems(pool, orgId, inventoryId);
    return NextResponse.json(await localizePayload({ items }));
  }
  const assets = await listAssets(pool, orgId);
  if (params.get("format") === "csv") {
    return new Response(assetsCsv(assets), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="ewidencja-srodkow-trwalych.csv"',
      },
    });
  }
  const inventories = await listInventories(pool, orgId);
  return NextResponse.json(
    await localizePayload({ assets, inventories, kstRates: KST_RATES }),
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

/**
 * Fixed-asset actions: create | create-from-purchase | improvement |
 * suspension | dispose | liquidate | run-depreciation |
 * inventory-start | inventory-mark | inventory-complete.
 * Booking stays a proposal (human or post-proposal mandate).
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "assets:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "create":
      case "create-from-purchase": {
        const common = {
          organizationId,
          actorUserId,
          name: str(body, "name"),
          assetKind: str(body, "assetKind") || "fixed-asset",
          kstSymbol: str(body, "kstSymbol"),
          commissionedDate: str(body, "commissionedDate"),
          acquisitionDate: optStr(body, "acquisitionDate"),
          location: optStr(body, "location"),
          responsiblePerson: optStr(body, "responsiblePerson"),
          factoryNew: body.factoryNew === true,
          passengerCar: body.passengerCar === true,
          smallTaxpayerOrStarting: body.smallTaxpayerOrStarting === true,
          taxMethod: (str(body, "taxMethod") || "linear") as DepreciationMethod,
          taxRateBps: num(body, "taxRateBps"),
          taxCoefficientX100: optNum(body, "taxCoefficientX100") ?? 200,
          taxPeriodMonths: optNum(body, "taxPeriodMonths"),
          rateJustification: optStr(body, "rateJustification"),
          bookMethod: (str(body, "bookMethod") ||
            str(body, "taxMethod") ||
            "linear") as DepreciationMethod,
          bookRateBps: optNum(body, "bookRateBps") ?? num(body, "taxRateBps"),
          bookPeriodMonths: optNum(body, "bookPeriodMonths"),
          bookResidualMinor: num(body, "bookResidualMinor"),
        };
        const asset =
          body.action === "create-from-purchase"
            ? await createAssetFromPurchase(pool, {
                ...common,
                documentId: str(body, "documentId"),
                initialValueMinor: optNum(body, "initialValueMinor") ?? undefined,
              })
            : await createAsset(pool, {
                ...common,
                initialValueMinor: num(body, "initialValueMinor"),
                sourceDocumentId: optStr(body, "sourceDocumentId"),
              });
        return NextResponse.json(await localizePayload({ asset }), { status: 201 });
      }
      case "improvement":
      case "suspension": {
        await addAssetEvent(pool, {
          organizationId,
          actorUserId,
          assetId: str(body, "assetId"),
          kind: body.action,
          date: str(body, "date"),
          amountMinor: optNum(body, "amountMinor") ?? undefined,
          untilPeriod: optStr(body, "untilPeriod"),
          description: optStr(body, "description"),
        });
        const asset = await getAsset(pool, organizationId, str(body, "assetId"));
        return NextResponse.json(await localizePayload({ asset }));
      }
      case "dispose":
      case "liquidate": {
        const result = await disposeAsset(pool, {
          organizationId,
          actorUserId,
          assetId: str(body, "assetId"),
          kind: body.action === "dispose" ? "disposal" : "liquidation",
          date: str(body, "date"),
          proceedsMinor: num(body, "proceedsMinor"),
          description: optStr(body, "description"),
        });
        const asset = await getAsset(pool, organizationId, str(body, "assetId"));
        return NextResponse.json(await localizePayload({ asset, ...result }));
      }
      case "run-depreciation": {
        const period = str(body, "period") || new Date().toISOString().slice(0, 7);
        if (!/^\d{4}-\d{2}$/.test(period)) {
          return await jsonError(400, "Okres musi mieć format RRRR-MM.");
        }
        const run = await runDepreciation(pool, organizationId, period, actorUserId);
        return NextResponse.json(await localizePayload({ run }));
      }
      case "inventory-start": {
        const inventoryId = await startInventory(
          pool,
          organizationId,
          actorUserId,
          str(body, "date") || new Date().toISOString().slice(0, 10),
        );
        return NextResponse.json(
          await localizePayload({ inventoryId }),
          { status: 201 },
        );
      }
      case "inventory-mark": {
        const ok = await markInventoryItem(
          pool,
          organizationId,
          str(body, "inventoryId"),
          str(body, "itemId"),
          str(body, "state"),
          optStr(body, "note"),
        );
        if (!ok) return await jsonError(404, "Nie znaleziono pozycji inwentaryzacji.");
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      case "inventory-complete": {
        const result = await completeInventory(
          pool,
          organizationId,
          actorUserId,
          str(body, "inventoryId"),
        );
        return NextResponse.json(await localizePayload({ ...result }));
      }
      default:
        return await jsonError(400, "Nieznana akcja środków trwałych.");
    }
  } catch (error) {
    return await jsonError(
      422,
      error instanceof Error ? error.message : "Operacja nie powiodła się.",
    );
  }
});
