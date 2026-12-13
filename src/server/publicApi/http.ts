import { NextResponse } from "next/server";
import type { Pool } from "pg";
import { etagFor, ifNoneMatchMatches, type ApiScope } from "@/domain/publicApi";
import { languageOf, resolveLocale } from "@/domain/i18n";
import { localizeDeep, translatePhrase } from "@/domain/phrase";
import { databaseNotConfigured } from "@/server/http";
import { getPool } from "@/server/db";
import { PublicApiError, authenticateApiKey, type ApiKeyAuth } from "./service.ts";

export function v1Locale(request: Request): "pl-PL" | "en-GB" {
  return resolveLocale({
    cookie: null,
    acceptLanguage: request.headers.get("accept-language"),
  });
}

export function v1Error(request: Request, error: unknown): NextResponse {
  const locale = v1Locale(request);
  if (error instanceof PublicApiError) {
    const headers: Record<string, string> = {};
    const retry = error.extra.retryAfterSeconds;
    if (typeof retry === "number") headers["Retry-After"] = String(retry);
    return NextResponse.json(
      {
        error: translatePhrase(languageOf(locale), error.message),
        code: error.code,
        locale,
        ...localizeDeep(error.extra, languageOf(locale)),
      },
      { status: error.status, headers },
    );
  }
  throw error;
}

export type V1Context =
  | { ok: true; pool: Pool; auth: ApiKeyAuth }
  | { ok: false; response: NextResponse };

export async function v1Guard(
  request: Request,
  scope: ApiScope,
): Promise<V1Context> {
  const pool = getPool();
  if (!pool) return { ok: false, response: await databaseNotConfigured(v1Locale(request)) };
  try {
    const auth = await authenticateApiKey(pool, request, scope);
    return { ok: true, pool, auth };
  } catch (error) {
    return { ok: false, response: v1Error(request, error) };
  }
}

/** JSON response with ETag / If-None-Match and deep localization. */
export function v1Json(
  request: Request,
  payload: Record<string, unknown>,
  status = 200,
): NextResponse {
  const locale = v1Locale(request);
  const localized = localizeDeep(payload, languageOf(locale)) as Record<string, unknown>;
  const body = JSON.stringify(localized);
  const etag = etagFor(body);
  if (status === 200 && ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
    return new NextResponse(null, { status: 304, headers: { ETag: etag } });
  }
  return new NextResponse(body, {
    status,
    headers: { "content-type": "application/json", ETag: etag },
  });
}
