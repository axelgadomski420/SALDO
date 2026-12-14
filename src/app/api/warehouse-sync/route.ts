import { NextResponse } from "next/server";
import { STOCK_SOURCES, WAREHOUSE_IMPORT_PRESETS } from "@/domain/warehouseSync";
import { withApiErrors } from "@/server/apiErrors";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  WarehouseSyncError,
  applyWarehouseImport,
  getBaseConnection,
  listImportBatches,
  listStockConflicts,
  listSyncRuns,
  resolveStockConflict,
  saveBaseConnection,
  syncBaseInvoices,
  syncBaseOrders,
  syncBaseStock,
  validateWarehouseImport,
} from "@/server/warehouse/service";

/**
 * Base (BaseLinker) sync + warehouse file import.
 * GET  /api/warehouse-sync?organizationId=  connection, conflicts,
 *      import batches, sync runs
 * POST actions: connection-save | sync-orders | sync-invoices |
 *      sync-stock | conflict-resolve | import-validate (multipart) |
 *      import-apply
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "inventory:read");
  if (!guard.ok) return guard.response;
  const [connection, conflicts, batches, runs] = await Promise.all([
    getBaseConnection(pool, organizationId as string),
    listStockConflicts(pool, organizationId as string),
    listImportBatches(pool, organizationId as string),
    listSyncRuns(pool, organizationId as string),
  ]);
  return NextResponse.json(
    await localizePayload({ connection, conflicts, batches, runs }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const organizationId = form.get("organizationId");
    const guard = await guardOrganization(pool, organizationId, "inventory:manage");
    if (!guard.ok) return guard.response;
    const file = form.get("file");
    const preset = String(form.get("preset") ?? "generic");
    if (!(file instanceof File)) return await jsonError(400, "Brak pliku importu.");
    if (!(WAREHOUSE_IMPORT_PRESETS as readonly string[]).includes(preset)) {
      return await jsonError(400, "Nieznany preset mapowania kolumn.");
    }
    try {
      const { batch, preview } = await validateWarehouseImport(pool, {
        organizationId: organizationId as string,
        actorUserId: guard.user.id,
        preset: preset as (typeof WAREHOUSE_IMPORT_PRESETS)[number],
        fileName: file.name,
        content: Buffer.from(await file.arrayBuffer()),
      });
      return NextResponse.json(
        await localizePayload({ batch, previewRows: preview.rows, previewErrors: preview.errors }),
      );
    } catch (error) {
      if (error instanceof WarehouseSyncError) {
        return await jsonError(error.status, error.message);
      }
      throw error;
    }
  }

  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  const organizationId = body.organizationId;
  const guard = await guardOrganization(pool, organizationId, "inventory:manage");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const actor = guard.user.id;
  try {
    switch (body.action) {
      case "connection-save": {
        const stockSource =
          typeof body.stockSource === "string" &&
          (STOCK_SOURCES as readonly string[]).includes(body.stockSource)
            ? (body.stockSource as (typeof STOCK_SOURCES)[number])
            : undefined;
        const connection = await saveBaseConnection(pool, {
          organizationId: orgId,
          actorUserId: actor,
          token: typeof body.token === "string" ? body.token : undefined,
          inventoryId:
            typeof body.inventoryId === "number" ? body.inventoryId : null,
          stockSource,
        });
        return NextResponse.json(await localizePayload({ connection }));
      }
      case "sync-orders":
        return NextResponse.json(
          await localizePayload({ summary: await syncBaseOrders(pool, orgId, actor) }),
        );
      case "sync-invoices":
        return NextResponse.json(
          await localizePayload({ summary: await syncBaseInvoices(pool, orgId, actor) }),
        );
      case "sync-stock":
        return NextResponse.json(
          await localizePayload({ summary: await syncBaseStock(pool, orgId, actor) }),
        );
      case "conflict-resolve": {
        if (typeof body.conflictId !== "string") {
          return await jsonError(400, "Brak identyfikatora konfliktu.");
        }
        if (body.resolution !== "saldo" && body.resolution !== "base") {
          return await jsonError(400, "Rozstrzygnięcie musi wskazywać SALDO albo Base.");
        }
        await resolveStockConflict(pool, orgId, actor, body.conflictId, body.resolution);
        return NextResponse.json(
          await localizePayload({ conflicts: await listStockConflicts(pool, orgId) }),
        );
      }
      case "import-apply": {
        if (typeof body.batchId !== "string") {
          return await jsonError(400, "Brak identyfikatora partii importu.");
        }
        const result = await applyWarehouseImport(pool, orgId, actor, body.batchId);
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja.");
    }
  } catch (error) {
    if (error instanceof WarehouseSyncError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
