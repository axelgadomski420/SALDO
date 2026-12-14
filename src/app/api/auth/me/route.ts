import { NextResponse } from "next/server";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, localizePayload } from "@/server/http";
import { loadConsentStatus } from "@/server/privacy/service";
import { withApiErrors } from "@/server/apiErrors";

export const GET = withApiErrors(async function GET() {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return await jsonError(401, "Nie jesteś zalogowany.");
  const consents = await loadConsentStatus(pool, user.id).catch(() => null);
  return NextResponse.json(await localizePayload({
    user,
    legalAcceptanceRequired: consents?.acceptanceRequired ?? false,
    legalDocumentsMissing: consents?.missing ?? [],
  }));
});
