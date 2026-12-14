import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  categoryRuleView,
  listCategoryRules,
  listSyncRuns,
} from "@/server/banking/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Explicit learned categorisation rules (visible, shadow-testable,
 * deletable) plus recent sync runs for the banking screen.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "documents:read");
  if (!guard.ok) return guard.response;
  const [rules, syncRuns] = await Promise.all([
    listCategoryRules(pool, organizationId as string),
    listSyncRuns(pool, organizationId as string),
  ]);
  return NextResponse.json(
    await localizePayload({
      rules: rules.map(categoryRuleView),
      syncRuns,
    }),
  );
});
