import { NextResponse } from "next/server";
import { VOIVODESHIPS } from "@/domain/grants";
import { localizePayload } from "@/server/http";
import { ngoErrorResponse, ngoGuard, readJsonBody } from "@/server/ngo/guard";
import { GrantsError, orgGrantProfile } from "@/server/grants/service";
import { withApiErrors } from "@/server/apiErrors";

/** Grant preferences used by deterministic matching: region + industries. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  try {
    const profile = await orgGrantProfile(guard.pool, guard.organizationId);
    return NextResponse.json(await localizePayload({
      profile,
      voivodeships: VOIVODESHIPS,
    }));
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});

export const PUT = withApiErrors(async function PUT(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json(
      await localizePayload({ error: "Nieprawidłowe dane JSON." }),
      { status: 400 },
    );
  }
  const region = typeof body.region === "string" && body.region
    ? body.region
    : null;
  if (region !== null && !VOIVODESHIPS.includes(region)) {
    return NextResponse.json(
      await localizePayload({ error: "Nieznane województwo." }),
      { status: 422 },
    );
  }
  const industries = Array.isArray(body.industries)
    ? body.industries.filter((v): v is string => typeof v === "string").slice(0, 20)
    : [];
  await guard.pool.query(
    `insert into grant_preferences (organization_id, region, industries, updated_by)
     values ($1,$2,$3,$4)
     on conflict (organization_id) do update
       set region = excluded.region, industries = excluded.industries,
           updated_by = excluded.updated_by, updated_at = now()`,
    [guard.organizationId, region, JSON.stringify(industries), guard.userId],
  );
  return NextResponse.json(await localizePayload({ saved: true }));
});
