import { cookies, headers } from "next/headers";
import type { Pool } from "pg";
import {
  LOCALE_COOKIE,
  resolveLocale,
  type Locale,
} from "@/domain/i18n";
import { currentUser } from "./currentUser.ts";

/**
 * Resolve the request locale with product precedence:
 * user preference in DB > explicit cookie > Accept-Language > pl-PL.
 * Database/session failures degrade to cookie/header instead of
 * breaking rendering; the preference itself is never guessed.
 */
export async function requestLocale(pool?: Pool | null): Promise<Locale> {
  const cookieStore = await cookies();
  const headerStore = await headers();
  let userPreference: string | null = null;
  if (pool) {
    try {
      const user = await currentUser(pool);
      userPreference = user?.preferredLocale ?? null;
    } catch {
      userPreference = null;
    }
  }
  return resolveLocale({
    userPreference,
    cookie: cookieStore.get(LOCALE_COOKIE)?.value ?? null,
    acceptLanguage: headerStore.get("accept-language"),
  });
}

export function localeFromRequest(
  request: Request,
  userPreference?: string | null,
): Locale {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const cookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${LOCALE_COOKIE}=`))
    ?.slice(LOCALE_COOKIE.length + 1);
  return resolveLocale({
    userPreference,
    cookie: cookie ? decodeURIComponent(cookie) : null,
    acceptLanguage: request.headers.get("accept-language"),
  });
}
