import { NextResponse } from "next/server";
import { localizedError, type Locale } from "@/domain/i18n";
import { SESSION_COOKIE, SESSION_TTL_DAYS } from "./auth/sessions.ts";
export { readJsonBody } from "./jsonBody.ts";

export function jsonError(
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ error, ...extra }, { status });
}

export function databaseNotConfigured(locale: Locale = "pl-PL"): NextResponse {
  return NextResponse.json(
    localizedError(locale, "error.databaseNotConfigured"),
    { status: 503 },
  );
}

function sessionCookieSecure(): boolean {
  // Secure in production always; SESSION_COOKIE_SECURE=true forces it in
  // other environments (e.g. HTTPS staging). It can never disable Secure
  // in production.
  return (
    process.env.SESSION_COOKIE_SECURE === "true" ||
    process.env.NODE_ENV === "production"
  );
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: sessionCookieSecure(),
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: sessionCookieSecure(),
    maxAge: 0,
  });
}
