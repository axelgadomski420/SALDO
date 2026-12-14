import { NextResponse } from "next/server";
import { UNVERIFIED_WARNING } from "@/domain/ai";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { providerConfigs } from "@/server/ai/providers";
import { aiStatus, catalogMemorySnapshot } from "@/server/ai/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * AI Router status. Without organizationId it reports only server-side
 * provider configuration (no tenant data); with one it requires
 * membership and adds catalog, budget and month usage.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  if (!organizationId) {
    return NextResponse.json(await localizePayload({
      providers: providerConfigs().map((config) => ({
        id: config.id,
        label: config.label,
        configured: config.configured,
        dataPolicyApproved: config.dataPolicyApproved,
        configuredModels: config.configuredModels.length,
        legacyProviderApprovalIgnored: config.legacyProviderApprovalIgnored,
        envHint: config.envHint,
      })),
      policy: {
        approvedModels: [
          ...(providerConfigs()[0]?.modelPolicy.entries() ?? []),
        ].map(([key, sensitivities]) => {
          const colon = key.indexOf(":");
          return {
            provider: key.slice(0, colon),
            modelId: key.slice(colon + 1),
            sensitivities,
          };
        }),
        legacyProviderApprovalIgnored: providerConfigs().some(
          (config) => config.legacyProviderApprovalIgnored,
        ),
      },
      catalog: catalogMemorySnapshot(),
      warning: UNVERIFIED_WARNING,
    }));
  }
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const guard = await guardOrganization(pool, organizationId, "ai:use");
  if (!guard.ok) return guard.response;
  return NextResponse.json(await localizePayload(await aiStatus(pool, organizationId)));
});
