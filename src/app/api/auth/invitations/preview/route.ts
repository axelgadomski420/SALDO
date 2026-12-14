import { NextResponse } from "next/server";
import { previewInvitation } from "@/server/auth/members";
import { str } from "@/server/auth/http";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  const invitation = await previewInvitation(pool, str(body.token));
  if (!invitation) return await jsonError(404, "Zaproszenie jest nieprawidłowe albo wygasło.");
  const user = await currentUser(pool);
  return NextResponse.json(await localizePayload({
    invitation,
    loggedInAsInvited: user?.email.toLowerCase() === invitation.email.toLowerCase(),
  }));
});
