import { providerConfigs } from "@/server/ai/providers";
import { authEmailConfigured } from "@/server/auth/email";
import { v1Guard, v1Json } from "@/server/publicApi/http";
import { withApiErrors } from "@/server/apiErrors";

/** GET /api/v1/integrations/status — honest integration states. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await v1Guard(request, "integrations:read");
  if (!guard.ok) return guard.response;
  const orgId = guard.auth.organizationId;
  const [ksef, bank] = await Promise.all([
    guard.pool.query(
      `select status, environment, last_sync_at from ksef_connections
        where organization_id = $1 order by created_at desc limit 1`,
      [orgId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
    guard.pool.query(
      `select status, provider, last_sync_at from bank_connections
        where organization_id = $1 order by created_at desc limit 1`,
      [orgId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
  ]);
  const ksefRow = ksef.rows[0] as Record<string, unknown> | undefined;
  const bankRow = bank.rows[0] as Record<string, unknown> | undefined;
  return v1Json(request, {
    integrations: {
      ksef: ksefRow
        ? { configured: true, status: ksefRow.status, environment: ksefRow.environment, lastSyncAt: ksefRow.last_sync_at }
        : { configured: false, status: "not_configured" },
      bank: bankRow
        ? { configured: true, status: bankRow.status, provider: bankRow.provider, lastSyncAt: bankRow.last_sync_at }
        : { configured: false, status: "not_configured" },
      ai: {
        configured: providerConfigs().some((c) => c.configured),
        providers: providerConfigs().map((c) => ({ id: c.id, configured: c.configured })),
      },
      smtp: { configured: authEmailConfigured() },
      storage: { backend: process.env.STORAGE_BACKEND === "s3" ? "s3" : "local" },
    },
  });
});
