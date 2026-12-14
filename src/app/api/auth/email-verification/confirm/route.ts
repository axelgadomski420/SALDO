import { NextResponse } from "next/server";
import { confirmEmailVerification } from "@/server/auth/account";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse, str } from "@/server/auth/http";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { withApiErrors } from "@/server/apiErrors";

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    await confirmEmailVerification(pool, str(body.token), requestMetadata(request));
    return NextResponse.json(await localizePayload({ ok: true }));
  } catch (error) { return await authErrorResponse(error); }
});
