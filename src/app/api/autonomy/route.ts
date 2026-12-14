import { NextResponse } from "next/server";
import { AUTONOMY_ACTIONS, AUTONOMY_ACTION_LABELS } from "@/domain/autonomy";
import { autonomySummary } from "@/server/autonomy/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/** Autonomy state: kill switch, mandates with usage, PCAFE queue, payment packages. */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "autonomy:read");
  if (!guard.ok) return guard.response;
  const summary = await autonomySummary(pool, organizationId as string);
  return NextResponse.json(await localizePayload({
    ...summary,
    role: guard.role,
    actions: AUTONOMY_ACTIONS.map((action) => ({
      action,
      label: AUTONOMY_ACTION_LABELS[action],
    })),
    boundary:
      "SALDO nigdy nie wykonuje przelewów, nie zaciąga kredytów i nie zmienia umów. Autonomia działa wyłącznie w mandacie właściciela z limitami, kontrolą GUARDIAN i jednorazowym tokenem; płatności są przygotowywane jako pakiety do akceptacji człowieka.",
  }));
});
