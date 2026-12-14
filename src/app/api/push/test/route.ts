import { NextResponse } from "next/server";
import { languageOf } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import {
  apiLocale,
  databaseNotConfigured,
  jsonError,
  localizePayload,
} from "@/server/http";
import { pushConfig, sendPushToUser } from "@/server/push/service";
import { withApiErrors } from "@/server/apiErrors";

/** Send a test notification to the signed-in user's own devices. */
export const POST = withApiErrors(async function POST() {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const user = await currentUser(pool).catch(() => null);
  if (!user) {
    return await jsonError(401, "Zaloguj się, aby zarządzać powiadomieniami.", {
      code: "auth.required",
    });
  }
  if (!pushConfig().configured) {
    return await jsonError(503, "Powiadomienia push nie są skonfigurowane.", {
      code: "push.notConfigured",
    });
  }
  const language = languageOf(await apiLocale());
  const result = await sendPushToUser(pool, user.id, {
    title: translatePhrase(language, "Powiadomienie testowe SALDO"),
    body: translatePhrase(
      language,
      "Powiadomienia push działają na tym urządzeniu.",
    ),
    url: "/settings/app",
    tag: "saldo-test",
  });
  return NextResponse.json(await localizePayload({ result }));
});
