import { NextResponse } from "next/server";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";
import { loadConsentStatus } from "@/server/privacy/service";

export async function GET() {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return jsonError(401, "Nie jesteś zalogowany.");
  const consents = await loadConsentStatus(pool, user.id).catch(() => null);
  return NextResponse.json({
    user,
    legalAcceptanceRequired: consents?.acceptanceRequired ?? false,
    legalDocumentsMissing: consents?.missing ?? [],
  });
}
