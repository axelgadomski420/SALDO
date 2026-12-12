import { NextResponse } from "next/server";
import { endSession } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { clearSessionCookie, databaseNotConfigured } from "@/server/http";

export async function POST() {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  await endSession(pool);
  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response);
  return response;
}
