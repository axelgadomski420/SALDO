import { NextResponse } from "next/server";
import { requireUser } from "@/server/auth/http";
import { getPrivacyOverview } from "@/server/privacy/service";

/** Privacy overview: consents, exports, deletions, subprocessors, retention. */
export async function GET(request: Request) {
  const context = await requireUser();
  if (!context.ok) return context.response;
  const organizationId =
    new URL(request.url).searchParams.get("organizationId");
  if (organizationId) {
    const { rows } = await context.pool.query(
      "select role from memberships where organization_id = $1 and user_id = $2",
      [organizationId, context.user.id],
    );
    if (!rows[0]) {
      return NextResponse.json(
        { error: "Nie znaleziono organizacji." },
        { status: 404 },
      );
    }
  }
  const overview = await getPrivacyOverview(
    context.pool,
    context.user.id,
    organizationId,
  );
  return NextResponse.json({ privacy: overview });
}
