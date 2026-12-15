import { NextResponse } from "next/server";
import { withApiErrors } from "@/server/apiErrors";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import {
  databaseNotConfigured,
  jsonError,
  localizePayload,
  readJsonBody,
} from "@/server/http";
import { guardOrganization } from "@/server/ksef/guard";
import {
  AutomationError,
  acceptTakeover,
  ackChangeAlert,
  addWatch,
  approveMonthClosePackage,
  createFormation,
  createHrFlow,
  createOpeningBalance,
  fetchTakeover,
  generateFormationPackage,
  listChangeAlerts,
  listFormations,
  listHrFlows,
  listMonthClosePackages,
  listOpeningBalances,
  listReverificationRuns,
  listTakeovers,
  listWatches,
  markFormationFiled,
  postOpeningBalance,
  prefillAnnualPit,
  prepareMonthClosePackage,
  createChaseTemplate,
  deleteChaseTemplate,
  listChaseTemplates,
  refreshOfficeRequests,
  rejectMonthClosePackage,
  rejectTakeover,
  runReverification,
  runWatchChecks,
  sendOfficeReminder,
  updateChaseTemplate,
  updateFormation,
  waiveOfficeRequest,
} from "@/server/mainstream/service";

/**
 * Pakiet automatyzacji klasy mainstream (docs/MAINSTREAM_AUTOMATION.md).
 *
 * GET  ?organizationId=            przegląd modułów organizacji
 * GET  ?view=takeovers             propozycje przejęć użytkownika
 * GET  ?view=office&period=        braki dokumentów klientów biura
 * POST actions: takeover-fetch | takeover-accept | takeover-reject |
 *      opening-create | opening-post | formation-create |
 *      formation-update | formation-generate | formation-filed |
 *      watch-add | watch-check | alert-ack | reverify-run |
 *      monthclose-prepare | monthclose-approve | monthclose-reject |
 *      hr-flow-create | pit-prefill | office-remind | office-waive
 *
 * Automatyzacja przygotowuje i proponuje; skutki prawne i finansowe
 * zawsze akceptuje człowiek (przyjęcie propozycji, zaksięgowanie sald,
 * zatwierdzenie paczki zamknięcia miesiąca).
 */

export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const view = params.get("view");

  if (view === "takeovers" || view === "office") {
    const user = await currentUser(pool);
    if (!user) return await jsonError(401, "Nie jesteś zalogowany.");
    if (view === "takeovers") {
      return NextResponse.json(
        await localizePayload({ takeovers: await listTakeovers(pool, user.id) }),
      );
    }
    const period =
      params.get("period") ?? new Date().toISOString().slice(0, 7);
    try {
      const clients = await refreshOfficeRequests(pool, user.id, period);
      return NextResponse.json(await localizePayload({ period, clients }));
    } catch (error) {
      if (error instanceof AutomationError) {
        return await jsonError(error.status, error.message);
      }
      throw error;
    }
  }

  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "automation:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const [openingBalances, formations, watches, alerts, reverifications,
    monthClose, hrFlows, counterparties, employees] = await Promise.all([
    listOpeningBalances(pool, orgId),
    listFormations(pool, orgId),
    listWatches(pool, orgId),
    listChangeAlerts(pool, orgId),
    listReverificationRuns(pool, orgId),
    listMonthClosePackages(pool, orgId),
    listHrFlows(pool, orgId),
    pool.query(
      `select id, name, nip, krs from counterparties
        where organization_id = $1 and merged_into_id is null
        order by name limit 500`,
      [orgId],
    ),
    pool.query(
      `select id, first_name, last_name, status from employees
        where organization_id = $1 order by last_name, first_name limit 500`,
      [orgId],
    ),
  ]);
  return NextResponse.json(
    await localizePayload({
      openingBalances,
      formations,
      watches,
      alerts,
      reverifications,
      monthClose,
      hrFlows,
      counterparties: (
        counterparties.rows as Record<string, unknown>[]
      ).map((row) => ({
        id: row.id, name: row.name, nip: row.nip, krs: row.krs,
      })),
      employees: (employees.rows as Record<string, unknown>[]).map((row) => ({
        id: row.id,
        name: `${row.first_name as string} ${row.last_name as string}`,
        status: row.status,
      })),
    }),
  );
});

