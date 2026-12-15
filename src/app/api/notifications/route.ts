import { NextResponse } from "next/server";
import { withApiErrors } from "@/server/apiErrors";
import {
  getNotificationPreferences,
  listNotifications,
  markNotificationRead,
  refreshNotifications,
  setNotificationPreferences,
  CommandError,
} from "@/server/command/service";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  buildDailyDigest,
  evaluateEscalations,
  getEscalationPolicy,
  getVoiceStatus,
  listDigests,
  listEscalationEvents,
  setEscalationPolicy,
  NotificationsError,
} from "@/server/notifications/service";

/**
 * CENTRUM POWIADOMIEŃ (LUMEN+, migracja 0058).
 * GET  ?organizationId=  powiadomienia, preferencje (cisza, kategorie
 *      przebijające ciszę, digest), historia digestów, polityka
 *      eskalacji głosowej i jej zdarzenia z prawdziwym statusem kanału.
 * POST actions: preferences | refresh | read | build-digest |
 *      escalation-policy | evaluate-escalations
 *
 * Eskalacja NIGDY nie wykonuje ani nie udaje połączenia głosowego:
 * dopóki mostek głosowy CORE (CF-14) nie działa, zdarzenie zapisuje
 * status „kanał głosowy nieskonfigurowany” i fallback push/SMS.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "command:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const userId = guard.user.id;
  const [notifications, preferences, digests, policy, events, voice] =
    await Promise.all([
      listNotifications(pool, orgId, userId),
      getNotificationPreferences(pool, orgId, userId),
      listDigests(pool, orgId, userId),
      getEscalationPolicy(pool, orgId),
      listEscalationEvents(pool, orgId),
      getVoiceStatus(pool, orgId),
    ]);
  return NextResponse.json(
    await localizePayload({
      notifications,
      preferences,
      digests,
      escalation: { policy, events, voice },
    }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const action = typeof body.action === "string" ? body.action : "";
  const managePermission =
    action === "escalation-policy" ? "autonomy:manage" : "command:manage";
  const guard = await guardOrganization(pool, body.organizationId, managePermission);
  if (!guard.ok) return guard.response;
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (action) {
      case "preferences":
        return NextResponse.json(
          await localizePayload(
            await setNotificationPreferences(pool, orgId, userId, body),
          ),
        );
      case "refresh":
        return NextResponse.json(
          await localizePayload(
            await refreshNotifications(pool, orgId, userId),
          ),
        );
      case "read":
        return NextResponse.json(
          await localizePayload(
            await markNotificationRead(pool, orgId, userId, body.id),
          ),
        );
      case "build-digest": {
        const result = await buildDailyDigest(pool, orgId, userId);
        return NextResponse.json(await localizePayload(result), {
          status: result.created ? 201 : 200,
        });
      }
      case "escalation-policy":
        return NextResponse.json(
          await localizePayload(
            await setEscalationPolicy(pool, orgId, userId, body),
          ),
        );
      case "evaluate-escalations": {
        const result = await evaluateEscalations(pool, orgId);
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja.");
    }
  } catch (error) {
    if (error instanceof CommandError || error instanceof NotificationsError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
