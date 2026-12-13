/**
 * SALDO FIXED ASSETS service — register, OT/LT documents, monthly
 * depreciation materialisation and posting proposals.
 *
 * Booking never happens here: acquisition, monthly book depreciation and
 * disposal produce posting PROPOSALS (human approval or a Stage IV
 * post-proposal mandate books them). Tax write-offs materialise as
 * depreciation_entries the Tax Engine reads; a purchase invoice accepted
 * as a fixed asset leaves documented costs so the value is not expensed
 * twice (once as purchase, once as depreciation).
 */
import type { Pool, PoolClient } from "pg";
import {
  DE_MINIMIS_ONE_OFF_LIMIT_MINOR,
  FACTORY_NEW_LIMIT_MINOR,
  depreciationSchedule,
  disposalResultMinor,
  oneOffEligibility,
  validateAssetInput,
  valueAsOf,
  type AssetEventInput,
  type DepreciationMethod,
  type DepreciationTrackInput,
} from "@/domain/fixedAssets";
import { appendAudit } from "@/server/audit";
import { seedAccounts } from "@/server/accounting/service";
import { storeDocumentBytes } from "@/server/documents/ingest";

type Queryable = Pool | PoolClient;

export interface FixedAssetView {
  readonly id: string;
  readonly inventoryNumber: string;
  readonly name: string;
  readonly assetKind: string;
  readonly kstSymbol: string;
  readonly commissionedDate: string;
  readonly acquisitionDate: string | null;
  readonly initialValueMinor: number;
  readonly sourceDocumentId: string | null;
  readonly sourceEvidenceId: string | null;
  readonly otDocumentId: string | null;
  readonly location: string | null;
  readonly responsiblePerson: string | null;
  readonly factoryNew: boolean;
  readonly passengerCar: boolean;
  readonly taxMethod: DepreciationMethod;
  readonly taxRateBps: number;
  readonly taxCoefficientX100: number;
  readonly taxPeriodMonths: number | null;
  readonly oneOffRoute: string | null;
  readonly rateJustification: string | null;
  readonly bookMethod: DepreciationMethod;
  readonly bookRateBps: number;
  readonly bookPeriodMonths: number | null;
  readonly bookResidualMinor: number;
  readonly status: string;
  readonly disposedDate: string | null;
  readonly disposalProceedsMinor: number | null;
  readonly taxAccumulatedMinor: number;
  readonly taxNetMinor: number;
  readonly bookAccumulatedMinor: number;
  readonly bookNetMinor: number;
  readonly createdAt: string;
}

function dateText(value: unknown): string | null {
  if (!value) return null;
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
}

async function loadEvents(
  db: Queryable,
  organizationId: string,
  assetId: string,
): Promise<AssetEventInput[]> {
  const { rows } = await db.query(
    `select kind, event_date::text as event_date, amount_minor, until_period
       from fixed_asset_events
      where organization_id = $1 and asset_id = $2
      order by event_date, created_at`,
    [organizationId, assetId],
  );
  return rows.map((row) => ({
    kind: row.kind as AssetEventInput["kind"],
    date: row.event_date as string,
    amountMinor: row.amount_minor === null ? undefined : Number(row.amount_minor),
    untilPeriod: (row.until_period as string | null) ?? null,
  }));
}

function trackOf(
  row: Record<string, unknown>,
  track: "tax" | "book",
): DepreciationTrackInput {
  if (track === "tax") {
    return {
      method: row.tax_method as DepreciationMethod,
      rateBps: Number(row.tax_rate_bps),
      coefficientX100: Number(row.tax_coefficient_x100),
      periodMonths:
        row.tax_period_months === null ? null : Number(row.tax_period_months),
    };
  }
  return {
    method: row.book_method as DepreciationMethod,
    rateBps: Number(row.book_rate_bps),
    periodMonths:
      row.book_period_months === null ? null : Number(row.book_period_months),
    residualMinor: Number(row.book_residual_minor),
  };
}

