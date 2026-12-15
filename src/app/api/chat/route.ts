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
  ChatError,
  getCalmHome,
  listChat,
  refreshChatBrain,
  sendChatMessage,
} from "@/server/chat/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * CZAT / SPOKÓJ (PROGRAM PRODUKCYJNY, migracja 0059).
 * GET  ?organizationId= — ekran Spokój (jedna główna rzecz z briefu
 *      dnia), tryb czatu (core/local z powodem) i historia rozmowy;
 *      przy okazji odświeża statusy zadań mózgu z czatu.
 * POST { organizationId, conversationId?, text } — wysyłka wiadomości:
 *      zapytanie odpowiada z danych SALDO, polecenie akcji staje się
 *      zadaniem mózgu (propozycja), nigdy wykonaniem.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "command:read");
  if (!guard.ok) return guard.response;
  try {
    const orgId = organizationId as string;
    await refreshChatBrain(pool, orgId).catch(() => undefined);
    const [calm, chat] = await Promise.all([
      getCalmHome(pool, orgId, guard.user.id),
      listChat(pool, orgId, guard.user.id),
    ]);
    return NextResponse.json(await localizePayload({ calm, chat }));
  } catch (error) {
    if (error instanceof ChatError) {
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
  try {
    const result = await sendChatMessage(
      pool,
      body.organizationId as string,
      guard.user.id,
      body,
    );
    return NextResponse.json(await localizePayload(result), { status: 201 });
  } catch (error) {
    if (error instanceof ChatError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
