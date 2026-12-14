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
  CasesError,
  createDraftMessage,
  dispatchMessage,
  getMailbox,
  registerIncomingMessage,
} from "@/server/cases/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SALDO MAILBOX.
 * GET  /api/mailbox?organizationId=   messages, send registry, channels
 * POST actions: draft | dispatch | incoming
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "mailbox:read");
  if (!guard.ok) return guard.response;
  const data = await getMailbox(pool, organizationId as string);
  return NextResponse.json(await localizePayload(data));
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field]
    ? (body[field] as string)
    : null;

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "mailbox:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "draft": {
        const result = await createDraftMessage(pool, organizationId, actorUserId, {
          caseId: optStr(body, "caseId"),
          channel: str(body, "channel"),
          recipient: str(body, "recipient"),
          subject: str(body, "subject"),
          body: str(body, "body"),
          documentId: optStr(body, "documentId"),
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      case "dispatch": {
        const operation = await dispatchMessage(
          pool,
          organizationId,
          actorUserId,
          str(body, "messageId"),
          { manualEvidenceNote: optStr(body, "manualEvidenceNote") },
        );
        return NextResponse.json(await localizePayload({ operation }));
      }
      case "incoming": {
        const message = await registerIncomingMessage(
          pool,
          organizationId,
          actorUserId,
          {
            caseId: optStr(body, "caseId"),
            channel: str(body, "channel"),
            sender: str(body, "sender"),
            subject: str(body, "subject"),
            body: str(body, "body"),
            receivedAt: optStr(body, "receivedAt"),
            documentId: optStr(body, "documentId"),
          },
        );
        return NextResponse.json(await localizePayload({ message }), {
          status: 201,
        });
      }
      default:
        return await jsonError(400, "Nieznana akcja skrzynki korespondencji.");
    }
  } catch (error) {
    if (error instanceof CasesError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