async function toView(
  db: Queryable,
  organizationId: string,
  row: Record<string, unknown>,
  asOfPeriod: string,
): Promise<FixedAssetView> {
  const events = await loadEvents(db, organizationId, row.id as string);
  const base = {
    initialValueMinor: Number(row.initial_value_minor),
    commissionedDate: dateText(row.commissioned_date) as string,
    events,
  };
  const tax = valueAsOf({ ...base, track: trackOf(row, "tax") }, asOfPeriod);
  const book = valueAsOf({ ...base, track: trackOf(row, "book") }, asOfPeriod);
  return {
    id: row.id as string,
    inventoryNumber: row.inventory_number as string,
    name: row.name as string,
    assetKind: row.asset_kind as string,
    kstSymbol: row.kst_symbol as string,
    commissionedDate: base.commissionedDate,
    acquisitionDate: dateText(row.acquisition_date),
    initialValueMinor: tax.initialValueMinor,
    sourceDocumentId: (row.source_document_id as string | null) ?? null,
    sourceEvidenceId: (row.source_evidence_id as string | null) ?? null,
    otDocumentId: (row.ot_document_id as string | null) ?? null,
    location: (row.location as string | null) ?? null,
    responsiblePerson: (row.responsible_person as string | null) ?? null,
    factoryNew: Boolean(row.factory_new),
    passengerCar: Boolean(row.passenger_car),
    taxMethod: row.tax_method as DepreciationMethod,
    taxRateBps: Number(row.tax_rate_bps),
    taxCoefficientX100: Number(row.tax_coefficient_x100),
    taxPeriodMonths:
      row.tax_period_months === null ? null : Number(row.tax_period_months),
    oneOffRoute: (row.one_off_route as string | null) ?? null,
    rateJustification: (row.rate_justification as string | null) ?? null,
    bookMethod: row.book_method as DepreciationMethod,
    bookRateBps: Number(row.book_rate_bps),
    bookPeriodMonths:
      row.book_period_months === null ? null : Number(row.book_period_months),
    bookResidualMinor: Number(row.book_residual_minor),
    status: row.status as string,
    disposedDate: dateText(row.disposed_date),
    disposalProceedsMinor:
      row.disposal_proceeds_minor === null
        ? null
        : Number(row.disposal_proceeds_minor),
    taxAccumulatedMinor: tax.accumulatedMinor,
    taxNetMinor: tax.netBookValueMinor,
    bookAccumulatedMinor: book.accumulatedMinor,
    bookNetMinor: book.netBookValueMinor,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

export async function listAssets(
  pool: Pool,
  organizationId: string,
): Promise<FixedAssetView[]> {
  const asOf = new Date().toISOString().slice(0, 7);
  const { rows } = await pool.query(
    `select * from fixed_assets where organization_id = $1
      order by commissioned_date, inventory_number`,
    [organizationId],
  );
  const views: FixedAssetView[] = [];
  for (const row of rows) views.push(await toView(pool, organizationId, row, asOf));
  return views;
}

export async function getAsset(
  pool: Pool,
  organizationId: string,
  assetId: string,
): Promise<(FixedAssetView & {
  taxSchedule: ReturnType<typeof depreciationSchedule>;
  bookSchedule: ReturnType<typeof depreciationSchedule>;
  events: readonly Record<string, unknown>[];
}) | null> {
  const { rows } = await pool.query(
    `select * from fixed_assets where organization_id = $1 and id = $2`,
    [organizationId, assetId],
  );
  if (!rows[0]) return null;
  const row = rows[0] as Record<string, unknown>;
  const view = await toView(pool, organizationId, row, new Date().toISOString().slice(0, 7));
  const events = await loadEvents(pool, organizationId, assetId);
  const base = {
    initialValueMinor: Number(row.initial_value_minor),
    commissionedDate: view.commissionedDate,
    events,
  };
  const eventRows = await pool.query(
    `select id, kind, event_date::text as event_date, amount_minor,
            until_period, description, document_id, created_at
       from fixed_asset_events
      where organization_id = $1 and asset_id = $2
      order by event_date, created_at`,
    [organizationId, assetId],
  );
  return {
    ...view,
    taxSchedule: depreciationSchedule({ ...base, track: trackOf(row, "tax") }),
    bookSchedule: depreciationSchedule({ ...base, track: trackOf(row, "book") }),
    events: eventRows.rows.map((r) => ({
      id: r.id as string,
      kind: r.kind as string,
      date: r.event_date as string,
      amountMinor: r.amount_minor === null ? null : Number(r.amount_minor),
      untilPeriod: (r.until_period as string | null) ?? null,
      description: (r.description as string | null) ?? null,
      documentId: (r.document_id as string | null) ?? null,
    })),
  };
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function protocolXml(
  root: string,
  fields: readonly (readonly [string, string])[],
): Uint8Array {
  const body = fields
    .map(([key, value]) => `  <${key}>${xmlEscape(value)}</${key}>`)
    .join("\n");
  return new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8"?>\n<${root}>\n${body}\n</${root}>\n`,
  );
}

async function insertProposal(
  db: Queryable,
  input: {
    organizationId: string;
    sourceType: string;
    sourceId: string;
    sourceKey: string;
    period: string;
    entryDate: string;
    description: string;
    lines: readonly { accountCode: string; debitMinor: number; creditMinor: number }[];
    justification: string;
    evidence: readonly Record<string, unknown>[];
  },
): Promise<string | null> {
  const debit = input.lines.reduce((s, l) => s + l.debitMinor, 0);
  const credit = input.lines.reduce((s, l) => s + l.creditMinor, 0);
  if (debit !== credit || debit <= 0) return null;
  const { rows } = await db.query(
    `insert into posting_proposals
       (organization_id, source_type, source_id, source_key, period,
        entry_date, description, lines, justification, evidence, confidence,
        counterparty_key, counterparty_label, cost_account_code)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,null,null,null)
     on conflict (organization_id, source_key)
       where status in ('proposed', 'approved', 'posted') do nothing
     returning id`,
    [
      input.organizationId,
      input.sourceType,
      input.sourceId,
      input.sourceKey,
      input.period,
      input.entryDate,
      input.description,
      JSON.stringify(input.lines),
      input.justification,
      JSON.stringify(input.evidence),
    ],
  );
  if (rows[0]) return rows[0].id as string;
  const existing = await db.query(
    `select id from posting_proposals
      where organization_id = $1 and source_key = $2
        and status in ('proposed', 'approved', 'posted')`,
    [input.organizationId, input.sourceKey],
  );
  return (existing.rows[0]?.id as string | undefined) ?? null;
}

export interface CreateAssetInput {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly name: string;
  readonly assetKind?: string;
  readonly kstSymbol?: string;
  readonly commissionedDate: string;
  readonly acquisitionDate?: string | null;
  readonly initialValueMinor: number;
  readonly sourceDocumentId?: string | null;
  readonly location?: string | null;
  readonly responsiblePerson?: string | null;
  readonly factoryNew?: boolean;
  readonly passengerCar?: boolean;
  readonly smallTaxpayerOrStarting?: boolean;
  readonly taxMethod: DepreciationMethod;
  readonly taxRateBps: number;
  readonly taxCoefficientX100?: number;
  readonly taxPeriodMonths?: number | null;
  readonly rateJustification?: string | null;
  readonly bookMethod?: DepreciationMethod;
  readonly bookRateBps?: number;
  readonly bookPeriodMonths?: number | null;
  readonly bookResidualMinor?: number;
}

export async function createAsset(
  pool: Pool,
  input: CreateAssetInput,
): Promise<FixedAssetView> {
  const error = validateAssetInput({
    name: input.name,
    initialValueMinor: input.initialValueMinor,
    commissionedDate: input.commissionedDate,
    taxMethod: input.taxMethod,
    taxRateBps: input.taxRateBps,
    rateJustification: input.rateJustification ?? null,
    kstSymbol: input.kstSymbol ?? "",
  });
  if (error) throw new Error(error);

  let oneOffRoute: string | null = null;
  if (input.taxMethod === "one-off") {
    const eligibility = oneOffEligibility({
      initialValueMinor: input.initialValueMinor,
      kstSymbol: input.kstSymbol ?? "",
      factoryNew: Boolean(input.factoryNew),
      smallTaxpayerOrStarting: Boolean(input.smallTaxpayerOrStarting),
      passengerCar: Boolean(input.passengerCar),
    });
    if (!eligibility.eligible) throw new Error(eligibility.reason);
    oneOffRoute = eligibility.route;
    // Annual limit consumption for the two capped routes.
    const year = input.commissionedDate.slice(0, 4);
    const limit =
      oneOffRoute === "factory-new"
        ? FACTORY_NEW_LIMIT_MINOR
        : oneOffRoute === "de-minimis"
          ? (DE_MINIMIS_ONE_OFF_LIMIT_MINOR[Number(year)] ?? null)
          : null;
    if (limit !== null) {
      const { rows } = await pool.query(
        `select coalesce(sum(initial_value_minor), 0) as used
           from fixed_assets
          where organization_id = $1 and one_off_route = $2
            and extract(year from commissioned_date) = $3`,
        [input.organizationId, oneOffRoute, Number(year)],
      );
      const used = Number(rows[0].used);
      if (used + input.initialValueMinor > limit) {
        throw new Error(
          `Przekroczony roczny limit odpisu jednorazowego (${oneOffRoute}): wykorzystano ${used} gr z ${limit} gr w ${year} r. Wybierz metodę liniową albo degresywną.`,
        );
      }
    } else if (oneOffRoute === "de-minimis") {
      throw new Error(
        `Brak zweryfikowanego limitu de minimis dla roku ${year} — SALDO nie zgaduje przeliczenia 50 000 euro.`,
      );
    }
  }

  let sourceEvidenceId: string | null = null;
  if (input.sourceDocumentId) {
    const { rows } = await pool.query(
      `select evidence_id from documents
        where organization_id = $1 and id = $2`,
      [input.organizationId, input.sourceDocumentId],
    );
    if (!rows[0]) throw new Error("Nie znaleziono dokumentu źródłowego.");
    sourceEvidenceId = rows[0].evidence_id as string;
    const duplicate = await pool.query(
      `select id from fixed_assets
        where organization_id = $1 and source_document_id = $2`,
      [input.organizationId, input.sourceDocumentId],
    );
    if (duplicate.rows[0]) {
      throw new Error("Ten dokument zakupowy jest już przyjęty jako środek trwały.");
    }
  }

  await seedAccounts(pool, input.organizationId);
  const client = await pool.connect();
  let assetId: string;
  let inventoryNumber: string;
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `fixed-assets:${input.organizationId}`,
    ]);
    const year = input.commissionedDate.slice(0, 4);
    const count = await client.query(
      `select count(*)::int as n from fixed_assets where organization_id = $1`,
      [input.organizationId],
    );
    inventoryNumber = `ST/${year}/${Number(count.rows[0].n) + 1}`;
    const { rows } = await client.query(
      `insert into fixed_assets
         (organization_id, inventory_number, name, asset_kind, kst_symbol,
          commissioned_date, acquisition_date, initial_value_minor,
          source_document_id, source_evidence_id, location,
          responsible_person, factory_new, passenger_car, tax_method,
          tax_rate_bps, tax_coefficient_x100, tax_period_months,
          one_off_route, rate_justification, book_method, book_rate_bps,
          book_period_months, book_residual_minor, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
               $18,$19,$20,$21,$22,$23,$24,$25)
       returning id`,
      [
        input.organizationId,
        inventoryNumber,
        input.name.trim(),
        input.assetKind === "intangible" ? "intangible" : "fixed-asset",
        input.kstSymbol ?? "",
        input.commissionedDate,
        input.acquisitionDate ?? null,
        input.initialValueMinor,
        input.sourceDocumentId ?? null,
        sourceEvidenceId,
        input.location ?? null,
        input.responsiblePerson ?? null,
        Boolean(input.factoryNew),
        Boolean(input.passengerCar),
        input.taxMethod,
        input.taxRateBps,
        input.taxCoefficientX100 ?? 200,
        input.taxPeriodMonths ?? null,
        oneOffRoute,
        input.rateJustification ?? null,
        input.bookMethod ?? input.taxMethod,
        input.bookRateBps ?? input.taxRateBps,
        input.bookPeriodMonths ?? input.taxPeriodMonths ?? null,
        input.bookResidualMinor ?? 0,
        input.actorUserId,
      ],
    );
    assetId = rows[0].id as string;
    // Acquisition proposal: Wn 010 Środki trwałe / Ma 201 Rozrachunki
    // z dostawcami (intangible: 020). Human/mandate books it.
    const assetAccount = input.assetKind === "intangible" ? "020" : "010";
    await insertProposal(client, {
      organizationId: input.organizationId,
      sourceType: "fixed-asset-acquisition",
      sourceId: assetId,
      sourceKey: `fixed-asset-acquisition:${assetId}`,
      period: input.commissionedDate.slice(0, 7),
      entryDate: input.commissionedDate,
      description: `Przyjęcie środka trwałego ${inventoryNumber}: ${input.name.trim()}`,
      lines: [
        { accountCode: assetAccount, debitMinor: input.initialValueMinor, creditMinor: 0 },
        { accountCode: "201", debitMinor: 0, creditMinor: input.initialValueMinor },
      ],
      justification:
        "Przyjęcie do ewidencji środków trwałych (OT); wartość początkowa netto, VAT naliczony rozliczany z faktury zakupowej.",
      evidence: sourceEvidenceId
        ? [{ kind: "document", id: input.sourceDocumentId, label: "Faktura zakupowa", evidenceId: sourceEvidenceId }]
        : [],
    });
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "fixed-asset.created",
      subject: inventoryNumber,
      occurredAt: new Date().toISOString(),
      details: {
        assetId,
        initialValueMinor: String(input.initialValueMinor),
        taxMethod: input.taxMethod,
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  // OT document through the evidence pipeline (XML protocol).
  const ot = await storeDocumentBytes(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    kind: "fixed-asset-ot",
    source: "generated",
    filename: `OT-${inventoryNumber.replaceAll("/", "-")}.xml`,
    bytes: protocolXml("ProtokolOT", [
      ["NumerInwentarzowy", inventoryNumber],
      ["Nazwa", input.name.trim()],
      ["SymbolKST", input.kstSymbol ?? ""],
      ["DataPrzyjecia", input.commissionedDate],
      ["WartoscPoczatkowaGrosze", String(input.initialValueMinor)],
      ["MetodaPodatkowa", input.taxMethod],
      ["StawkaPodatkowaBps", String(input.taxRateBps)],
      ["DokumentZrodlowyEvidenceId", sourceEvidenceId ?? ""],
      ["Lokalizacja", input.location ?? ""],
      ["OsobaOdpowiedzialna", input.responsiblePerson ?? ""],
    ]),
    auditAction: "fixed-asset.ot-generated",
    auditDetails: { assetId },
  });
  await pool.query(
    `update fixed_assets set ot_document_id = $3, updated_at = now()
      where organization_id = $1 and id = $2`,
    [input.organizationId, assetId, ot.id],
  );
  const view = await getAsset(pool, input.organizationId, assetId);
  return view as FixedAssetView;
}

