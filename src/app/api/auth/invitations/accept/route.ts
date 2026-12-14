import { NextResponse } from "next/server";
import { acceptInvitation } from "@/server/auth/members";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse, str } from "@/server/auth/http";
import { currentUser, startSession } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, setSessionCookie, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  const user = await currentUser(pool);
  const metadata = requestMetadata(request);
  try {
    const result = await acceptInvitation(pool, str(body.token), {
      currentUserId: user?.id ?? null,
      currentUserEmail: user?.email ?? null,
      displayName: str(body.displayName),
      acceptTerms: body.acceptTerms === true,
      acceptPrivacy: body.acceptPrivacy === true,
      marketingConsent:
        typeof body.marketingConsent === "boolean"
          ? body.marketingConsent
          : undefined,
      password: str(body.password),
    }, metadata);
    const response = NextResponse.json(await localizePayload({ ok: true, ...result }));
    if (result.createdAccount) {
      setSessionCookie(response, await startSession(pool, result.userId, metadata));
    }
    return response;
  } catch (error) { return await authErrorResponse(error); }
});
