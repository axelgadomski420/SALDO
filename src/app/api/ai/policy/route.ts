import { NextResponse } from "next/server";
import { isPlatformAdmin } from "@/domain/scheduler";
import { withApiErrors } from "@/server/apiErrors";
import {
  listModelPolicyApprovals,
  recordModelPolicyApproval,
  revokeModelPolicyApproval,
} from "@/server/ai/service";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";

/**
 * Operator decision registry for AI data policy (audit F-02).
 * Platform admins record per-model DPA/ZDR approvals
 * (provider:model + sensitivity class); there is no provider-wide
 * approval. Revocation keeps the decision history.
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
  const approvals = await listModelPolicyApprovals(guard.pool, true);
  return NextResponse.json(await localizePayload({ approvals }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await requirePlatformAdmin();
  if ("error" in guard) return guard.error;
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const approval = await recordModelPolicyApproval(guard.pool, {
    provider: typeof body.provider === "string" ? body.provider : "",
    modelId: typeof body.modelId === "string" ? body.modelId : "",
    sensitivity: typeof body.sensitivity === "string" ? body.sensitivity : "",
    dpaReference:
      typeof body.dpaReference === "string" ? body.dpaReference : "",
    zeroDataRetention: body.zeroDataRetention === true,
    approvedByUserId: guard.user.id,
    approvedByLabel: guard.user.email,
  });
  return NextResponse.json(await localizePayload({ approval }), {
    status: 201,
  });
});

export const DELETE = withApiErrors(async function DELETE(request: Request) {
  const guard = await requirePlatformAdmin();
  if ("error" in guard) return guard.error;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return await jsonError(400, "Brak identyfikatora decyzji.");
  const revoked = await revokeModelPolicyApproval(
    guard.pool,
    id,
    guard.user.email,
  );
  if (!revoked) {
    return await jsonError(404, "Nie znaleziono aktywnej decyzji.");
  }
  return NextResponse.json(await localizePayload({ ok: true }));
});