/** Accept a confirmed purchase invoice as a fixed asset (one click). */
export async function createAssetFromPurchase(
  pool: Pool,
  input: Omit<CreateAssetInput, "initialValueMinor" | "sourceDocumentId"> & {
    documentId: string;
    initialValueMinor?: number;
  },
): Promise<FixedAssetView> {
  const { rows } = await pool.query(
    `select p.base_net_minor, p.net_minor, p.invoice_number, p.seller_name,
            p.issue_date::text as issue_date, p.review_status,
            p.extraction_status, d.evidence_id
       from purchase_invoice_data p
       join documents d on d.id = p.document_id
      where p.organization_id = $1 and p.document_id = $2`,
    [input.organizationId, input.documentId],
  );
  if (!rows[0]) throw new Error("Nie znaleziono faktury zakupowej.");
  const row = rows[0] as Record<string, unknown>;
  if (row.review_status !== "confirmed" || row.extraction_status !== "extracted") {
    throw new Error(
      "Faktura zakupowa musi być potwierdzona w kolejce weryfikacji, zanim stanie się środkiem trwałym.",
    );
  }
  const net = Number(row.base_net_minor ?? row.net_minor ?? 0);
  if (net <= 0) {
    throw new Error(
      "Faktura nie ma zweryfikowanej wartości netto w PLN — podaj wartość początkową ręcznie.",
    );
  }
  return createAsset(pool, {
    ...input,
    initialValueMinor: input.initialValueMinor ?? net,
    sourceDocumentId: input.documentId,
    acquisitionDate: input.acquisitionDate ?? (row.issue_date as string | null),
  });
}

