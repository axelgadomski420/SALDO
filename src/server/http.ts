import { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_TTL_DAYS } from "./auth/sessions.ts";

export function jsonError(
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ error, ...extra }, { status });
}

export function databaseNotConfigured(): NextResponse {
  return jsonError(
    503,
    "Baza danych nie jest skonfigurowana (brak DATABASE_URL). SALDO nie może jeszcze zapisać tych danych.",
  );
}

export async function readJsonBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure:
      process.env.SESSION_COOKIE_SECURE === "true" ||
      process.env.NODE_ENV === "production",
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure:
      process.env.SESSION_COOKIE_SECURE === "true" ||
      process.env.NODE_ENV === "production",
    maxAge: 0,
  });
}
