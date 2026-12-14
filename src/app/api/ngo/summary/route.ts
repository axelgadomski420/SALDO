import { NextResponse } from "next/server";
import { ngoErrorResponse, ngoGuard } from "@/server/ngo/guard";
import { ngoSummary } from "@/server/ngo/service";
import { loadTwinBundle } from "@/server/twin/service";
import { localizePayload } from "@/server/http";

/** SALDO FOUNDATION overview: Grant Firewall, projects, donations, deadlines. */
export async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  try {
    const bundle = await loadTwinBundle(guard.pool, guard.organizationId);
    const summary = await ngoSummary(
      guard.pool,
      guard.organizationId,
      bundle.twin.cash.totalMinor,
    );
    return NextResponse.json(await localizePayload({
      ...summary,
      cash: bundle.twin.cash,
      health: bundle.twin.health,
    }));
  } catch (error) {
    return await ngoErrorResponse(error);
  }
}
