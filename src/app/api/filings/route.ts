import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";
import {
  MALY_ZUS_SOURCE,
  ULGA_NA_START_SOURCE,
  WAKACJE_SOURCE,
  assessMalyZusPlus,
  assessUlgaNaStart,
  assessWakacjeSkladkowe,
  type MalyZusPlusInput,
  type UlgaNaStartInput,
  type WakacjeInput,
} from "@/domain/filings/zus-reliefs";

/**
 * FILINGS P1 — minimalne podpięcie API generatorów z pakietu P1
 * (src/domain/filings). Wystawia wyłącznie czyste kalkulatory uprawnień
 * do ulg ZUS: deterministyczne funkcje domenowe, których wynik zależy
 * tylko od danych wejściowych wywołania — bez zapisu do bazy i bez
 * składania czegokolwiek do urzędu (żaden urząd nie udostępnia API
 * składania programom księgowym; patrz docs/FILINGS_P1.md).
 *
 * GET  ?organizationId=  katalog dostępnych kalkulatorów ze źródłami prawa
 * POST { organizationId, action, input }
 *   action: "wakacje-skladkowe" | "ulga-na-start" | "maly-zus-plus"
 *   input:  kształt odpowiedniego interfejsu z zus-reliefs.ts
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "tax:read");
  if (!guard.ok) return guard.response;
  return NextResponse.json(
    await localizePayload({
      generators: [
        { action: "wakacje-skladkowe", source: WAKACJE_SOURCE },
        { action: "ulga-na-start", source: ULGA_NA_START_SOURCE },
        { action: "maly-zus-plus", source: MALY_ZUS_SOURCE },
      ],
    }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "tax:manage");
  if (!guard.ok) return guard.response;
  const input = body.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return await jsonError(422, "Brak obiektu danych wejściowych kalkulatora (input).");
  }
  try {
    switch (body.action) {
      case "wakacje-skladkowe":
        return NextResponse.json(
          await localizePayload(assessWakacjeSkladkowe(input as WakacjeInput)),
        );
      case "ulga-na-start":
        return NextResponse.json(
          await localizePayload(assessUlgaNaStart(input as UlgaNaStartInput)),
        );
      case "maly-zus-plus":
        return NextResponse.json(
          await localizePayload(assessMalyZusPlus(input as MalyZusPlusInput)),
        );
      default:
        return await jsonError(
          422,
          "Nieznana akcja. Dozwolone: wakacje-skladkowe, ulga-na-start, maly-zus-plus.",
        );
    }
  } catch (error) {
    return await jsonError(
      422,
      error instanceof Error ? error.message : "Nieprawidłowe dane wejściowe kalkulatora.",
    );
  }
});
