import { NextResponse } from "next/server";

import { CORE_BRAIN_TEMPLATES } from "@/domain/coreBrain";
import { withApiErrors } from "@/server/apiErrors";
import {
  CoreBrainServiceError,
  decideBrainProposal,
  getCoreBrainStatus,
  getForecastAccuracy,
  linkOrganization,
  listBrainData,
  refreshBrainTasks,
  resendBrainFeedback,
  sendCaseToBrain,
  setCoreBrainEnabled,
} from "@/server/coreBrain/service";
import { CoreBrainError } from "@/server/coreBrain/client";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";

/**
 * Mózg CORE (migracja 0056): panel integracji SALDO ↔ CORE Brain API.
 * GET  /api/core-brain?organizationId=  status połączenia, mapowanie
 *      organizacji, zadania mózgu, propozycje do akceptacji, trafność
 *      prognoz mózgu (liczba z CORE, nie liczona lokalnie)
 * POST actions: link | set-enabled | send-case | refresh
 *      | decide-proposal | resend-feedback
 *
 * Brak konfiguracji env (SALDO_CORE_URL / SALDO_CORE_API_KEY) to jawny
 * status core_not_configured — SALDO działa wtedy w pełni samodzielnie.
 * Wynik zadania mózgu jest wyłącznie propozycją; decyzję podejmuje
 * człowiek, a jej wynik wraca do CORE jako feedback.
 */

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const organizationId = new URL(request.url).searchParams.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "core:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const [status, data, forecastAccuracy] = await Promise.all([
    getCoreBrainStatus(pool, orgId),
    listBrainData(pool, orgId),
    getForecastAccuracy(pool, orgId),
  ]);
  return NextResponse.json(
    await localizePayload({
      status,
      templates: CORE_BRAIN_TEMPLATES,
      tasks: data.tasks,
      proposals: data.proposals,
      openCases: data.openCases,
      forecastAccuracy,
    }),
  );
});

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane JSON.");
  const action = typeof body.action === "string" ? body.action : "";
  const guard = await guardOrganization(pool, body.organizationId, "core:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const userId = guard.user.id;
  try {
    switch (action) {
      case "link": {
        const result = await linkOrganization(pool, organizationId, userId);
        return NextResponse.json(await localizePayload(result));
      }
      case "set-enabled": {
        const result = await setCoreBrainEnabled(
          pool,
          organizationId,
          userId,
          body.enabled === true,
        );
        return NextResponse.json(await localizePayload(result));
      }
      case "send-case": {
        const task = await sendCaseToBrain(pool, organizationId, userId, {
          caseId: body.caseId,
          templateKey: body.templateKey,
        });
        return NextResponse.json(await localizePayload({ task }), { status: 201 });
      }
      case "refresh": {
        const result = await refreshBrainTasks(pool, organizationId);
        return NextResponse.json(await localizePayload(result));
      }
      case "decide-proposal": {
        const result = await decideBrainProposal(pool, organizationId, userId, {
          id: body.id,
          decision: body.decision,
        });
        return NextResponse.json(await localizePayload({ proposal: result }));
      }
      case "resend-feedback": {
        const result = await resendBrainFeedback(pool, organizationId, userId, {
          id: body.id,
        });
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja panelu mózgu CORE.");
    }
  } catch (error) {
    if (error instanceof CoreBrainServiceError) {
      return await jsonError(error.status, error.message);
    }
    if (error instanceof CoreBrainError) {
      return await jsonError(
        error.status >= 400 && error.status < 500 ? error.status : 502,
        `CORE: ${error.message}`,
      );
    }
    throw error;
  }
});
