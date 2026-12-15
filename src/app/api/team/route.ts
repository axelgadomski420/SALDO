import { NextResponse } from "next/server";
import { withApiErrors } from "@/server/apiErrors";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  createTeamShowLink,
  getTeamShowcase,
  listTeamShowLinks,
  resolveTeamShowLink,
  revokeTeamShowLink,
  TeamError,
} from "@/server/team/service";

/**
 * ZESPÓŁ SALDO (LUMEN+, migracja 0058) — pokaz kolektywu 21 agentów
 * na prawdziwych danych bieżącej organizacji.
 * GET  ?organizationId=&mode=internal|presentation   widok zespołu
 * GET  ?token=<link>                                  widok prezentacyjny
 *      z linku tylko do odczytu (bez sesji; token = sekret linku)
 * POST actions: create-link | revoke-link
 *
 * Brak aktywności agenta to jawny stan „brak zdarzeń w tym tygodniu”,
 * nigdy wymyślona liczba. Tryb prezentacyjny maskuje kwoty w tekstach.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const token = params.get("token");
  if (token) {
    const resolved = await resolveTeamShowLink(pool, token);
    if (!resolved) {
      return await jsonError(404, "Link pokazu jest nieważny, wygasł albo został odwołany.");
    }
    const showcase = await getTeamShowcase(pool, resolved.organizationId, "presentation");
    return NextResponse.json(await localizePayload(showcase));
  }
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "team:read");
  if (!guard.ok) return guard.response;
  const mode = params.get("mode") === "presentation" ? "presentation" : "internal";
  const showcase = await getTeamShowcase(pool, organizationId as string, mode);
  return NextResponse.json(await localizePayload(showcase));
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "team:read");
  if (!guard.ok) return guard.response;
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    if (body.action === "create-link") {
      if (!["owner", "admin", "accountant"].includes(guard.role)) {
        return await jsonError(
          403,
          "Link pokazu tworzy właściciel, administrator albo księgowy organizacji.",
        );
      }
      const created = await createTeamShowLink(pool, orgId, userId);
      return NextResponse.json(await localizePayload(created), { status: 201 });
    }
    if (body.action === "revoke-link") {
      await revokeTeamShowLink(pool, orgId, userId, String(body.linkId ?? ""));
      return NextResponse.json(
        await localizePayload({ links: await listTeamShowLinks(pool, orgId) }),
      );
    }
    if (body.action === "list-links") {
      return NextResponse.json(
        await localizePayload({ links: await listTeamShowLinks(pool, orgId) }),
      );
    }
    return await jsonError(400, "Nieznana akcja.");
  } catch (error) {
    if (error instanceof TeamError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
