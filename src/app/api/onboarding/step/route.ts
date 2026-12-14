import { NextResponse } from "next/server";
import { appBaseUrl } from "@/server/auth/email";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  OnboardingError,
  activateOnboarding,
  getOnboardingState,
  saveOnboardingProfile,
  saveOpeningBalance,
  sendWelcomeEmail,
  updateWizard,
} from "@/server/onboarding/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Wizard actions: goto/skip/unskip/hide-checklist/show-checklist,
 * save-profile, opening-balance, activate, send-welcome-email.
 * Every action is audited; the checklist itself is never hand-ticked.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  const organizationId = body.organizationId;
  const guard = await guardOrganization(
    pool,
    organizationId,
    "onboarding:manage",
  );
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const action = typeof body.action === "string" ? body.action : "";

  try {
    let result: Record<string, unknown> = {};
    switch (action) {
      case "goto":
      case "skip":
      case "unskip":
      case "hide-checklist":
      case "show-checklist":
        await updateWizard(pool, guard.user, orgId, guard.role, body);
        break;
      case "save-profile":
        await saveOnboardingProfile(pool, guard.user, orgId, body);
        break;
      case "opening-balance":
        await saveOpeningBalance(pool, guard.user, orgId, body);
        break;
      case "activate":
        result = await activateOnboarding(pool, guard.user, orgId, body);
        break;
      case "send-welcome-email":
        result = await sendWelcomeEmail(
          pool,
          guard.user,
          orgId,
          appBaseUrl(request),
        );
        break;
      default:
        return await jsonError(400, "Nieznana akcja kreatora onboardingu.");
    }
    const state = await getOnboardingState(pool, guard.user, orgId, guard.role);
    return NextResponse.json(await localizePayload({ onboarding: state, result }));
  } catch (error) {
    if (error instanceof OnboardingError) {
      return await jsonError(error.status, error.message, error.extra);
    }
    throw error;
  }
});
