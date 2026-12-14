import { NextResponse } from "next/server";
import { activeAnnouncements } from "@/server/admin/service";
import { withApiErrors } from "@/server/apiErrors";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";

/**
 * GET /api/announcements — aktywne komunikaty platformy dla
 * zalogowanego użytkownika (maks. 5, critical > warning > info).
 * Użytkownik anonimowy dostaje 401: komunikaty są wewnętrzne.
 */
export const GET = withApiErrors(async function GET() {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Wymagane zalogowanie.");
  const announcements = await activeAnnouncements(pool);
  return NextResponse.json(await localizePayload({ announcements }));
});
