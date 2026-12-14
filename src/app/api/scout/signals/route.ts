import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  listCachedFxRates,
  scoutExternalSources,
} from "@/server/scout-legal/service";
import { loadTwinBundle } from "@/server/twin/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SCOUT signals from internal data plus cached NBP rates, with the
 * external-source registry (official sources only, explicit status).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get(
    "organizationId",
  );
  const guard = await guardOrganization(pool, organizationId, "twin:read");
  if (!guard.ok) return guard.response;
  const bundle = await loadTwinBundle(pool, organizationId as string);
  const [fxRates, sources] = await Promise.all([
    listCachedFxRates(pool),
    scoutExternalSources(pool),
  ]);
  return NextResponse.json(await localizePayload({
    asOf: bundle.twin.asOf,
    signals: bundle.extras.scout?.signals ?? [],
    fxRates,
    sources,
  }));
});
