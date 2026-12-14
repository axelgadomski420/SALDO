import { NextResponse } from "next/server";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  CommandError,
  completeTask,
  createCommandProposal,
  decideCommandProposal,
  getCommandCenter,
  markNotificationRead,
  refreshNotifications,
  revokeMandateFromCommand,
  setAutonomyLevel,
  setKillSwitch,
  setNotificationPreferences,
  switchProfile,
} from "@/server/command/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * COMMAND CENTER (Etap B, prompt 3.0).
 * GET  ?organizationId=  aggregated center for the active profile
 * POST actions: propose | decide | task-complete | autonomy-level |
 *   kill-switch | revoke-mandate | switch-profile |
 *   notification-preferences | refresh-notifications | notification-read
 * A command only creates a proposal awaiting consent — never execution.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "command:read");
  if (!guard.ok) return guard.response;
  try {
    const data = await getCommandCenter(
      pool,
      organizationId as string,
      guard.user.id,
    );
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof CommandError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "command:manage");
  if (!guard.ok) return guard.response;
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (body.action) {
      case "propose":
        return NextResponse.json(
          await localizePayload(
            await createCommandProposal(pool, orgId, userId, body),
          ),
          { status: 201 },
        );
      case "decide":
        return NextResponse.json(
          await localizePayload(
            await decideCommandProposal(pool, orgId, userId, body),
          ),
        );
      case "task-complete":
        return NextResponse.json(
          await localizePayload(await completeTask(pool, orgId, userId, body)),
        );
      case "autonomy-level":
        return NextResponse.json(
          await localizePayload(
            await setAutonomyLevel(pool, orgId, userId, body.level),
          ),
        );
      case "kill-switch":
        return NextResponse.json(
          await localizePayload(
            await setKillSwitch(pool, orgId, userId, body.enabled),
          ),
        );
      case "revoke-mandate":
        return NextResponse.json(
          await localizePayload(
            await revokeMandateFromCommand(pool, orgId, userId, body.mandateId),
          ),
        );
      case "switch-profile":
        return NextResponse.json(
          await localizePayload(
            await switchProfile(pool, userId, body.targetOrganizationId),
          ),
        );
      case "notification-preferences":
        return NextResponse.json(
          await localizePayload(
            await setNotificationPreferences(pool, orgId, userId, body),
          ),
        );
      case "refresh-notifications":
        return NextResponse.json(
          await localizePayload(
            await refreshNotifications(pool, orgId, userId),
          ),
        );
      case "notification-read":
        return NextResponse.json(
          await localizePayload(
            await markNotificationRead(pool, orgId, userId, body.id),
          ),
        );
      default:
        return await jsonError(400, "Nieznana akcja COMMAND CENTER.");
    }
  } catch (error) {
    if (error instanceof CommandError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
