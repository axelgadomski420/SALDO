import { NextResponse } from "next/server";
import { endSession } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { clearSessionCookie, databaseNotConfigured, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST() {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  await endSession(pool);
  const response = NextResponse.json(await localizePayload({ ok: true }));
  clearSessionCookie(response);
  return response;
});
