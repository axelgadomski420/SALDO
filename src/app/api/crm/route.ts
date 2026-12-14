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
  CrmError,
  addBankAccount,
  addContact,
  applyRegistryFetch,
  checkBankAccountWhitelist,
  createActivity,
  createCounterparty,
  createOpportunity,
  fetchRegistryByNip,
  getCounterparty360,
  gusConfig,
  importCounterpartiesCsv,
  listActivities,
  listCounterparties,
  listOpportunities,
  mergeCounterparties,
  syncCounterpartiesFromDocuments,
  updateActivityStatus,
  updateCounterparty,
  updateOpportunity,
  verifyCounterparty,
  verifyCounterpartyCombined,
  type CounterpartyInput,
  type VerificationSource,
} from "@/server/crm/service";
import { withApiErrors } from "@/server/apiErrors";

/**
 * CRM / counterparties.
 * GET  /api/crm?organizationId=            list + activities + pipeline
 * GET  /api/crm?organizationId=&id=        counterparty 360 card
 * POST actions: create | update | merge | import-csv | sync-documents |
 *      contact-add | account-add | verify | account-check |
 *      activity-create | activity-status |
 *      opportunity-create | opportunity-update
 * Registry verification stores evidence (white list requestId, VIES
 * consultation number); GUS without a key is explicitly not_configured.
 */
export const GET = withApiErrors(async function GET(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const params = new URL(request.url).searchParams;
  const organizationId = params.get("organizationId");
  const guard = await guardOrganization(pool, organizationId, "crm:read");
  if (!guard.ok) return guard.response;
  const orgId = organizationId as string;
  const id = params.get("id");
  if (id) {
    const card = await getCounterparty360(pool, orgId, id);
    if (!card) return await jsonError(404, "Nie znaleziono kontrahenta.");
    return NextResponse.json(await localizePayload(card));
  }
  const [counterparties, activities, pipeline] = await Promise.all([
    listCounterparties(pool, orgId, {
      q: params.get("q") ?? undefined,
      kind: params.get("kind") ?? undefined,
      segment: params.get("segment") ?? undefined,
      tag: params.get("tag") ?? undefined,
    }),
    listActivities(pool, orgId),
    listOpportunities(pool, orgId),
  ]);
  return NextResponse.json(
    await localizePayload({
      counterparties, activities,
      opportunities: pipeline.opportunities, pipeline: pipeline.summary,
      gusConfigured: gusConfig().configured,
      gusEnvironment: gusConfig().environment,
    }),
  );
});

const str = (body: Record<string, unknown>, field: string): string =>
  typeof body[field] === "string" ? (body[field] as string) : "";
const optStr = (body: Record<string, unknown>, field: string): string | null =>
  typeof body[field] === "string" && body[field] ? (body[field] as string) : null;
const optNum = (body: Record<string, unknown>, field: string): number | null =>
  typeof body[field] === "number" && Number.isFinite(body[field] as number)
    ? (body[field] as number)
    : null;

function counterpartyInput(body: Record<string, unknown>): CounterpartyInput {
  const tagsRaw = body.tags;
  return {
    kind: (optStr(body, "kind") as CounterpartyInput["kind"]) ?? undefined,
    name: str(body, "name"),
    nip: optStr(body, "nip"),
    vatEu: optStr(body, "vatEu"),
    regon: optStr(body, "regon"),
    krs: optStr(body, "krs"),
    legalForm: optStr(body, "legalForm"),
    country: optStr(body, "country"),
    addressLine1: optStr(body, "addressLine1"),
    addressLine2: optStr(body, "addressLine2"),
    postalCode: optStr(body, "postalCode"),
    city: optStr(body, "city"),
    email: optStr(body, "email"),
    phone: optStr(body, "phone"),
    website: optStr(body, "website"),
    tags: Array.isArray(tagsRaw)
      ? tagsRaw.filter((t): t is string => typeof t === "string")
      : str(body, "tags")
        ? str(body, "tags").split(",").map((t) => t.trim()).filter(Boolean)
        : [],
    segment: optStr(body, "segment"),
    paymentTermsDays: optNum(body, "paymentTermsDays"),
    creditLimitMinor: optNum(body, "creditLimitMinor"),
    creditLimitMode:
      body.creditLimitMode === "block" ? "block" : "warn",
    notes: optStr(body, "notes"),
  };
}

