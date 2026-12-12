import { NextResponse } from "next/server";
import { confirmPasswordReset } from "@/server/auth/account";
import { requestMetadata } from "@/server/auth/audit";
import { authErrorResponse, str } from "@/server/auth/http";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody } from "@/server/http";

export async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "Nieprawidłowe dane żądania.");
  try {
    await confirmPasswordReset(pool, str(body.token), str(body.password), request, requestMetadata(request));
    return NextResponse.json({ ok: true });
  } catch (error) { return authErrorResponse(error); }
}