export async function addAssetEvent(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    assetId: string;
    kind: "improvement" | "suspension";
    date: string;
    amountMinor?: number;
    untilPeriod?: string | null;
    description?: string | null;
  },
): Promise<void> {
  const asset = await getAsset(pool, input.organizationId, input.assetId);
  if (!asset) throw new Error("Nie znaleziono środka trwałego.");
  if (asset.status !== "active") {
    throw new Error("Środek jest już zdjęty z ewidencji.");
  }
  if (input.kind === "improvement" && !(input.amountMinor && input.amountMinor > 0)) {
    throw new Error("Ulepszenie wymaga dodatniej kwoty zwiększającej wartość początkową.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into fixed_asset_events
         (organization_id, asset_id, kind, event_date, amount_minor,
          until_period, description, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        input.organizationId,
        input.assetId,
        input.kind,
        input.date,
        input.amountMinor ?? null,
        input.untilPeriod ?? null,
        input.description ?? null,
        input.actorUserId,
      ],
    );
    // Future materialised write-offs are recomputed from the new plan;
    // past periods keep their booked facts.
    await client.query(
      `delete from depreciation_entries
        where organization_id = $1 and asset_id = $2 and period > $3
          and proposal_id is null`,
      [input.organizationId, input.assetId, input.date.slice(0, 7)],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `fixed-asset.${input.kind}`,
      subject: asset.inventoryNumber,
      occurredAt: new Date().toISOString(),
      details: { assetId: input.assetId, date: input.date },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function disposeAsset(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    assetId: string;
    kind: "disposal" | "liquidation";
    date: string;
    proceedsMinor?: number;
    description?: string | null;
  },
): Promise<{ resultTaxMinor: number; resultBookMinor: number }> {
  const asset = await getAsset(pool, input.organizationId, input.assetId);
  if (!asset) throw new Error("Nie znaleziono środka trwałego.");
  if (asset.status !== "active") throw new Error("Środek jest już zdjęty z ewidencji.");
  const proceeds = input.kind === "liquidation" ? 0 : (input.proceedsMinor ?? 0);
  // Materialise write-offs through the disposal month first.
  await runDepreciation(pool, input.organizationId, input.date.slice(0, 7), input.actorUserId);
  const fresh = await getAsset(pool, input.organizationId, input.assetId);
  // Net value AS OF the disposal month from the schedules — the register
  // view is as of today, which would overstate write-offs for a disposal
  // recorded in an earlier month.
  const disposalPeriod = input.date.slice(0, 7);
  const netAsOf = (
    schedule: readonly { period: string; netBookValueMinor: number }[],
  ): number => {
    const entries = schedule.filter((e) => e.period <= disposalPeriod);
    return entries.length > 0
      ? entries[entries.length - 1].netBookValueMinor
      : asset.initialValueMinor;
  };
  const taxNet = fresh ? netAsOf(fresh.taxSchedule) : asset.taxNetMinor;
  const bookNet = fresh ? netAsOf(fresh.bookSchedule) : asset.bookNetMinor;
  const resultTaxMinor = disposalResultMinor(proceeds, taxNet);
  const resultBookMinor = disposalResultMinor(proceeds, bookNet);

  const client = await pool.connect();
  try {
    await client.query("begin");
    // Future materialised write-offs (e.g. Tax Engine ran through the
    // current month) must not survive the disposal: reject their still
    // proposed postings and drop the entries after the disposal month.
    await client.query(
      `update posting_proposals set status = 'rejected',
              rejection_reason = 'Środek trwały zdjęty z ewidencji przed tym okresem'
        where organization_id = $1 and status = 'proposed'
          and id in (select proposal_id from depreciation_entries
                      where organization_id = $1 and asset_id = $2
                        and period > $3 and proposal_id is not null)`,
      [input.organizationId, input.assetId, disposalPeriod],
    );
    await client.query(
      `delete from depreciation_entries
        where organization_id = $1 and asset_id = $2 and period > $3`,
      [input.organizationId, input.assetId, disposalPeriod],
    );
    await client.query(
      `insert into fixed_asset_events
         (organization_id, asset_id, kind, event_date, amount_minor,
          description, created_by)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [
        input.organizationId,
        input.assetId,
        input.kind,
        input.date,
        proceeds,
        input.description ?? null,
        input.actorUserId,
      ],
    );
    await client.query(
      `update fixed_assets
          set status = $3, disposed_date = $4, disposal_proceeds_minor = $5,
              updated_at = now()
        where organization_id = $1 and id = $2`,
      [
        input.organizationId,
        input.assetId,
        input.kind === "disposal" ? "disposed" : "liquidated",
        input.date,
        proceeds,
      ],
    );
    // Book disposal proposal: remove gross + accumulated, recognise
    // proceeds and the result (760 other operating income / 761 costs).
    // Gross/accumulated as of the disposal month (schedule-based), so
    // the proposal balances even when write-offs were materialised
    // beyond the disposal month.
    const accumulated = fresh
      ? fresh.bookSchedule
          .filter((e) => e.period <= disposalPeriod)
          .reduce((sum, e) => sum + e.amountMinor, 0)
      : asset.bookAccumulatedMinor;
    const gross = bookNet + accumulated;
    const assetAccount = asset.assetKind === "intangible" ? "020" : "010";
    const lines = [
      { accountCode: "070", debitMinor: accumulated, creditMinor: 0 },
      ...(proceeds > 0
        ? [{ accountCode: "200", debitMinor: proceeds, creditMinor: 0 }]
        : []),
      ...(resultBookMinor < 0
        ? [{ accountCode: "761", debitMinor: -resultBookMinor, creditMinor: 0 }]
        : []),
      { accountCode: assetAccount, debitMinor: 0, creditMinor: gross },
      ...(resultBookMinor > 0
        ? [{ accountCode: "760", debitMinor: 0, creditMinor: resultBookMinor }]
        : []),
    ].filter((l) => l.debitMinor > 0 || l.creditMinor > 0);
    await insertProposal(client, {
      organizationId: input.organizationId,
      sourceType: "fixed-asset-disposal",
      sourceId: input.assetId,
      sourceKey: `fixed-asset-disposal:${input.assetId}`,
      period: input.date.slice(0, 7),
      entryDate: input.date,
      description: `${input.kind === "disposal" ? "Sprzedaż" : "Likwidacja"} środka trwałego ${asset.inventoryNumber}: ${asset.name}`,
      lines,
      justification:
        "Zdjęcie z ewidencji: wartość początkowa i umorzenie bilansowe, przychód ze zbycia i wynik na zbyciu (760/761).",
      evidence: [],
    });
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: `fixed-asset.${input.kind}`,
      subject: asset.inventoryNumber,
      occurredAt: new Date().toISOString(),
      details: {
        assetId: input.assetId,
        proceedsMinor: String(proceeds),
        resultBookMinor: String(resultBookMinor),
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const lt = await storeDocumentBytes(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    kind: input.kind === "disposal" ? "fixed-asset-disposal" : "fixed-asset-lt",
    source: "generated",
    filename: `${input.kind === "disposal" ? "Zbycie" : "LT"}-${asset.inventoryNumber.replaceAll("/", "-")}.xml`,
    bytes: protocolXml(
      input.kind === "disposal" ? "ProtokolZbycia" : "ProtokolLT",
      [
        ["NumerInwentarzowy", asset.inventoryNumber],
        ["Nazwa", asset.name],
        ["Data", input.date],
        ["PrzychodZeZbyciaGrosze", String(proceeds)],
        ["WartoscNettoBilansowaGrosze", String(bookNet)],
        ["WynikBilansowyGrosze", String(resultBookMinor)],
        ["WynikPodatkowyGrosze", String(resultTaxMinor)],
        ["Opis", input.description ?? ""],
      ],
    ),
    auditAction: `fixed-asset.${input.kind}-document`,
    auditDetails: { assetId: input.assetId },
  });
  await pool.query(
    `update fixed_assets set disposal_document_id = $3, updated_at = now()
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.assetId, lt.id],
  );
  return { resultTaxMinor, resultBookMinor };
}

export interface DepreciationRunResult {
  readonly period: string;
  readonly entriesCreated: number;
  readonly proposalsCreated: number;
  readonly taxTotalMinor: number;
  readonly bookTotalMinor: number;
}

/**
 * Materialise write-offs for every month up to `throughPeriod` that has
 * none yet, and create book posting proposals (Wn 400 / Ma 070) per
 * asset-month. Idempotent: existing entries/proposals are untouched.
 */
export async function runDepreciation(
  pool: Pool,
  organizationId: string,
  throughPeriod: string,
  actorUserId: string,
): Promise<DepreciationRunResult> {
  await seedAccounts(pool, organizationId);
  const { rows } = await pool.query(
    `select * from fixed_assets where organization_id = $1`,
    [organizationId],
  );
  let entriesCreated = 0;
  let proposalsCreated = 0;
  let taxTotalMinor = 0;
  let bookTotalMinor = 0;
  for (const row of rows) {
    const assetId = row.id as string;
    const events = await loadEvents(pool, organizationId, assetId);
    const base = {
      initialValueMinor: Number(row.initial_value_minor),
      commissionedDate: dateText(row.commissioned_date) as string,
      events,
    };
    for (const track of ["tax", "book"] as const) {
      const schedule = depreciationSchedule({ ...base, track: trackOf(row, track) });
      for (const entry of schedule) {
        if (entry.period > throughPeriod) break;
        const inserted = await pool.query(
          `insert into depreciation_entries
             (organization_id, asset_id, track, period, amount_minor,
              accumulated_minor, net_book_value_minor)
           values ($1,$2,$3,$4,$5,$6,$7)
           on conflict (organization_id, asset_id, track, period) do nothing
           returning id`,
          [
            organizationId,
            assetId,
            track,
            entry.period,
            entry.amountMinor,
            entry.accumulatedMinor,
            entry.netBookValueMinor,
          ],
        );
        if (inserted.rows[0]) {
          entriesCreated += 1;
          if (track === "tax") taxTotalMinor += entry.amountMinor;
          else bookTotalMinor += entry.amountMinor;
        }
        if (track === "book") {
          const entryRow = await pool.query(
            `select id, proposal_id from depreciation_entries
              where organization_id = $1 and asset_id = $2
                and track = 'book' and period = $3`,
            [organizationId, assetId, entry.period],
          );
          if (entryRow.rows[0] && !entryRow.rows[0].proposal_id) {
            const proposalId = await insertProposal(pool, {
              organizationId,
              sourceType: "fixed-asset-depreciation",
              sourceId: entryRow.rows[0].id as string,
              sourceKey: `fixed-asset-depreciation:${assetId}:${entry.period}`,
              period: entry.period,
              entryDate: `${entry.period}-28`,
              description: `Amortyzacja bilansowa ${entry.period}: ${row.inventory_number as string} ${row.name as string}`,
              lines: [
                { accountCode: "400", debitMinor: entry.amountMinor, creditMinor: 0 },
                { accountCode: "070", debitMinor: 0, creditMinor: entry.amountMinor },
              ],
              justification:
                "Miesięczny odpis amortyzacyjny bilansowy wg planu środka trwałego (ustawa o rachunkowości art. 32).",
              evidence: row.source_evidence_id
                ? [{ kind: "document", id: row.source_document_id, label: "Dokument źródłowy", evidenceId: row.source_evidence_id }]
                : [],
            });
            if (proposalId) {
              proposalsCreated += 1;
              await pool.query(
                `update depreciation_entries set proposal_id = $3
                  where organization_id = $1 and id = $2`,
                [organizationId, entryRow.rows[0].id, proposalId],
              );
            }
          }
        }
      }
    }
  }
  if (entriesCreated > 0 || proposalsCreated > 0) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await appendAudit(client, {
        organizationId,
        actor: actorUserId,
        action: "fixed-asset.depreciation-run",
        subject: throughPeriod,
        occurredAt: new Date().toISOString(),
        details: {
          entriesCreated: String(entriesCreated),
          proposalsCreated: String(proposalsCreated),
        },
      });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return {
    period: throughPeriod,
    entriesCreated,
    proposalsCreated,
    taxTotalMinor,
    bookTotalMinor,
  };
}

/** Tax depreciation booked in a period range (Tax Engine cost input). */
export async function taxDepreciationMinor(
  pool: Pool,
  organizationId: string,
  fromPeriod: string,
  toPeriod: string,
): Promise<number> {
  const { rows } = await pool.query(
    `select coalesce(sum(amount_minor), 0) as total
       from depreciation_entries
      where organization_id = $1 and track = 'tax'
        and period >= $2 and period <= $3`,
    [organizationId, fromPeriod, toPeriod],
  ).catch(() => ({ rows: [{ total: 0 }] }));
  return Number(rows[0].total);
}

/** Source documents accepted as assets (excluded from purchase costs). */
export async function assetSourceDocumentIds(
  pool: Pool,
  organizationId: string,
): Promise<Set<string>> {
  const { rows } = await pool.query(
    `select source_document_id from fixed_assets
      where organization_id = $1 and source_document_id is not null`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  return new Set(rows.map((r) => r.source_document_id as string));
}

/** Net book value of active assets (reports/twin), schedule-based. */
export async function fixedAssetsNetMinor(
  pool: Pool,
  organizationId: string,
  asOfPeriod: string,
): Promise<{ netMinor: number; grossMinor: number; count: number }> {
  const { rows } = await pool.query(
    `select * from fixed_assets
      where organization_id = $1 and status = 'active'`,
    [organizationId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  let netMinor = 0;
  let grossMinor = 0;
  for (const row of rows) {
    const events = await loadEvents(pool, organizationId, row.id as string);
    const value = valueAsOf(
      {
        initialValueMinor: Number(row.initial_value_minor),
        commissionedDate: dateText(row.commissioned_date) as string,
        events,
        track: trackOf(row, "book"),
      },
      asOfPeriod,
    );
    netMinor += value.netBookValueMinor;
    grossMinor += value.initialValueMinor;
  }
  return { netMinor, grossMinor, count: rows.length };
}

/* --------------------------- Inventory --------------------------- */

export async function startInventory(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  date: string,
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into fixed_asset_inventories
         (organization_id, inventory_date, created_by)
       values ($1,$2,$3) returning id`,
      [organizationId, date, actorUserId],
    );
    const inventoryId = rows[0].id as string;
    await client.query(
      `insert into fixed_asset_inventory_items
         (organization_id, inventory_id, asset_id)
       select organization_id, $2, id from fixed_assets
        where organization_id = $1 and status = 'active'`,
      [organizationId, inventoryId],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "fixed-asset.inventory-started",
      subject: inventoryId,
      occurredAt: new Date().toISOString(),
      details: { date },
    });
    await client.query("commit");
    return inventoryId;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listInventories(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select i.id, i.inventory_date::text as inventory_date, i.status,
            i.protocol_document_id, i.created_at,
            count(it.id)::int as items,
            count(it.id) filter (where it.state <> 'unchecked')::int as checked,
            count(it.id) filter (where it.state in ('missing','damaged','surplus'))::int as differences
       from fixed_asset_inventories i
       left join fixed_asset_inventory_items it on it.inventory_id = i.id
      where i.organization_id = $1
      group by i.id
      order by i.inventory_date desc, i.created_at desc`,
    [organizationId],
  );
  return rows.map((r) => ({
    id: r.id as string,
    date: r.inventory_date as string,
    status: r.status as string,
    protocolDocumentId: (r.protocol_document_id as string | null) ?? null,
    items: Number(r.items),
    checked: Number(r.checked),
    differences: Number(r.differences),
  }));
}

export async function inventoryItems(
  pool: Pool,
  organizationId: string,
  inventoryId: string,
) {
  const { rows } = await pool.query(
    `select it.id, it.asset_id, it.state, it.note,
            a.inventory_number, a.name, a.location
       from fixed_asset_inventory_items it
       join fixed_assets a on a.id = it.asset_id
      where it.organization_id = $1 and it.inventory_id = $2
      order by a.inventory_number`,
    [organizationId, inventoryId],
  );
  return rows.map((r) => ({
    id: r.id as string,
    assetId: r.asset_id as string,
    state: r.state as string,
    note: (r.note as string | null) ?? null,
    inventoryNumber: r.inventory_number as string,
    name: r.name as string,
    location: (r.location as string | null) ?? null,
  }));
}

export async function markInventoryItem(
  pool: Pool,
  organizationId: string,
  inventoryId: string,
  itemId: string,
  state: string,
  note: string | null,
): Promise<boolean> {
  if (!["unchecked", "present", "missing", "damaged", "surplus"].includes(state)) {
    throw new Error("Nieprawidłowy stan pozycji inwentaryzacji.");
  }
  const { rowCount } = await pool.query(
    `update fixed_asset_inventory_items it
        set state = $4, note = $5
       from fixed_asset_inventories i
      where it.organization_id = $1 and it.inventory_id = $2 and it.id = $3
        and i.id = it.inventory_id and i.status = 'open'`,
    [organizationId, inventoryId, itemId, state, note],
  );
  return (rowCount ?? 0) > 0;
}

export async function completeInventory(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  inventoryId: string,
): Promise<{ differences: number }> {
  const items = await inventoryItems(pool, organizationId, inventoryId);
  const unchecked = items.filter((i) => i.state === "unchecked");
  if (unchecked.length > 0) {
    throw new Error(
      `Inwentaryzacja ma ${unchecked.length} niesprawdzonych pozycji — oznacz stan każdej przed zamknięciem.`,
    );
  }
  const differences = items.filter((i) =>
    ["missing", "damaged", "surplus"].includes(i.state),
  );
  const protocol = await storeDocumentBytes(pool, {
    organizationId,
    actorUserId,
    kind: "fixed-asset-inventory",
    source: "generated",
    filename: `Inwentaryzacja-${inventoryId.slice(0, 8)}.xml`,
    bytes: protocolXml("ProtokolInwentaryzacji", [
      ["DataZamkniecia", new Date().toISOString().slice(0, 10)],
      ["Pozycji", String(items.length)],
      ["Roznic", String(differences.length)],
      ...differences.map(
        (d, index) =>
          [
            `Roznica${index + 1}`,
            `${d.inventoryNumber} ${d.name}: ${d.state}${d.note ? ` — ${d.note}` : ""}`,
          ] as readonly [string, string],
      ),
    ]),
    auditAction: "fixed-asset.inventory-protocol",
    auditDetails: { inventoryId },
  });
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rowCount } = await client.query(
      `update fixed_asset_inventories
          set status = 'completed', protocol_document_id = $3,
              completed_by = $4, completed_at = now()
        where organization_id = $1 and id = $2 and status = 'open'`,
      [organizationId, inventoryId, protocol.id, actorUserId],
    );
    if (!rowCount) throw new Error("Inwentaryzacja jest już zamknięta albo nie istnieje.");
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "fixed-asset.inventory-completed",
      subject: inventoryId,
      occurredAt: new Date().toISOString(),
      details: { differences: String(differences.length) },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { differences: differences.length };
}

export function assetsCsv(assets: readonly FixedAssetView[]): string {
  const esc = (value: string | number | null) =>
    `"${String(value ?? "").replaceAll('"', '""')}"`;
  const header = [
    "Numer inwentarzowy", "Nazwa", "KŚT", "Data przyjęcia",
    "Wartość początkowa (gr)", "Metoda podatkowa", "Stawka podatkowa (bps)",
    "Umorzenie podatkowe (gr)", "Wartość netto podatkowa (gr)",
    "Umorzenie bilansowe (gr)", "Wartość netto bilansowa (gr)",
    "Status", "Evidence ID źródła",
  ];
  const lines = assets.map((a) =>
    [
      a.inventoryNumber, a.name, a.kstSymbol, a.commissionedDate,
      a.initialValueMinor, a.taxMethod, a.taxRateBps,
      a.taxAccumulatedMinor, a.taxNetMinor,
      a.bookAccumulatedMinor, a.bookNetMinor,
      a.status, a.sourceEvidenceId,
    ]
      .map(esc)
      .join(";"),
  );
  return [header.map(esc).join(";"), ...lines].join("\r\n") + "\r\n";
}
