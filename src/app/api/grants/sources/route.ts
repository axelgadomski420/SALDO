import { NextResponse } from "next/server";
import { allGrantSources } from "@/domain/grants";
import { localizePayload } from "@/server/http";
import { ngoErrorResponse, ngoGuard } from "@/server/ngo/guard";
import { refreshGrantFeeds, GrantsError } from "@/server/grants/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Grant source directory + feed monitoring. Portal sources have no
 * verified RSS/API channel and are never fetched (feedUrl=null);
 * refresh only touches configured RSS feeds (and the non-production
 * fixture feed) and records an honest run status per source.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const guard = await ngoGuard(request, "ngo:read");
  if (!guard.ok) return guard.response;
  try {
    const sources = allGrantSources(process.env.SALDO_GRANT_FEEDS);
    const { rows: runs } = await guard.pool.query(
      `select source_id, status, items_new, error, created_at
         from grant_feed_runs where organization_id = $1
        order by created_at desc limit 50`,
      [guard.organizationId],
    );
    const { rows: candidates } = await guard.pool.query(
      `select id, source_id, title, link, published_at::text as published_at,
              description, status, promoted_call_id, fetched_at
         from grant_feed_candidates where organization_id = $1
        order by fetched_at desc limit 100`,
      [guard.organizationId],
    );
    return NextResponse.json(await localizePayload({ sources, runs, candidates }));
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const guard = await ngoGuard(request, "ngo:manage");
  if (!guard.ok) return guard.response;
  try {
    const results = await refreshGrantFeeds(
      guard.pool, guard.organizationId, guard.userId,
    );
    return NextResponse.json(await localizePayload({ results }));
  } catch (error) {
    if (error instanceof GrantsError) return await ngoErrorResponse(error);
    throw error;
  }
});