const USER_ACTIONS = new Set([
  "takeover-fetch",
  "takeover-accept",
  "takeover-reject",
  "office-remind",
  "office-waive",
  "template-list",
  "template-create",
  "template-update",
  "template-delete",
]);

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Nieprawidłowe dane JSON.");
  const action = typeof body.action === "string" ? body.action : "";

  try {
    if (USER_ACTIONS.has(action)) {
      const user = await currentUser(pool);
      if (!user) return await jsonError(401, "Nie jesteś zalogowany.");
      if (action === "takeover-fetch") {
        const view = await fetchTakeover(pool, user.id, {
          lookupKind: typeof body.lookupKind === "string" ? body.lookupKind : "",
          value: typeof body.value === "string" ? body.value : "",
        });
        return NextResponse.json(await localizePayload({ takeover: view }));
      }
      if (action === "takeover-accept") {
        const result = await acceptTakeover(pool, user.id, {
          proposalId: typeof body.proposalId === "string" ? body.proposalId : "",
          taxRegime: typeof body.taxRegime === "string" ? body.taxRegime : undefined,
        });
        return NextResponse.json(await localizePayload(result), { status: 201 });
      }
      if (action === "takeover-reject") {
        await rejectTakeover(
          pool, user.id,
          typeof body.proposalId === "string" ? body.proposalId : "",
        );
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      if (action === "office-remind") {
        const view = await sendOfficeReminder(
          pool, user.id,
          typeof body.requestId === "string" ? body.requestId : "",
          body.channel === "manual" ? "manual" : "email",
          typeof body.templateId === "string" && body.templateId
            ? body.templateId
            : undefined,
        );
        return NextResponse.json(await localizePayload({ request: view }));
      }
      if (action === "template-list") {
        const templates = await listChaseTemplates(pool, user.id);
        return NextResponse.json(await localizePayload({ templates }));
      }
      if (action === "template-create") {
        const template = await createChaseTemplate(pool, user.id, body);
        return NextResponse.json(await localizePayload({ template }), { status: 201 });
      }
      if (action === "template-update") {
        const template = await updateChaseTemplate(
          pool, user.id,
          typeof body.templateId === "string" ? body.templateId : "",
          body,
        );
        return NextResponse.json(await localizePayload({ template }));
      }
      if (action === "template-delete") {
        await deleteChaseTemplate(
          pool, user.id,
          typeof body.templateId === "string" ? body.templateId : "",
        );
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      if (action === "office-waive") {
        await waiveOfficeRequest(
          pool, user.id,
          typeof body.requestId === "string" ? body.requestId : "",
        );
        return NextResponse.json(await localizePayload({ ok: true }));
      }
    }

    const guard = await guardOrganization(
      pool, body.organizationId, "automation:manage",
    );
    if (!guard.ok) return guard.response;
    const organizationId = body.organizationId as string;
    const userId = guard.user.id;
    const str = (value: unknown): string =>
      typeof value === "string" ? value : "";

    switch (action) {
      case "opening-create": {
        const lines = Array.isArray(body.lines)
          ? body.lines.map((raw) => {
              const line = (raw ?? {}) as Record<string, unknown>;
              return {
                accountCode: str(line.accountCode),
                side: line.side === "credit" ? ("credit" as const) : ("debit" as const),
                amountMinor:
                  typeof line.amountMinor === "number"
                    ? Math.floor(line.amountMinor)
                    : 0,
                label: typeof line.label === "string" ? line.label : null,
              };
            })
          : [];
        const view = await createOpeningBalance(pool, organizationId, userId, {
          asOfDate: str(body.asOfDate),
          lines,
          evidenceDocumentId:
            typeof body.evidenceDocumentId === "string" && body.evidenceDocumentId
              ? body.evidenceDocumentId
              : null,
        });
        return NextResponse.json(await localizePayload({ openingBalance: view }), { status: 201 });
      }
      case "opening-post": {
        const view = await postOpeningBalance(
          pool, organizationId, userId, str(body.setId),
        );
        return NextResponse.json(await localizePayload({ openingBalance: view }));
      }
      case "formation-create": {
        const view = await createFormation(
          pool, organizationId, userId, body as Record<string, unknown>,
        );
        return NextResponse.json(await localizePayload({ formation: view }), { status: 201 });
      }
      case "formation-update": {
        const view = await updateFormation(
          pool, organizationId, userId, str(body.formationId),
          body as Record<string, unknown>,
        );
        return NextResponse.json(await localizePayload({ formation: view }));
      }
      case "formation-generate": {
        const view = await generateFormationPackage(
          pool, organizationId, userId, str(body.formationId),
        );
        return NextResponse.json(await localizePayload({ formation: view }));
      }
      case "formation-filed": {
        const view = await markFormationFiled(
          pool, organizationId, str(body.formationId), str(body.note),
        );
        return NextResponse.json(await localizePayload({ formation: view }));
      }
      case "watch-add": {
        const view = await addWatch(
          pool, organizationId, userId, str(body.counterpartyId),
        );
        return NextResponse.json(await localizePayload({ watch: view }), { status: 201 });
      }
      case "watch-check": {
        const result = await runWatchChecks(pool, organizationId);
        return NextResponse.json(await localizePayload(result));
      }
      case "alert-ack": {
        await ackChangeAlert(pool, organizationId, str(body.alertId));
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      case "reverify-run": {
        const run = await runReverification(pool, organizationId, userId, "manual");
        return NextResponse.json(await localizePayload({ run }));
      }
      case "monthclose-prepare": {
        const view = await prepareMonthClosePackage(
          pool, organizationId, userId,
          str(body.period) || new Date().toISOString().slice(0, 7),
        );
        return NextResponse.json(await localizePayload({ monthClose: view }));
      }
      case "monthclose-approve": {
        const view = await approveMonthClosePackage(
          pool, organizationId, userId, str(body.packageId),
        );
        return NextResponse.json(await localizePayload({ monthClose: view }));
      }
      case "monthclose-reject": {
        await rejectMonthClosePackage(pool, organizationId, str(body.packageId));
        return NextResponse.json(await localizePayload({ ok: true }));
      }
      case "hr-flow-create": {
        const view = await createHrFlow(pool, organizationId, userId, {
          kind: body.kind === "offboarding" ? "offboarding" : "onboarding",
          employeeId:
            typeof body.employeeId === "string" && body.employeeId
              ? body.employeeId
              : null,
          employeeName: str(body.employeeName),
          startDate: str(body.startDate),
        });
        return NextResponse.json(await localizePayload({ hrFlow: view }), { status: 201 });
      }
      case "pit-prefill": {
        const result = await prefillAnnualPit(pool, organizationId, userId, {
          year: typeof body.year === "number" ? Math.floor(body.year) : 0,
          form: typeof body.form === "string" ? body.form : undefined,
        });
        return NextResponse.json(await localizePayload(result));
      }
      default:
        return await jsonError(400, "Nieznana akcja.");
    }
  } catch (error) {
    if (error instanceof AutomationError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
