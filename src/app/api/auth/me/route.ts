import { NextResponse } from "next/server";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError } from "@/server/http";

export async function GET() {
  const pool = getPool();
  if (!pool) return databaseNotConfigured();
  const user = await currentUser(pool);
  if (!user) return jsonError(401, "Nie jesteś zalogowany.");
  return NextResponse.json({ user });
}
