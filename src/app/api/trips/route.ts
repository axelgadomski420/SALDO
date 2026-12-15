import { NextResponse } from "next/server";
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
  addTripCost,
  createTrip,
  listTrips,
  settleTripById,
} from "@/server/vehicles/service";

/**
 * Delegacje (podróże służbowe).
 * GET  /api/trips?organizationId=  lista delegacji z rozliczeniami
 * POST actions: create-trip | add-cost | settle
 *
 * Delegacja powstaje jako sprawa (cases) z terminem rozliczenia
 * typowanym jako WEWNĘTRZNY. Diety i ryczałty liczy wyłącznie silnik
 * reguł (src/domain/vehicles.ts, PERDIEM-2023.1); kraj spoza tabeli
 * stawek = jawny brak rozliczenia, nie zgadywanie.
 */

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "vehicles:read");
  if (!guard.ok) return guard.response;
  const trips = await listTrips(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ trips }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane JSON.");
  const action = typeof body.action === "string" ? body.action : "";
  const guard = await guardOrganization(pool, body.organizationId, "vehicles:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const userId = guard.user.id;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const int = (v: unknown) => {
    const n = num(v);
    return n == null ? 0 : Math.floor(n);
  };
  try {
    if (action === "create-trip") {
      const created = await createTrip(pool, {
        organizationId, userId,
        employeeId: str(body.employeeId) || null,
        travelerLabel: str(body.travelerLabel),
        purpose: str(body.purpose),
        destination: str(body.destination),
        countryCode: str(body.countryCode) || "PL",
        transport: str(body.transport) || "car",
        vehicleId: str(body.vehicleId) || null,
        startsAt: str(body.startsAt),
        endsAt: str(body.endsAt),
        advanceMinor: int(body.advanceMinor),
        advanceCurrency: str(body.advanceCurrency) || "PLN",
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "add-cost") {
      const created = await addTripCost(pool, {
        organizationId, userId,
        tripId: str(body.tripId),
        costKind: str(body.costKind) || "other",
        costDate: str(body.costDate),
        amountMinor: int(body.amountMinor),
        currency: str(body.currency) || "PLN",
        documentId: str(body.documentId) || null,
        note: str(body.note) || null,
      });
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (action === "settle") {
      const settlement = await settleTripById(pool, {
        organizationId, userId,
        tripId: str(body.tripId),
        meals: {
          breakfasts: int(body.breakfasts),
          lunches: int(body.lunches),
          dinners: int(body.dinners),
        },
        nightsWithoutBill: int(body.nightsWithoutBill),
        includeLocalTransport: body.includeLocalTransport === true,
        fxRateMillionths: num(body.fxRateMillionths),
      });
      return NextResponse.json(await localizePayload({ settlement }));
    }
    return await jsonError(400, "Nieznana akcja modułu delegacji.");
  } catch (error) {
    if (error instanceof VehiclesError) return await jsonError(error.status, error.message);
    throw error;
  }
});
