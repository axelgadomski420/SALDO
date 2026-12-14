import { NextResponse } from "next/server";
import {
  LOCALE_COOKIE,
  localizedError,
  normalizeLocale,
} from "@/domain/i18n";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { databaseNotConfigured, readJsonBody, localizePayload } from "@/server/http";
import { localeFromRequest } from "@/server/i18n";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Interface language preference. Anonymous visitors get the cookie;
 * signed-in users also persist the preference on their account, which
 * then wins over cookie and Accept-Language on every device.
 */
export const POST = withApiErrors(async function POST(request: Request) {
  const body = await readJsonBody(request);
  const locale = normalizeLocale(
    typeof body?.locale === "string" ? body.locale : null,
  );
  if (!locale) {
    const current = localeFromRequest(request);
    return NextResponse.json(
      localizedError(current, "error.validation"),
      { status: 400 },
    );
  }
  const pool = getPool();
  let persisted = false;
  if (pool) {
    const user = await currentUser(pool).catch(() => null);
    if (user) {
      await pool.query(
        "update users set preferred_locale = $2, updated_at = now() where id = $1",
        [user.id, locale],
      );
      persisted = true;
    }
  } else if (request.headers.get("cookie")?.includes("saldo_session=")) {
    return await databaseNotConfigured();
  }
  const response = NextResponse.json(await localizePayload({ locale, persisted }));
  response.cookies.set(LOCALE_COOKIE, locale, {
    httpOnly: false,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 365 * 24 * 60 * 60,
  });
  return response;
});
