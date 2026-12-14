import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  OnboardingError,
  getOnboardingState,
} from "@/server/onboarding/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Onboarding state: wizard progress + activation checklist derived from
 * real system data (documents, KSeF, bank, postings, agents, briefing…).
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get(
    "organizationId",
  );
  const guard = await guardOrganization(pool, organizationId, "onboarding:read");
  if (!guard.ok) return guard.response;
  try {
    const state = await getOnboardingState(
      pool,
      guard.user,
      organizationId as string,
      guard.role,
    );
    return NextResponse.json(await localizePayload({ onboarding: state }));
  } catch (error) {
    if (error instanceof OnboardingError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