export const POST = withApiErrors(async function POST(request: Request) {
  const pool = getPool();
  if (!pool) return await databaseNotConfigured();
  const body = await readJsonBody(request);
  if (!body) return await jsonError(400, "Oczekiwano danych JSON.");
  const guard = await guardOrganization(pool, body.organizationId, "crm:manage");
  if (!guard.ok) return guard.response;
  const organizationId = body.organizationId as string;
  const actorUserId = guard.user.id;
  try {
    switch (body.action) {
      case "create": {
        const counterparty = await createCounterparty(
          pool, organizationId, actorUserId, counterpartyInput(body),
        );
        return NextResponse.json(
          await localizePayload({ counterparty }), { status: 201 },
        );
      }
      case "update": {
        const counterparty = await updateCounterparty(
          pool, organizationId, actorUserId, str(body, "id"),
          counterpartyInput(body),
        );
        return NextResponse.json(await localizePayload({ counterparty }));
      }
      case "merge": {
        const counterparty = await mergeCounterparties(
          pool, organizationId, actorUserId,
          str(body, "sourceId"), str(body, "targetId"),
        );
        return NextResponse.json(await localizePayload({ counterparty }));
      }
      case "import-csv": {
        const result = await importCounterpartiesCsv(
          pool, organizationId, actorUserId, str(body, "csv"),
        );
        return NextResponse.json(await localizePayload({ result }));
      }
      case "sync-documents": {
        const result = await syncCounterpartiesFromDocuments(pool, organizationId);
        return NextResponse.json(await localizePayload({ result }));
      }
      case "contact-add": {
        const contact = await addContact(
          pool, organizationId, str(body, "counterpartyId"),
          {
            name: str(body, "name"), role: optStr(body, "role"),
            email: optStr(body, "email"), phone: optStr(body, "phone"),
            isPrimary: body.isPrimary === true,
          },
        );
        return NextResponse.json(
          await localizePayload({ contact }), { status: 201 },
        );
      }
      case "account-add": {
        const account = await addBankAccount(
          pool, organizationId, str(body, "counterpartyId"),
          {
            iban: str(body, "iban"), bankName: optStr(body, "bankName"),
            currency: optStr(body, "currency"),
          },
        );
        return NextResponse.json(
          await localizePayload({ account }), { status: 201 },
        );
      }
      case "verify": {
        const result = await verifyCounterparty(
          pool, organizationId, actorUserId, str(body, "counterpartyId"),
          str(body, "source") as VerificationSource,
          { force: body.force === true },
        );
        return NextResponse.json(await localizePayload({ result }));
      }
      case "gus-fetch": {
        const fetch = await fetchRegistryByNip(
          pool, organizationId, actorUserId,
          {
            nip: str(body, "nip"),
            counterpartyId: optStr(body, "counterpartyId"),
          },
        );
        return NextResponse.json(await localizePayload({ fetch }));
      }
      case "gus-apply": {
        const result = await applyRegistryFetch(
          pool, organizationId, actorUserId,
          {
            fetchId: str(body, "fetchId"),
            counterpartyId: optStr(body, "counterpartyId"),
            createCounterparty: body.createCounterparty === true,
            forOrganization: body.forOrganization === true,
            kind: (optStr(body, "kind") as CounterpartyInput["kind"]) ??
              undefined,
          },
        );
        return NextResponse.json(await localizePayload({ result }));
      }
      case "verify-combined": {
        const combined = await verifyCounterpartyCombined(
          pool, organizationId, actorUserId, str(body, "counterpartyId"),
          { force: body.force === true },
        );
        return NextResponse.json(await localizePayload({ combined }));
      }
      case "account-check": {
        const result = await checkBankAccountWhitelist(
          pool, organizationId, str(body, "counterpartyId"),
          str(body, "accountId"),
        );
        return NextResponse.json(await localizePayload({ result }));
      }
      case "activity-create": {
        const activity = await createActivity(
          pool, organizationId, actorUserId,
          {
            counterpartyId: optStr(body, "counterpartyId"),
            kind: str(body, "kind") || "task",
            title: str(body, "title"), body: optStr(body, "body"),
            dueAt: optStr(body, "dueAt"),
          },
        );
        return NextResponse.json(
          await localizePayload({ activity }), { status: 201 },
        );
      }
      case "activity-status": {
        const activity = await updateActivityStatus(
          pool, organizationId, str(body, "id"), str(body, "status"),
        );
        return NextResponse.json(await localizePayload({ activity }));
      }
      case "opportunity-create": {
        const opportunity = await createOpportunity(
          pool, organizationId, actorUserId,
          {
            counterpartyId: optStr(body, "counterpartyId"),
            title: str(body, "title"), stage: optStr(body, "stage") ?? undefined,
            valueMinor: optNum(body, "valueMinor") ?? 0,
            currency: optStr(body, "currency") ?? undefined,
            probabilityPct: optNum(body, "probabilityPct"),
            expectedCloseDate: optStr(body, "expectedCloseDate"),
          },
        );
        return NextResponse.json(
          await localizePayload({ opportunity }), { status: 201 },
        );
      }
      case "opportunity-update": {
        const opportunity = await updateOpportunity(
          pool, organizationId, str(body, "id"),
          {
            stage: optStr(body, "stage") ?? undefined,
            valueMinor: optNum(body, "valueMinor") ?? undefined,
            probabilityPct: optNum(body, "probabilityPct"),
            expectedCloseDate: optStr(body, "expectedCloseDate"),
            salesOrderId: optStr(body, "salesOrderId"),
            salesInvoiceId: optStr(body, "salesInvoiceId"),
            lostReason: optStr(body, "lostReason"),
          },
        );
        return NextResponse.json(await localizePayload({ opportunity }));
      }
      default:
        return await jsonError(400, "Nieznana akcja CRM.");
    }
  } catch (error) {
    if (error instanceof CrmError) {
      return await jsonError(error.status, error.message);
    }
    throw error;
  }
});
