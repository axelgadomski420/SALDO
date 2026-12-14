import { NextResponse } from "next/server";
import type { Permission } from "@/domain/organizations";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  SignSmsError,
  listSignSms,
  requestEnvelopeCancel,
  requestEnvelopeReminder,
  revokeSmsConsent,
  sendContractForSigning,
  setSmsConsent,
  testSignSmsConnection,
} from "@/server/sign-sms/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * SALDO SIGN + SMS (Etap D): AutoSignly envelopes and JustSend SMS.
 * GET  ?organizationId=  provider status, envelopes, SMS history, costs
 * POST actions: send-signing | cancel-request | remind (contracts:manage),
 *   sms-consent | sms-revoke (command:manage),
 *   test-connection (operator:manage, owner/admin only).
 * Cancel/remind have no AutoSignly API endpoint and honestly return
 * manual_panel_required.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "contracts:read");
  if (!guard.ok) return guard.response;
  try {
    const data = await listSignSms(pool, organizationId as string, guard.user.id);
    return NextResponse.json(await localizePayload(data));
  } catch (error) {
    if (error instanceof SignSmsError) {
      return await jsonError(error.status, error.message, { code: error.code });
    }
    throw error;
  }
});

const ACTION_PERMISSIONS: Record<string, Permission> = {
  "send-signing": "contracts:manage",
  "cancel-request": "contracts:manage",
  remind: "contracts:manage",
  "sms-consent": "command:manage",
  "sms-revoke": "command:manage",
  "test-connection": "operator:manage",
};

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = (await readJsonBody(request)) ?? {};
  const action = String(body.action ?? "");
  const permission = ACTION_PERMISSIONS[action];
  if (!permission) return await jsonError(400, "Nieznana akcja SIGN/SMS.");
  const guard = await guardOrganization(pool, body.organizationId, permission);
  if (!guard.ok) return guard.response;
  const orgId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (action) {
      case "send-signing": {
        const result = await sendContractForSigning(
          pool,
          orgId,
          userId,
          String(body.contractId ?? ""),
          {
            level: body.level,
            signers: body.signers,
            pdfDocumentId: (body.pdfDocumentId as string | null) ?? null,
            idempotencyKey: (body.idempotencyKey as string | null) ?? null,
          },
        );
        return NextResponse.json(await localizePayload(result), {
          status: result.duplicate ? 200 : 201,
        });
      }
      case "cancel-request":
        return NextResponse.json(
          await localizePayload(
            await requestEnvelopeCancel(pool, orgId, userId, String(body.envelopeId ?? "")),
          ),
        );
      case "remind":
        return NextResponse.json(
          await localizePayload(
            await requestEnvelopeReminder(pool, orgId, userId, String(body.envelopeId ?? "")),
          ),
        );
      case "sms-consent":
        return NextResponse.json(
          await localizePayload(
            await setSmsConsent(pool, orgId, userId, body.phone),
          ),
        );
      case "sms-revoke":
        return NextResponse.json(
          await localizePayload(await revokeSmsConsent(pool, orgId, userId)),
        );
      case "test-connection": {
        if (guard.role !== "owner" && guard.role !== "admin") {
          return await jsonError(
            403,
            "Test połączenia integracji jest dostępny dla właściciela i administratora organizacji.",
          );
        }
        return NextResponse.json(
          await localizePayload(await testSignSmsConnection(pool, orgId, userId)),
        );
      }
      default:
        return await jsonError(400, "Nieznana akcja SIGN/SMS.");
    }
  } catch (error) {
    if (error instanceof SignSmsError) {
      return await jsonError(error.status, error.message, { code: error.code });
    }
    throw error;
  }
});
