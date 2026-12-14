import { NextResponse } from "next/server";
import { isPlatformAdmin } from "@/domain/scheduler";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { checkReadiness } from "@/server/health";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { raiseAlert } from "@/server/monitoring/service";
import { runJobNow, schedulerStatus } from "@/server/scheduler/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Platform operations (P0-12): scheduler status, job history, alerts
 * and monitoring configuration for platform admins only. Admins are an
 * explicit env allowlist (PLATFORM_ADMIN_EMAILS); without it nobody —
 * including organization owners — sees platform state.
 */
async function requirePlatformAdmin(): Promise<
  | { error: NextResponse }
  | {
      pool: NonNullable<ReturnType<typeof getPool>>;
      user: NonNullable<Awaited<ReturnType<typeof currentUser>>>;
    }
> {
  const pool = getPool();
  if (!pool) return { error: await databaseNotConfigured() };
  const user = await currentUser(pool);
  if (!user) return { error: await jsonError(401, "Wymagane zalogowanie.") };
  if (!isPlatformAdmin(user.email, process.env.PLATFORM_ADMIN_EMAILS)) {
    return {
      error: await jsonError(
        403,
        "Brak uprawnień administratora platformy (PLATFORM_ADMIN_EMAILS).",
      ),
    };
  }
  return { pool, user };
}

export const GET = withApiErrors(async function GET() {
  const guard = await requirePlatformAdmin();
  if ("error" in guard) return guard.error;
  const [status, health] = await Promise.all([
    schedulerStatus(guard.pool),
    checkReadiness(guard.pool),
  ]);
  return NextResponse.json(await localizePayload({ ...status, health }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await requirePlatformAdmin();
  if ("error" in guard) return guard.error;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  if (body.action === "test-alert") {
    const result = await raiseAlert(guard.pool, {
      kind: "test",
      dedupeKey: "test",
      title: "Alert testowy SALDO",
      detail:
        "Ręcznie wywołany alert testowy z /settings/system. Jeśli go widzisz, kanał alertów działa.",
      severity: "warning",
    });
    return NextResponse.json(await localizePayload({ ok: true, alert: result }));
  }
  if (body.action === "run-job" && typeof body.jobId === "string") {
    try {
      const outcome = await runJobNow(guard.pool, body.jobId);
      return NextResponse.json(await localizePayload({ ok: outcome.action !== "failed", outcome }));
    } catch (error) {
      return await jsonError(
        400,
        error instanceof Error ? error.message : "Nieznane zadanie.",
      );
    }
  }
  return await jsonError(400, "Nieznana akcja (dozwolone: run-job, test-alert).");
});
