import { NextResponse } from "next/server";
import type { Pool } from "pg";
import { withApiErrors } from "@/server/apiErrors";
import { currentUser, type CurrentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { membershipRole } from "@/server/documents/documents";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";
import {
  PreferencesError,
  listViewPreferences,
  setViewPreference,
} from "@/server/preferences/service";

/**
 * Preferencje widoku (PRZEGLĄD UPRASZCZAJĄCY, migracja 0060).
 *
 * GET  ?organizationId=  zapamiętane rozwinięcia sekcji „Pokaż więcej”
 *      bieżącego użytkownika w tej organizacji.
 * PUT  { organizationId, viewKey, expanded }  zapis jednej preferencji.
 *
 * Dostęp: dowolny członek organizacji (preferencja jest własna —
 * dotyczy wyłącznie tego, co sam widzi). Cudza organizacja = 404,
 * jak w strażniku organizacji.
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
  const preferences = await listViewPreferences(
    auth.pool,
    auth.organizationId,
    auth.user.id,
  );
  return NextResponse.json({ preferences });
});

export const PUT = withApiErrors(async function PUT(request: Request) {
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const auth = await requireMembership(body.organizationId);
  if (auth instanceof NextResponse) return auth;
  try {
    const saved = await setViewPreference(
      auth.pool,
      auth.organizationId,
      auth.user.id,
      body.viewKey,
      body.expanded,
    );
    return NextResponse.json({ preference: saved });
  } catch (error) {
    if (error instanceof PreferencesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
