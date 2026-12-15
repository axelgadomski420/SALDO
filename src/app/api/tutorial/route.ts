import { NextResponse } from "next/server";
import type { Pool } from "pg";
import { withApiErrors } from "@/server/apiErrors";
import { currentUser, type CurrentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { membershipRole } from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import {
  TutorialError,
  getTutorialState,
  setTutorialDismissed,
  setTutorialStepSkipped,
} from "@/server/tutorial/service";

/**
 * Samouk (migracja 0061).
 *
 * GET  ?organizationId=  stan samouka: postęp liczony z prawdziwych
 *      danych organizacji + pominięcia bieżącego użytkownika.
 * PUT  { organizationId, stepId, skipped }    pomiń / cofnij pominięcie kroku
 * PUT  { organizationId, dismissed }          odłóż samouk / wróć do niego
 *
 * Dostęp: dowolny członek organizacji (stan jest własny użytkownika).
 * Cudza organizacja = 404, jak w pozostałych strażnikach.
 */
interface Membership {
  pool: Pool;
  user: CurrentUser;
  organizationId: string;
}

async function requireMembership(
  organizationId: unknown,
): Promise<Membership | NextResponse> {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Zaloguj się.");
  if (typeof organizationId !== "string" || !organizationId) {
    return await jsonError(400, "Podaj organizację (organizationId).");
  }
  const role = await membershipRole(pool, user.id, organizationId);
  if (!role) return await jsonError(404, "Nie znaleziono organizacji.");
  return { pool, user, organizationId };
}

export const GET = withApiErrors(async function GET(request: Request) {
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const auth = await requireMembership(organizationId);
  if (auth instanceof NextResponse) return auth;
  const tutorial = await getTutorialState(auth.pool, auth.organizationId, auth.user.id);
  return NextResponse.json({ tutorial });
});

export const PUT = withApiErrors(async function PUT(request: Request) {
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const auth = await requireMembership(body.organizationId);
  if (auth instanceof NextResponse) return auth;
  try {
    const tutorial =
      "dismissed" in body
        ? await setTutorialDismissed(
            auth.pool,
            auth.organizationId,
            auth.user.id,
            body.dismissed,
          )
        : await setTutorialStepSkipped(
            auth.pool,
            auth.organizationId,
            auth.user.id,
            body.stepId,
            body.skipped,
          );
    return NextResponse.json({ tutorial });
  } catch (error) {
    if (error instanceof TutorialError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
