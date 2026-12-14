import { NextResponse } from "next/server";
import { submissionChannel } from "@/domain/grants";
import { localizePayload } from "@/server/http";
import { ngoErrorResponse, ngoGuard } from "@/server/ngo/guard";
import { GrantsError, recomputeGrantMatches } from "@/server/grants/service";
import { withApiErrors } from "@/server/apiErrors";

/** Monitored calls with deterministic match scores and reasons. */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  const { rows } = await guard.pool.query(
    `select c.id, c.title, c.grantor, c.deadline::text as deadline,
            c.deadline_type, c.status, c.source, c.regulation_url,
            c.submission_url, c.max_amount_minor, c.target_groups,
            c.regions, c.industries,
            m.score, m.eligible, m.reasons, m.days_to_deadline,
            m.computed_at
       from grant_calls c
       left join grant_matches m
         on m.call_id = c.id and m.organization_id = c.organization_id
      where c.organization_id = $1
      order by m.score desc nulls last, c.deadline asc`,
    [guard.organizationId],
  );
  return NextResponse.json(await localizePayload({
    calls: rows,
    submission: submissionChannel(),
  }));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  try {
    const result = await recomputeGrantMatches(
      guard.pool, guard.organizationId, guard.userId,
    );
    return NextResponse.json(await localizePayload(result));
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});
