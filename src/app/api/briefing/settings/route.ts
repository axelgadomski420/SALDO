import { NextResponse } from "next/server";
import {
  getBriefingSettings,
  saveBriefingSettings,
} from "@/server/briefing/service";
import { getPool } from "@/server/db";
import { databaseNotConfigured, jsonError, readJsonBody, localizePayload } from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import { withApiErrors } from "@/server/apiErrors";

/**
 * Briefing settings. Reading is briefing:read (every member); changing
 * schedule/channels is briefing:manage (owner/admin) because email
 * delivery targets owners/admins and changes who gets company data.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "briefing:read");
  if (!guard.ok) return guard.response;
  const settings = await getBriefingSettings(pool, organizationId as string);
  return NextResponse.json(await localizePayload({ settings }));
});

export const PUT = withApiErrors(async function PUT(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const guard = await guardOrganization(
    pool,
    body.organizationId,
    "briefing:manage",
  );
  if (!guard.ok) return guard.response;
  const result = await saveBriefingSettings(
    pool,
    body.organizationId as string,
    guard.user.id,
    body,
  );
  if (!result.ok) {
    return await jsonError(400, "Nieprawidłowe ustawienia briefingu.", {
      errors: result.errors,
    });
  }
  return NextResponse.json(await localizePayload({ settings: result.settings }));
});
