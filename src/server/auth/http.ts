import { NextResponse } from "next/server";
import type { Pool } from "pg";
import { currentUser, type CurrentUser } from "../currentUser.ts";
import { getPool } from "../db.ts";
import { databaseNotConfigured, jsonError } from "../http.ts";
import { AuthFlowError } from "./account.ts";
import { SecretBoxError } from "./totpSecret.ts";

export type AuthContext =
  | { ok: true; pool: Pool; user: CurrentUser }
  | { ok: false; response: NextResponse };

export async function requireUser(): Promise<AuthContext> {
  const pool = getPool();
  if (!pool) return { ok: false, response: databaseNotConfigured() };
  const user = await currentUser(pool);
  if (!user) return { ok: false, response: jsonError(401, "Nie jesteś zalogowany.") };
  return { ok: true, pool, user };
}

export function authErrorResponse(error: unknown): NextResponse {
  if (error instanceof AuthFlowError) {
    return jsonError(error.status, error.message, error.extra);
  }
  if (error instanceof SecretBoxError) {
    return jsonError(error.status, error.message);
  }
  throw error;
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
