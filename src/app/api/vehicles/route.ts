import { NextResponse } from "next/server";
import { FOREIGN_PERDIEM_TABLE } from "@/domain/vehicles";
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
  VehiclesError,
  addMileageEntry,
  assignCost,
  consumptionForVehicle,
  createRouteTemplate,
  createVehicle,
  decideCostAssignment,
  deductionForCost,
  importFuelCardCsv,
  listEmployees,
  listFuelCardTransactions,
  listMileage,
  listPurchaseCosts,
  listRouteTemplates,
  listVehicleCosts,
  listVehicles,
  mileageMonthlySummary,
  proposeCostPosting,
} from "@/server/vehicles/service";

/**
 * Pojazdy, paliwo i kilometrówka.
 * GET  /api/vehicles?organizationId=  pojazdy, koszty, propozycje
 *      przypisań faktur, transakcje kart, kilometrówka, szablony tras,
 *      pracownicy.
 * POST actions: create-vehicle | assign-cost | decide-assignment |
 *      propose-posting | deduction (odczyt) | import-fuel-card |
 *      add-mileage | create-template | monthly-summary (odczyt) |
 *      consumption (odczyt)
 *
 * Obliczenia podatkowe liczy wyłącznie silnik reguł
 * (src/domain/vehicles.ts). Przypisanie faktury do pojazdu jest
 * propozycją — zatwierdza człowiek; dekretacja kosztu jest
 * propozycją — zatwierdza człowiek w silniku dekretacji.
 */

const READ_ACTIONS = new Set(["deduction", "monthly-summary", "consumption"]);

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "vehicles:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const vehicles = await listVehicles(pool, orgId);
  const [costs, purchaseCosts, fuelCard, mileage, templates, employees] =
    await Promise.all([
      listVehicleCosts(pool, orgId),
      listPurchaseCosts(pool, orgId, vehicles),
      listFuelCardTransactions(pool, orgId),
      listMileage(pool, orgId),
      listRouteTemplates(pool, orgId),
      listEmployees(pool, orgId),
    ]);
  return NextResponse.json(
    await localizePayload({
      vehicles,
      costs,
      purchaseCosts,
      fuelCardTransactions: fuelCard,
      mileage,
      templates,
      employees,
      foreignPerDiemTable: FOREIGN_PERDIEM_TABLE,
    }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane JSON.");
  const action = typeof body.action === "string" ? body.action : "";
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    READ_ACTIONS.has(action) ? "vehicles:read" : "vehicles:manage",
  );
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const userId = guard.user.id;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  try {
    if (action === "create-vehicle") {
      const created = await createVehicle(pool, {
        organizationId, userId,
        registrationNumber: str(body.registrationNumber),
        make: str(body.make) || null,
        model: str(body.model) || null,
        vehicleKind: str(body.vehicleKind) || "passenger_car",
        engineCapacityCm3: num(body.engineCapacityCm3),
        ownership: str(body.ownership) || "owned",
        usageMode: str(body.usageMode) || "mixed",
        vat26Filed: body.vat26Filed === true,
        vat26FiledOn: str(body.vat26FiledOn) || null,
        mileageLogKept: body.mileageLogKept === true,
        fuelNormL100km: num(body.fuelNormL100km),
        assignedEmployeeId: str(body.assignedEmployeeId) || null,
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "assign-cost") {
      const created = await assignCost(pool, {
        organizationId, userId,
        vehicleId: str(body.vehicleId),
        documentId: str(body.documentId),
        costKind: str(body.costKind) || "fuel",
        liters: num(body.liters),
        basis: str(body.basis) || null,
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "decide-assignment") {
      const decision = body.decision === "rejected" ? "rejected" : "confirmed";
      const result = await decideCostAssignment(pool, {
        organizationId, userId, costId: str(body.costId), decision,
      });
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "deduction") {
      const deduction = await deductionForCost(pool, organizationId, str(body.costId));
      return NextResponse.json(await localizePayload({ deduction }));
    }
    if (action === "propose-posting") {
      const result = await proposeCostPosting(pool, {
        organizationId, userId, costId: str(body.costId),
      });
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "import-fuel-card") {
      const result = await importFuelCardCsv(pool, {
        organizationId, userId,
        csv: str(body.csv),
        cardLabel: str(body.cardLabel) || "karta paliwowa",
      });
      return NextResponse.json(await localizePayload(result));
    }
    if (action === "add-mileage") {
      const created = await addMileageEntry(pool, {
        organizationId, userId,
        vehicleId: str(body.vehicleId),
        employeeId: str(body.employeeId) || null,
        entryDate: str(body.entryDate),
        routeFrom: str(body.routeFrom),
        routeTo: str(body.routeTo),
        purpose: str(body.purpose),
        km: num(body.km) ?? 0,
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "create-template") {
      const created = await createRouteTemplate(pool, {
        organizationId, userId,
        label: str(body.label),
        vehicleId: str(body.vehicleId) || null,
        routeFrom: str(body.routeFrom),
        routeTo: str(body.routeTo),
        purpose: str(body.purpose),
        km: num(body.km) ?? 0,
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "monthly-summary") {
      const summary = await mileageMonthlySummary(
        pool, organizationId, str(body.vehicleId), str(body.period),
      );
      return NextResponse.json(await localizePayload(summary));
    }
    if (action === "consumption") {
      const consumption = await consumptionForVehicle(pool, organizationId, str(body.vehicleId));
      return NextResponse.json(await localizePayload({ consumption }));
    }
    return await jsonError(400, "Nieznana akcja modułu pojazdów.");
  } catch (error) {
    if (error instanceof VehiclesError) return await jsonError(error.status, error.message);
    throw error;
  }
});
