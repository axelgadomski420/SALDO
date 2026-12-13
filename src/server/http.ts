import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";
import {
  LOCALE_COOKIE,
  languageOf,
  localizedError,
  resolveLocale,
  type Locale,
} from "@/domain/i18n";
import { localizeDeep, translatePhrase } from "@/domain/phrase";
import { SESSION_COOKIE, SESSION_TTL_DAYS } from "./auth/sessions.ts";
export { readJsonBody } from "./jsonBody.ts";

/**
 * Request locale for API responses: explicit cookie (set by the
 * language switcher together with the saved user preference), then
 * Accept-Language, then Polish. Outside a request context (unit
 * tests) this degrades to Polish instead of throwing.
 */
export async function apiLocale(): Promise<Locale> {
  try {
    const cookieStore = await cookies();
    const headerStore = await headers();
    return resolveLocale({
      cookie: cookieStore.get(LOCALE_COOKIE)?.value ?? null,
      acceptLanguage: headerStore.get("accept-language"),
    });
  } catch {
    return "pl-PL";
  }
}

/**
 * Localized API error: `{ error, code, locale }`. The Polish message
 * is translated through the phrase dictionary (exact phrase or
 * template with embedded values); `code` is the caller's code when
 * provided, otherwise a stable phrase code. Extra fields (validation
 * errors etc.) are deep-localized the same way.
 */
export async function jsonError(
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
): Promise<NextResponse> {
  const locale = await apiLocale();
  const language = languageOf(locale);
  const translated = translatePhrase(language, error);
  const body: Record<string, unknown> = {
    error: translated,
    code:
      typeof extra.code === "string"
        ? extra.code
        : translated !== error
          ? "error.localized"
          : "error.unlocalized",
    locale,
    ...localizeDeep(extra, language),
  };
  if (typeof extra.code === "string") body.code = extra.code;
  return NextResponse.json(body, { status });
}

/**
 * Deep-localize a success payload for English users: generated labels,
 * findings, briefing items, decision packages and other dictionary
 * phrases/templates are translated; identifiers and user data are not.
 */
export async function localizePayload<T>(payload: T): Promise<T> {
  const locale = await apiLocale();
  return localizeDeep(payload, languageOf(locale));
}

export async function databaseNotConfigured(
  locale?: Locale,
): Promise<NextResponse> {
  const resolved = locale ?? (await apiLocale());
  return NextResponse.json(
    localizedError(resolved, "error.databaseNotConfigured"),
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
