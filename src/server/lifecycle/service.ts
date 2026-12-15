import type { Pool, PoolClient } from "pg";
import {
  LIFECYCLE_KINDS,
  LIFECYCLE_RULES_VERSION,
  assetDisposalNote,
  canCompleteStage,
  citLiquidationScope,
  creditorTimeline,
  distributionCheck,
  finalPitDeadline,
  isIsoDate,
  requiredOrgKind,
  resumeStocktakeRequired,
  retentionUntil,
  stageDefs,
  stocktakeTotals,
  suspensionEffects,
  suspensionEligibility,
  suspensionPeriodCheck,
  vatLiquidationSettlement,
  type LifecycleKind,
  type StocktakeLine,
} from "@/domain/lifecycle";
import {
  filingGuide,
  type FilingGuide,
} from "@/domain/lifecycle-guides";
import { formatMoney, money } from "@/domain/money";
import { appendAudit } from "@/server/audit";
import { listStock } from "@/server/inventory/service";

/**
 * SALDO COMPANY LIFECYCLE service.
 *
 * Silnik reguł jest czysty (src/domain/lifecycle.ts). Ten serwis
 * dokłada: sprawy cyklu życia (cases + etapy z bramkami), artefakty
 * generowane z RZECZYWISTYCH danych (salda magazynu, rejestr środków
 * trwałych, dane organizacji i parametry podane przez użytkownika),
 * złożenia potwierdzane wyłącznie dowodem ręcznego złożenia oraz
 * zamknięcie organizacji (lifecycle_state='closed' + retencja)
 * po ukończeniu procesu zamknięcia/likwidacji/rozwiązania.
 *
 * SALDO niczego nie składa do CEIDG/KRS/ZUS i nie wymyśla danych:
 * brak parametru = blokada etapu z powodem, nie zgadywanie.
 */

export class LifecycleError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function audit(
  client: PoolClient,
  organizationId: string,
  userId: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor: `user:${userId}`,
    action,
    subject,
    details,
    occurredAt: new Date().toISOString(),
  });
}

async function caseEvent(
  client: PoolClient,
  organizationId: string,
  caseId: string,
  userId: string,
  kind: string,
  title: string,
  detail: string | null = null,
): Promise<void> {
  await client.query(
    `insert into case_events (organization_id, case_id, actor, kind, title, detail)
     values ($1, $2, $3, $4, $5, $6)`,
    [organizationId, caseId, `user:${userId}`, kind, title, detail],
  );
}

interface OrgRow {
  kind: string;
  legalName: string;
  nip: string | null;
  regon: string | null;
  krs: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  lifecycleState: string;
}

async function getOrg(pool: Pool, organizationId: string): Promise<OrgRow> {
  const { rows } = await pool.query(
    `select kind::text as kind, legal_name, nip, regon, krs,
            address_line1, address_line2, lifecycle_state
       from organizations where id = $1`,
    [organizationId],
  );
  const row = rows[0] as
    | {
        kind: string; legal_name: string; nip: string | null;
        regon: string | null; krs: string | null;
        address_line1: string | null; address_line2: string | null;
        lifecycle_state: string;
      }
    | undefined;
  if (!row) throw new LifecycleError(404, "Nie znaleziono organizacji.");
  return {
    kind: row.kind,
    legalName: row.legal_name,
    nip: row.nip,
    regon: row.regon,
    krs: row.krs,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    lifecycleState: row.lifecycle_state,
  };
}

export interface ProcessRow {
  id: string;
  caseId: string;
  caseNumber: string;
  kind: LifecycleKind;
  subtype: string | null;
  status: string;
  params: Record<string, unknown>;
  rulesVersion: string;
  createdAt: string;
  completedAt: string | null;
}

export interface StageRow {
  stageKey: string;
  title: string;
  titleEn: string;
  detailPl: string;
  detailEn: string;
  sortOrder: number;
  status: string;
  blockedReason: string | null;
  requiredArtifacts: readonly string[];
  requiredFiling: string | null;
}

export interface ArtifactRow {
  id: string;
  stageKey: string;
  artifactKind: string;
  title: string;
  content: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface FilingRow {
  id: string;
  filingKind: string;
  channel: string;
  status: string;
  submittedOn: string | null;
  reference: string | null;
  note: string | null;
  /** Dokument z modułu dokumentów dołączony jako plik dowodu złożenia. */
  evidenceDocumentId: string | null;
}

async function loadProcess(
  pool: Pool,
  organizationId: string,
  processId: string,
): Promise<ProcessRow> {
  const { rows } = await pool.query(
    `select p.id, p.case_id, c.number as case_number, p.kind, p.subtype,
            p.status, p.params, p.rules_version,
            p.created_at::text as created_at,
            p.completed_at::text as completed_at
       from lifecycle_processes p
       join cases c on c.id = p.case_id
      where p.id = $1 and p.organization_id = $2`,
    [processId, organizationId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new LifecycleError(404, "Nie znaleziono procesu cyklu życia w tej organizacji.");
  return {
    id: row.id as string,
    caseId: row.case_id as string,
    caseNumber: row.case_number as string,
    kind: row.kind as LifecycleKind,
    subtype: (row.subtype as string | null) ?? null,
    status: row.status as string,
    params: (row.params as Record<string, unknown>) ?? {},
    rulesVersion: row.rules_version as string,
    createdAt: row.created_at as string,
    completedAt: (row.completed_at as string | null) ?? null,
  };
}

async function loadStages(
  pool: Pool,
  process: ProcessRow,
): Promise<StageRow[]> {
  const result = await pool.query(
    `select stage_key, title, sort_order, status, blocked_reason
       from lifecycle_stages
      where process_id = $1
      order by sort_order`,
    [process.id],
  );
  const defs = new Map(
    stageDefs(process.kind, process.subtype).map((d) => [d.key, d]),
  );
  return (result.rows as Record<string, unknown>[]).map((r) => {
    const def = defs.get(r.stage_key as string);
    return {
      stageKey: r.stage_key as string,
      title: r.title as string,
      titleEn: def?.titleEn ?? (r.title as string),
      detailPl: def?.detailPl ?? "",
      detailEn: def?.detailEn ?? "",
      sortOrder: r.sort_order as number,
      status: r.status as string,
      blockedReason: (r.blocked_reason as string | null) ?? null,
      requiredArtifacts: def?.requiredArtifacts ?? [],
      requiredFiling: def?.requiredFiling ?? null,
    };
  });
}

async function loadArtifacts(
  pool: Pool,
  processId: string,
): Promise<ArtifactRow[]> {
  const { rows } = await pool.query(
    `select id, stage_key, artifact_kind, title, content, data,
            created_at::text as created_at
       from lifecycle_artifacts
      where process_id = $1
      order by created_at`,
    [processId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    stageKey: r.stage_key as string,
    artifactKind: r.artifact_kind as string,
    title: r.title as string,
    content: r.content as string,
    data: (r.data as Record<string, unknown>) ?? {},
    createdAt: r.created_at as string,
  }));
}

async function loadFilings(pool: Pool, processId: string): Promise<FilingRow[]> {
  const { rows } = await pool.query(
    `select id, filing_kind, channel, status,
            submitted_on::text as submitted_on, reference, note,
            evidence_document_id::text as evidence_document_id
       from lifecycle_filings
      where process_id = $1
      order by created_at`,
    [processId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    filingKind: r.filing_kind as string,
    channel: r.channel as string,
    status: r.status as string,
    submittedOn: (r.submitted_on as string | null) ?? null,
    reference: (r.reference as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    evidenceDocumentId: (r.evidence_document_id as string | null) ?? null,
  }));
}

export interface ProcessDetail {
  process: ProcessRow;
  stages: StageRow[];
  artifacts: ArtifactRow[];
  filings: FilingRow[];
  /** Poradniki złożeń tego procesu ze zweryfikowanym statusem
   * automatyzacji (src/domain/lifecycle-guides.ts). */
  guides: FilingGuide[];
  organizationState: string;
}

export async function listProcesses(
  pool: Pool,
  organizationId: string,
): Promise<ProcessRow[]> {
  const { rows } = await pool.query(
    `select p.id, p.case_id, c.number as case_number, p.kind, p.subtype,
            p.status, p.params, p.rules_version,
            p.created_at::text as created_at,
            p.completed_at::text as completed_at
       from lifecycle_processes p
       join cases c on c.id = p.case_id
      where p.organization_id = $1
      order by p.created_at desc`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    caseId: r.case_id as string,
    caseNumber: r.case_number as string,
    kind: r.kind as LifecycleKind,
    subtype: (r.subtype as string | null) ?? null,
    status: r.status as string,
    params: (r.params as Record<string, unknown>) ?? {},
    rulesVersion: r.rules_version as string,
    createdAt: r.created_at as string,
    completedAt: (r.completed_at as string | null) ?? null,
  }));
}

export async function getProcess(
  pool: Pool,
  organizationId: string,
  processId: string,
): Promise<ProcessDetail> {
  const process = await loadProcess(pool, organizationId, processId);
  const org = await getOrg(pool, organizationId);
  const [stages, artifacts, filings] = await Promise.all([
    loadStages(pool, process),
    loadArtifacts(pool, process.id),
    loadFilings(pool, process.id),
  ]);
  const guideKinds = [
    ...new Set(
      stageDefs(process.kind, process.subtype)
        .map((d) => d.requiredFiling)
        .filter((f): f is string => f != null),
    ),
  ];
  const guides = guideKinds
    .map((kind) => filingGuide(kind))
    .filter((g): g is FilingGuide => g != null);
  return {
    process, stages, artifacts, filings, guides,
    organizationState: org.lifecycleState,
  };
}

/* --------------------------- tworzenie procesu --------------------------- */

const PROCESS_TITLES: Record<LifecycleKind, string> = {
  jdg_suspension: "Zawieszenie i wznowienie działalności (CEIDG)",
  jdg_closure: "Zamknięcie działalności gospodarczej (likwidacja JDG)",
  company_liquidation: "Likwidacja spółki z o.o.",
  foundation_dissolution: "Rozwiązanie i likwidacja fundacji",
};

function strParam(params: Record<string, unknown>, key: string): string | null {
  const v = params[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function numParam(params: Record<string, unknown>, key: string): number | null {
  const v = params[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function validateParams(kind: LifecycleKind, params: Record<string, unknown>): void {
  if (kind === "jdg_suspension") {
    const start = strParam(params, "startDate");
    if (!start || !isIsoDate(start)) {
      throw new LifecycleError(422, "Podaj datę rozpoczęcia zawieszenia (startDate).");
    }
    const end = strParam(params, "endDate");
    if (end && !isIsoDate(end)) {
      throw new LifecycleError(422, "Data wznowienia (endDate) ma nieprawidłowy format.");
    }
    const period = suspensionPeriodCheck({ startDate: start, endDate: end });
    if (period.status === "blocked") {
      throw new LifecycleError(422, period.reasons.join(" "));
    }
    const employees = numParam(params, "employeesOnEmploymentContracts");
    if (employees == null) {
      throw new LifecycleError(422, "Podaj liczbę pracowników na umowę o pracę (employeesOnEmploymentContracts) — warunek zawieszenia trzeba zweryfikować, nie zgadnąć.");
    }
    const eligibility = suspensionEligibility({
      employeesOnEmploymentContracts: employees,
      employeesAllOnProtectedLeave: params.employeesAllOnProtectedLeave === true,
    });
    if (eligibility.status === "blocked") {
      throw new LifecycleError(422, eligibility.reasons.join(" "));
    }
  }
  if (kind === "jdg_closure") {
    const closure = strParam(params, "closureDate");
    if (!closure || !isIsoDate(closure)) {
      throw new LifecycleError(422, "Podaj datę zaprzestania działalności (closureDate).");
    }
  }
  if (kind === "company_liquidation" || kind === "foundation_dissolution") {
    const resolutionDate = strParam(params, "resolutionDate");
    if (!resolutionDate || !isIsoDate(resolutionDate)) {
      throw new LifecycleError(422, "Podaj datę uchwały o rozwiązaniu (resolutionDate).");
    }
    if (!strParam(params, "resolutionNumber")) {
      throw new LifecycleError(422, "Podaj numer uchwały o rozwiązaniu (resolutionNumber) — SALDO nie wymyśla numerów uchwał.");
    }
  }
}

export async function createProcess(
  pool: Pool,
  input: {
    organizationId: string; userId: string;
    kind: string; subtype?: string | null;
    params: Record<string, unknown>;
  },
): Promise<{ id: string; caseId: string; caseNumber: string }> {
  if (!(LIFECYCLE_KINDS as readonly string[]).includes(input.kind)) {
    throw new LifecycleError(422, "Nieznany rodzaj procesu cyklu życia.");
  }
  const kind = input.kind as LifecycleKind;
  const org = await getOrg(pool, input.organizationId);
  const expected = requiredOrgKind(kind);
  if (org.kind !== expected) {
    throw new LifecycleError(
      422,
      `Proces ${kind} dotyczy organizacji typu ${expected}, a ta organizacja ma typ ${org.kind}.`,
    );
  }
  if (org.lifecycleState === "closed") {
    throw new LifecycleError(409, "Organizacja jest zamknięta — nie można rozpocząć nowego procesu.");
  }
  let subtype: string | null = null;
  if (kind === "foundation_dissolution") {
    subtype = input.subtype === "family_foundation" ? "family_foundation" : "foundation";
  }
  validateParams(kind, input.params ?? {});

  const client = await pool.connect();
  try {
    await client.query("begin");
    const year = new Date().getFullYear();
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      `cases:${input.organizationId}:${year}`,
    ]);
    const { rows: countRows } = await client.query(
      `select count(*)::int as n from cases where organization_id = $1 and number like $2`,
      [input.organizationId, `SPRAWA/${year}/%`],
    );
    const number = `SPRAWA/${year}/${(countRows[0] as { n: number }).n + 1}`;
    const title = PROCESS_TITLES[kind];
    const { rows: caseRows } = await client.query(
      `insert into cases (organization_id, number, title, category, institution, summary, created_by)
       values ($1,$2,$3,'company',$4,$5,$6) returning id`,
      [
        input.organizationId, number, title,
        kind === "company_liquidation" || kind === "foundation_dissolution"
          ? "Krajowy Rejestr Sądowy"
          : "CEIDG",
        `Sprawa cyklu życia firmy prowadzona przez SALDO (reguły ${LIFECYCLE_RULES_VERSION}). SALDO przygotowuje dokumenty i dane — złożenia do CEIDG/KRS wykonuje człowiek, a ich potwierdzenie wymaga dowodu (data + sygnatura/UPO).`,
        input.userId,
      ],
    );
    const caseId = (caseRows[0] as { id: string }).id;
    const { rows } = await client.query(
      `insert into lifecycle_processes
         (organization_id, case_id, kind, subtype, params, rules_version, created_by)
       values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [
        input.organizationId, caseId, kind, subtype,
        JSON.stringify(input.params ?? {}), LIFECYCLE_RULES_VERSION, input.userId,
      ],
    );
    const processId = (rows[0] as { id: string }).id;
    const defs = stageDefs(kind, subtype);
    for (let i = 0; i < defs.length; i += 1) {
      await client.query(
        `insert into lifecycle_stages
           (organization_id, process_id, stage_key, title, sort_order)
         values ($1,$2,$3,$4,$5)`,
        [input.organizationId, processId, defs[i].key, defs[i].titlePl, i],
      );
    }
    // Terminy startowe sprawy — typowane, ze źródłem.
    if (kind === "jdg_suspension") {
      const end = strParam(input.params, "endDate");
      if (end) {
        await addDeadlineRow(client, input.organizationId, caseId, input.userId, {
          title: "Wznowienie działalności (data ze zgłoszenia CEIDG)",
          dueDate: end,
          kind: "official",
          source: "art. 24 Prawa przedsiębiorców — zawieszenie trwa do dnia wskazanego we wniosku o wznowienie albo w pierwotnym zgłoszeniu.",
        });
      }
    }
    if (kind === "company_liquidation" || kind === "foundation_dissolution") {
      const resolutionDate = strParam(input.params, "resolutionDate") as string;
      const timeline = creditorTimeline({ resolutionDate, announcementDate: null });
      await addDeadlineRow(client, input.organizationId, caseId, input.userId, {
        title: "Zgłoszenie otwarcia likwidacji do KRS (7 dni od uchwały)",
        dueDate: timeline.krsOpeningBy,
        kind: "statutory",
        source: timeline.legalBasis,
      });
    }
    if (kind === "jdg_closure") {
      const closureDate = strParam(input.params, "closureDate") as string;
      const pit = finalPitDeadline(closureDate);
      await addDeadlineRow(client, input.organizationId, caseId, input.userId, {
        title: "Ostatnie roczne zeznanie PIT za rok zamknięcia działalności",
        dueDate: pit.dueDate,
        kind: "statutory",
        source: pit.legalBasis,
      });
    }
    await caseEvent(client, input.organizationId, caseId, input.userId, "created",
      "Rozpoczęto sprawę cyklu życia firmy", title);
    await audit(client, input.organizationId, input.userId, "lifecycle.process_created",
      `lifecycle:${processId}`, { kind, caseNumber: number });
    await client.query("commit");
    return { id: processId, caseId, caseNumber: number };
  } catch (error) {
    await client.query("rollback");
    if ((error as { code?: string }).code === "23505") {
      throw new LifecycleError(409, "Dla tej organizacji istnieje już aktywny proces tego rodzaju.");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function addDeadlineRow(
  client: PoolClient,
  organizationId: string,
  caseId: string,
  userId: string,
  input: { title: string; dueDate: string; kind: string; source: string },
): Promise<void> {
  await client.query(
    `insert into case_deadlines
       (organization_id, case_id, title, due_date, kind, confirmed, source, created_by)
     values ($1,$2,$3,$4,$5,true,$6,$7)`,
    [organizationId, caseId, input.title, input.dueDate, input.kind, input.source, userId],
  );
  await caseEvent(client, organizationId, caseId, userId, "deadline",
    "Dodano termin", `${input.title}: ${input.dueDate} (${input.kind})`);
}

/* ------------------------------ artefakty ------------------------------- */

const zl = (minor: number) => formatMoney(money(minor, "PLN"));

async function stockLines(pool: Pool, organizationId: string): Promise<StocktakeLine[]> {
  const stock = await listStock(pool, organizationId);
  const { rows } = await pool.query(
    `select id, vat_rate from products where organization_id = $1`,
    [organizationId],
  );
  const vatByProduct = new Map(
    (rows as { id: string; vat_rate: string }[]).map((r) => [r.id, r.vat_rate]),
  );
  return stock
    .filter((s) => s.quantityMilli > 0)
    .map((s) => ({
      productId: s.productId,
      sku: s.sku,
      productName: s.productName,
      warehouseName: s.warehouseName,
      quantityMilli: s.quantityMilli,
      valueMinor: s.valueMinor,
      vatRate: vatByProduct.get(s.productId) ?? "23",
    }));
}

function stocktakeContent(lines: readonly StocktakeLine[], title: string): string {
  const totals = stocktakeTotals(lines);
  const rows = lines.map(
    (l, i) =>
      `${i + 1}. [${l.sku}] ${l.productName} (${l.warehouseName}) — ${(l.quantityMilli / 1000).toFixed(3)} j.m., wartość ${zl(l.valueMinor)}, VAT ${l.vatRate}`,
  );
  return [
    title,
    ...rows,
    `RAZEM: ${zl(totals.totalValueMinor)} (${totals.lineCount} pozycji)`,
    "Wartości z sald magazynu SALDO (cena nabycia/zakupu) na moment generowania — spis z natury wymaga fizycznego potwierdzenia stanu przez osobę sporządzającą.",
  ].join("\n");
}

export async function generateArtifact(
  pool: Pool,
  input: {
    organizationId: string; userId: string; processId: string;
    artifactKind: string;
    payload?: Record<string, unknown>;
  },
): Promise<{ id: string; artifactKind: string }> {
  const process = await loadProcess(pool, input.organizationId, input.processId);
  if (process.status !== "active") {
    throw new LifecycleError(409, "Proces nie jest aktywny.");
  }
  const defs = stageDefs(process.kind, process.subtype);
  // Spis przy wznowieniu jest warunkiem warunkowym etapu resume
  // (bramka liczona w completeStage), więc mapujemy go ręcznie.
  const stageKeyOverride = input.artifactKind === "resume-stocktake" ? "resume" : null;
  const stage = defs.find(
    (d) => d.key === stageKeyOverride || d.requiredArtifacts.includes(input.artifactKind),
  );
  if (!stage) {
    throw new LifecycleError(422, `Artefakt ${input.artifactKind} nie należy do tego procesu.`);
  }
  const org = await getOrg(pool, input.organizationId);
  const params = process.params;
  let title = input.artifactKind;
  let content = "";
  let data: Record<string, unknown> = {};

  switch (input.artifactKind) {
    case "suspension-conditions": {
      const eligibility = suspensionEligibility({
        employeesOnEmploymentContracts: numParam(params, "employeesOnEmploymentContracts") ?? -1,
        employeesAllOnProtectedLeave: params.employeesAllOnProtectedLeave === true,
      });
      const period = suspensionPeriodCheck({
        startDate: strParam(params, "startDate") ?? "",
        endDate: strParam(params, "endDate"),
      });
      title = "Weryfikacja warunków zawieszenia";
      content = [
        title,
        `Wynik: ${eligibility.status === "eligible" && period.status === "ok" ? "warunki spełnione" : "BLOKADA"}`,
        ...eligibility.reasons,
        ...period.reasons,
        `Podstawa: ${eligibility.legalBasis}; ${period.legalBasis}.`,
      ].join("\n");
      data = { eligibility, period };
      break;
    }
    case "suspension-effects": {
      title = "Skutki zawieszenia: ZUS, zdrowotna, PIT, VAT";
      content = [
        title,
        ...suspensionEffects().map((e) => `• [${e.area}] ${e.textPl} (${e.legalBasis})`),
        "Dokument informacyjny sprawy — nie jest poradą prawną ani podatkową.",
      ].join("\n");
      data = { effects: suspensionEffects() };
      break;
    }
    case "stocktake":
    case "resume-stocktake": {
      const lines = await stockLines(pool, input.organizationId);
      title = input.artifactKind === "stocktake"
        ? "Remanent (spis z natury) z sald magazynu"
        : "Spis z natury przy wznowieniu działalności";
      content = stocktakeContent(lines, title);
      data = { lines, totals: stocktakeTotals(lines) };
      break;
    }
    case "asset-list": {
      const lines = await stockLines(pool, input.organizationId);
      const { rows } = await pool.query(
        `select inventory_number, name, initial_value_minor,
                commissioned_date::text as commissioned_date
           from fixed_assets
          where organization_id = $1 and status = 'active'
          order by inventory_number`,
        [input.organizationId],
      );
      const assets = (rows as Record<string, unknown>[]).map((r) => ({
        inventoryNumber: r.inventory_number as string,
        name: r.name as string,
        initialValueMinor: Number(r.initial_value_minor),
        commissionedDate: r.commissioned_date as string,
      }));
      const assetsTotal = assets.reduce((a, x) => a + x.initialValueMinor, 0);
      title = "Wykaz składników majątku na dzień likwidacji (art. 24 ust. 3a ustawy o PIT)";
      content = [
        title,
        "Towary i materiały (z remanentu magazynowego):",
        ...lines.map((l, i) => `${i + 1}. [${l.sku}] ${l.productName} — ${zl(l.valueMinor)}`),
        `Środki trwałe i wartości niematerialne (rejestr środków trwałych, wartość początkowa):`,
        ...assets.map((a, i) => `${i + 1}. [${a.inventoryNumber}] ${a.name} — ${zl(a.initialValueMinor)} (przyjęto ${a.commissionedDate})`),
        `Towary razem: ${zl(stocktakeTotals(lines).totalValueMinor)}; środki trwałe (wartość początkowa) razem: ${zl(assetsTotal)}.`,
        assetDisposalNote(),
        "Wykazu nie przesyła się do urzędu skarbowego — przechowuje się go z dokumentacją. SALDO nie dopisuje składników spoza magazynu i rejestru środków trwałych; wyposażenie spoza ewidencji dopisz ręcznie przed podpisaniem wykazu.",
      ].join("\n");
      data = { lines, assets, assetsTotalMinor: assetsTotal };
      break;
    }
    case "vat-settlement": {
      const lines = await stockLines(pool, input.organizationId);
      const excluded = new Set(
        Array.isArray(params.vatExcludedProductIds)
          ? (params.vatExcludedProductIds as string[])
          : [],
      );
      const settlement = vatLiquidationSettlement(
        lines.map((l) => ({ ...l, vatDeductionRight: !excluded.has(l.productId) })),
      );
      title = "Rozliczenie VAT remanentu likwidacyjnego (art. 14 ustawy o VAT)";
      content = [
        title,
        ...settlement.lines.map(
          (l) => `Stawka ${l.vatRate}%: podstawa ${zl(l.valueMinor)}, podatek należny ${zl(l.vatDueMinor)}`,
        ),
        `Podatek należny RAZEM: ${zl(settlement.vatDueMinor)} (podstawa opodatkowana ${zl(settlement.taxedValueMinor)}; wyłączone ze spisu podatkowego ${zl(settlement.excludedValueMinor)}).`,
        settlement.note,
        `Podstawa prawna: ${settlement.legalBasis}.`,
      ].join("\n");
      data = { settlement };
      break;
    }
    case "zus-deregistration-data": {
      const closureDate = strParam(params, "closureDate") ?? "";
      title = "Dane do wyrejestrowania w ZUS (ZWUA/ZWPA)";
      content = [
        title,
        `Płatnik: ${org.legalName}, NIP: ${org.nip ?? "—"}.`,
        `Data zaprzestania działalności: ${closureDate}.`,
        "Do złożenia przez PUE ZUS w terminie 7 dni od zaprzestania: wyrejestrowanie ubezpieczonych (ZUS ZWUA) oraz wyrejestrowanie płatnika składek (ZUS ZWPA). SALDO przygotowuje dane — zgłoszenia składa człowiek przez PUE ZUS.",
        "Podstawa: art. 36 ust. 11 ustawy o systemie ubezpieczeń społecznych (termin 7 dni).",
      ].join("\n");
      data = { closureDate };
      break;
    }
    case "final-tax-summary": {
      const closureDate = strParam(params, "closureDate") ?? "";
      const pit = finalPitDeadline(closureDate);
      title = "Ostatnie rozliczenia podatkowe przy zamknięciu JDG";
      content = [
        title,
        `Ostatnie roczne zeznanie PIT za rok zamknięcia: termin ${pit.dueDate} (${pit.legalBasis}).`,
        assetDisposalNote(),
        "Zamknięcie księgi: remanent końcowy wpisuje się do PKPiR na dzień likwidacji; deklaracje okresowe (JPK_V7) składa się za ostatni okres prowadzenia działalności.",
      ].join("\n");
      data = { pitDeadline: pit };
      break;
    }
    case "resolution-record": {
      const number = strParam(params, "resolutionNumber");
      const date = strParam(params, "resolutionDate");
      const liquidators = Array.isArray(params.liquidators)
        ? (params.liquidators as string[]).filter((x) => typeof x === "string" && x.trim())
        : [];
      if (!number || !date) {
        throw new LifecycleError(422, "Brak numeru lub daty uchwały w parametrach procesu.");
      }
      if (liquidators.length === 0) {
        throw new LifecycleError(422, "Podaj likwidatorów w parametrach procesu (liquidators) — SALDO nie wymyśla osób.");
      }
      title = "Zapis uchwały o rozwiązaniu i otwarciu likwidacji";
      content = [
        title,
        `Uchwała nr ${number} z dnia ${date} (dane z modułu Governance / podane przez użytkownika).`,
        `Likwidatorzy: ${liquidators.join(", ")}.`,
        process.kind === "company_liquidation"
          ? "Podstawa: art. 246 § 1 i art. 270 pkt 2 KSH (uchwała wspólników większością 2/3 głosów, protokół w formie aktu notarialnego, chyba że umowa stanowi inaczej)."
          : process.subtype === "family_foundation"
            ? "Podstawa: art. 102–107 ustawy o fundacji rodzinnej (uchwała zgromadzenia beneficjentów, likwidacja przez likwidatora)."
            : "Podstawa: art. 15 ustawy o fundacjach oraz statut fundacji.",
      ].join("\n");
      data = { resolutionNumber: number, resolutionDate: date, liquidators };
      break;
    }
    case "opening-balance-data": {
      const lines = await stockLines(pool, input.organizationId);
      const { rows } = await pool.query(
        `select coalesce(sum(initial_value_minor),0)::bigint as total, count(*)::int as n
           from fixed_assets where organization_id = $1 and status = 'active'`,
        [input.organizationId],
      );
      const fa = rows[0] as { total: string; n: number };
      title = "Pakiet danych do bilansu otwarcia likwidacji";
      content = [
        title,
        `Zapasy (salda magazynu, cena nabycia): ${zl(stocktakeTotals(lines).totalValueMinor)}.`,
        `Środki trwałe w rejestrze: ${fa.n} pozycji, wartość początkowa razem ${zl(Number(fa.total))}.`,
        "Bilans otwarcia likwidacji sporządza się na dzień otwarcia likwidacji po zamknięciu ksiąg na dzień poprzedzający (art. 281 KSH; art. 12 ust. 2 ustawy o rachunkowości). Ten pakiet dostarcza danych wejściowych z SALDO — bilans jako sprawozdanie sporządza i podpisuje likwidator/księgowość.",
      ].join("\n");
      data = {
        stockTotalMinor: stocktakeTotals(lines).totalValueMinor,
        fixedAssetsInitialTotalMinor: Number(fa.total),
        fixedAssetsCount: fa.n,
        citScope: citLiquidationScope(),
      };
      break;
    }
    case "msig-announcement": {
      const office = strParam(params, "registeredOffice");
      const liquidators = Array.isArray(params.liquidators)
        ? (params.liquidators as string[]).filter((x) => typeof x === "string" && x.trim())
        : [];
      if (!office) {
        throw new LifecycleError(422, "Podaj siedzibę/adres do ogłoszenia (registeredOffice) — SALDO nie wymyśla adresów.");
      }
      if (liquidators.length === 0) {
        throw new LifecycleError(422, "Podaj likwidatorów w parametrach procesu (liquidators).");
      }
      title = "Treść ogłoszenia do Monitora Sądowego i Gospodarczego";
      content = [
        `Likwidatorzy spółki ${org.legalName} (NIP: ${org.nip ?? "—"}, siedziba: ${office}) ogłaszają rozwiązanie spółki i otwarcie likwidacji oraz wzywają wierzycieli do zgłoszenia wierzytelności w terminie 3 miesięcy od dnia ukazania się tego ogłoszenia.`,
        `Zgłoszenia należy kierować na adres: ${office}. Likwidatorzy: ${liquidators.join(", ")}.`,
        "Podstawa: art. 279 KSH. Ogłoszenie składa się na formularzu MSiG — SALDO przygotowuje treść, publikacji dokonuje człowiek.",
      ].join("\n");
      data = { registeredOffice: office, liquidators };
      break;
    }
    case "creditor-register": {
      const claimsRaw = (input.payload?.claims ?? params.claims) as unknown;
      if (!Array.isArray(claimsRaw) || claimsRaw.length === 0) {
        throw new LifecycleError(422, "Podaj zgłoszone wierzytelności (claims: [{creditor, amountMinor, status}]) — rejestr powstaje ze zgłoszeń, nie z domysłów.");
      }
      let total = 0;
      const claims = claimsRaw.map((c) => {
        const claim = c as { creditor?: unknown; amountMinor?: unknown; status?: unknown };
        const creditor = typeof claim.creditor === "string" ? claim.creditor.trim() : "";
        const amountMinor = typeof claim.amountMinor === "number" ? claim.amountMinor : NaN;
        if (!creditor || !Number.isSafeInteger(amountMinor) || amountMinor < 0) {
          throw new LifecycleError(422, "Każda wierzytelność wymaga wierzyciela i kwoty w groszach (>= 0).");
        }
        total += amountMinor;
        return {
          creditor,
          amountMinor,
          status: typeof claim.status === "string" ? claim.status : "reported",
        };
      });
      title = "Rejestr zgłoszonych wierzytelności";
      content = [
        title,
        ...claims.map((c, i) => `${i + 1}. ${c.creditor} — ${zl(c.amountMinor)} (${c.status})`),
        `Razem zgłoszone: ${zl(total)}.`,
        "Wierzytelności sporne należy zabezpieczyć przed podziałem majątku (art. 286 KSH).",
      ].join("\n");
      data = { claims, totalMinor: total };
      break;
    }
    case "distribution-plan": {
      const filings = await loadFilings(pool, process.id);
      const msig = filings.find((f) => f.filingKind === "msig-announcement");
      if (!msig || msig.status !== "submitted_confirmed" || !msig.submittedOn) {
        throw new LifecycleError(422, "Plan podziału wymaga najpierw potwierdzonego ogłoszenia MSiG (termin 6 miesięcy biegnie od publikacji).");
      }
      const distributable = numParam(params, "distributableMinor");
      if (distributable == null) {
        throw new LifecycleError(422, "Podaj kwotę majątku do podziału po zaspokojeniu wierzycieli (distributableMinor, grosze).");
      }
      const sharesRaw = (input.payload?.shares ?? params.shares) as unknown;
      if (!Array.isArray(sharesRaw) || sharesRaw.length === 0) {
        throw new LifecycleError(422, "Podaj udziały podziału (shares: [{shareholder, amountMinor}]).");
      }
      const shares = sharesRaw.map((s) => {
        const share = s as { shareholder?: unknown; amountMinor?: unknown };
        const shareholder = typeof share.shareholder === "string" ? share.shareholder.trim() : "";
        const amountMinor = typeof share.amountMinor === "number" ? share.amountMinor : NaN;
        if (!shareholder || !Number.isSafeInteger(amountMinor) || amountMinor < 0) {
          throw new LifecycleError(422, "Każdy udział wymaga wspólnika i kwoty w groszach (>= 0).");
        }
        return { shareholder, amountMinor };
      });
      const plannedDate = strParam(input.payload ?? {}, "plannedDate")
        ?? new Date().toISOString().slice(0, 10);
      const check = distributionCheck({
        announcementDate: msig.submittedOn,
        distributionDate: plannedDate,
        distributableMinor: distributable,
        shares,
      });
      title = "Plan podziału majątku pozostałego po likwidacji";
      content = [
        title,
        ...shares.map((s, i) => `${i + 1}. ${s.shareholder} — ${zl(s.amountMinor)}`),
        `Planowana data podziału: ${plannedDate}. Najwcześniej dopuszczalna: ${check.notBefore} (6 miesięcy od ogłoszenia MSiG).`,
        check.status === "ok"
          ? "Kontrola: suma udziałów równa kwocie do podziału, termin ustawowy zachowany."
          : `BLOKADA: ${check.reasons.join(" ")}`,
        `Podstawa: ${check.legalBasis}.`,
      ].join("\n");
      data = { shares, distributableMinor: distributable, plannedDate, check };
      break;
    }
    case "liquidation-report": {
      const artifacts = await loadArtifacts(pool, process.id);
      const filings = await loadFilings(pool, process.id);
      title = process.kind === "company_liquidation"
        ? "Sprawozdanie likwidacyjne — szkic z danych sprawy"
        : "Sprawozdanie z likwidacji — szkic z danych sprawy";
      content = [
        title,
        `Podmiot: ${org.legalName} (NIP: ${org.nip ?? "—"}). Sprawa: ${process.caseNumber}.`,
        `Artefakty sprawy: ${artifacts.map((a) => a.artifactKind).join(", ") || "brak"}.`,
        `Złożenia: ${filings.map((f) => `${f.filingKind}=${f.status}`).join(", ") || "brak"}.`,
        process.kind === "company_liquidation"
          ? "Sprawozdanie likwidacyjne po zakończeniu likwidacji zatwierdzają wspólnicy (art. 288 § 1 KSH); szkic z danych sprawy nie zastępuje sprawozdania finansowego."
          : "Sprawozdanie z likwidacji sporządza likwidator wg statutu i ustawy; szkic z danych sprawy nie zastępuje dokumentów statutowych.",
      ].join("\n");
      data = { artifacts: artifacts.map((a) => a.artifactKind), filings: filings.map((f) => f.filingKind) };
      break;
    }
    case "asset-destination-plan": {
      const destination = strParam(params, "assetDestination");
      if (!destination) {
        throw new LifecycleError(422, "Podaj przeznaczenie majątku po likwidacji wynikające ze statutu (assetDestination) — SALDO nie wymyśla postanowień statutu.");
      }
      title = "Przeznaczenie majątku po likwidacji wg statutu";
      content = [
        title,
        `Statut przewiduje: ${destination}`,
        process.subtype === "family_foundation"
          ? "Podstawa: ustawa o fundacji rodzinnej (mienie po likwidacji przypada wg statutu, co do zasady beneficjentom i fundatorowi)."
          : "Podstawa: art. 15 ustawy o fundacjach — majątek pozostały po likwidacji przeznacza się na cele określone w statucie; gdy statut nie określa przeznaczenia, rozstrzyga sąd.",
      ].join("\n");
      data = { assetDestination: destination };
      break;
    }
    case "archive-plan": {
      const baseDate = process.kind === "jdg_closure"
        ? strParam(params, "closureDate")
        : strParam(params, "resolutionDate");
      if (!baseDate) throw new LifecycleError(422, "Brak daty bazowej do planu archiwizacji.");
      const retention = retentionUntil(baseDate);
      const custodian = strParam(params, "custodian");
      if (process.kind === "company_liquidation" && !custodian) {
        throw new LifecycleError(422, "Wskaż przechowawcę ksiąg i dokumentów rozwiązanej spółki (custodian) — wyznacza go umowa spółki albo uchwała wspólników (art. 287 KSH); SALDO nie wymyśla osoby.");
      }
      title = "Plan archiwizacji dokumentacji";
      content = [
        title,
        `Dokumentację księgową i podatkową przechowuje się co najmniej do: ${retention.retentionUntil} (5 lat od końca roku, w którym upłynął termin płatności podatku / zamknięto księgi).`,
        custodian ? `Przechowawca: ${custodian}.` : "Przechowawca: właściciel organizacji (JDG) — dokumentacja u przedsiębiorcy.",
        `Podstawa: ${retention.legalBasis}.`,
        "Po zamknięciu organizacji w SALDO dane pozostają dostępne do odczytu i eksportu (RODO) do upływu retencji; zapisy są zamrożone.",
      ].join("\n");
      data = { retention, custodian };
      break;
    }
    default:
      throw new LifecycleError(422, `Nieznany artefakt: ${input.artifactKind}`);
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into lifecycle_artifacts
         (organization_id, process_id, stage_key, artifact_kind, title, content, data, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [
        input.organizationId, process.id, stage.key, input.artifactKind,
        title, content, JSON.stringify(data), input.userId,
      ],
    );
    await client.query(
      `update lifecycle_stages set blocked_reason = null, updated_at = now()
        where process_id = $1 and stage_key = $2`,
      [process.id, stage.key],
    );
    await caseEvent(client, input.organizationId, process.caseId, input.userId, "document",
      "Wygenerowano dokument z danych sprawy", `${title} (${input.artifactKind})`);
    await audit(client, input.organizationId, input.userId, "lifecycle.artifact_generated",
      `lifecycle:${process.id}`, { artifactKind: input.artifactKind });
    await client.query("commit");
    return { id: (rows[0] as { id: string }).id, artifactKind: input.artifactKind };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/* --------------------- pisma do złożeń (z poradnikami) ------------------ */

/**
 * Pismo/wniosek sprawy: dokument z PRAWDZIWYMI danymi organizacji
 * i parametrów sprawy, który człowiek składa oficjalnym kanałem
 * (poradnik: src/domain/lifecycle-guides.ts). Brak danych wymaganych
 * do pisma = blokada z powodem — SALDO nie dopisuje wartości;
 * pola, których SALDO znać nie może (np. nazwa właściwego naczelnika
 * urzędu skarbowego), są w piśmie oznaczone wprost jako do uzupełnienia
 * przez składającego, nigdy wymyśloną wartością.
 */
export async function generateLetter(
  pool: Pool,
  input: {
    organizationId: string; userId: string; processId: string;
    filingKind: string;
  },
): Promise<{ id: string; artifactKind: string }> {
  const process = await loadProcess(pool, input.organizationId, input.processId);
  if (process.status !== "active") {
    throw new LifecycleError(409, "Proces nie jest aktywny.");
  }
  if (!filingGuide(input.filingKind)) {
    throw new LifecycleError(422, `Brak poradnika i pisma dla złożenia: ${input.filingKind}`);
  }
  const defs = stageDefs(process.kind, process.subtype);
  const stage = defs.find((d) => d.requiredFiling === input.filingKind);
  if (!stage) {
    throw new LifecycleError(422, `Złożenie ${input.filingKind} nie należy do tego procesu.`);
  }
  const org = await getOrg(pool, input.organizationId);
  const params = process.params;
  const missing: string[] = [];
  if (!org.nip) missing.push("NIP organizacji (uzupełnij dane organizacji)");
  const address = [org.addressLine1, org.addressLine2]
    .filter((x): x is string => !!x && !!x.trim())
    .join(", ");
  if (!address) missing.push("adres organizacji (uzupełnij dane organizacji)");
  const liquidators = Array.isArray(params.liquidators)
    ? (params.liquidators as string[]).filter((x) => typeof x === "string" && x.trim())
    : [];
  const needsKrs = input.filingKind.startsWith("krs-") || input.filingKind === "msig-announcement";
  if (needsKrs && !org.krs) {
    missing.push("numer KRS organizacji (uzupełnij dane organizacji)");
  }
  if (input.filingKind === "krs-liquidation-opening" && liquidators.length === 0) {
    missing.push("likwidatorzy w parametrach sprawy (liquidators)");
  }
  if (missing.length > 0) {
    throw new LifecycleError(
      422,
      `Pismo wymaga danych, których SALDO nie ma: ${missing.join("; ")}. Uzupełnij dane — SALDO nie dopisuje ich samo.`,
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const head = [
    org.legalName,
    address,
    `NIP: ${org.nip}`,
    ...(org.regon ? [`REGON: ${org.regon}`] : []),
    ...(org.krs ? [`KRS: ${org.krs}`] : []),
    "",
    `Sprawa SALDO: ${process.caseNumber}. Data pisma: ${today}.`,
    "Pismo wygenerowane z danych organizacji i sprawy zapisanych w SALDO — przed złożeniem zweryfikuj dane z rejestrem (CEIDG/KRS).",
    "",
  ];
  const sign = [
    "",
    "………………………………………………",
    "(podpis osoby uprawnionej do reprezentacji)",
  ];
  let title = "";
  let body: string[] = [];

  switch (input.filingKind) {
    case "ceidg-suspension": {
      title = "Dane do wniosku CEIDG-1 — zawieszenie działalności";
      const start = strParam(params, "startDate") ?? "";
      const end = strParam(params, "endDate");
      const employees = numParam(params, "employeesOnEmploymentContracts");
      body = [
        "Składane do: CEIDG — Biznes.gov.pl (Konto Przedsiębiorcy) / urząd gminy / pocztą.",
        "",
        "DANE DO WNIOSKU CEIDG-1 (zawieszenie wykonywania działalności gospodarczej):",
        `Przedsiębiorca: ${org.legalName}`,
        `NIP: ${org.nip}${org.regon ? `, REGON: ${org.regon}` : ""}`,
        `Adres (dane organizacji w SALDO): ${address}`,
        `Data rozpoczęcia zawieszenia: ${start}`,
        `Data wznowienia: ${end ?? "zawieszenie bezterminowe — bez daty wznowienia"}`,
        employees != null
          ? `Pracownicy na umowę o pracę: ${employees}${params.employeesAllOnProtectedLeave === true ? " (wszyscy na urlopach dopuszczonych przez art. 22 ust. 2 Prawa przedsiębiorców)" : ""}`
          : "Pracownicy na umowę o pracę: brak danych w sprawie",
        "",
        "Wniosek jest bezpłatny. Po złożeniu wpisz w sprawie SALDO datę i sygnaturę/numer wniosku jako dowód złożenia.",
      ];
      break;
    }
    case "ceidg-resumption": {
      title = "Dane do wniosku CEIDG-1 — wznowienie działalności";
      const start = strParam(params, "startDate") ?? "";
      const end = strParam(params, "endDate");
      body = [
        "Składane do: CEIDG — Biznes.gov.pl (Konto Przedsiębiorcy) / urząd gminy / pocztą.",
        "Jeżeli data wznowienia była wskazana we wniosku o zawieszenie, wznowienie następuje automatycznie i ten wniosek nie jest potrzebny.",
        "",
        "DANE DO WNIOSKU CEIDG-1 (wznowienie wykonywania działalności gospodarczej):",
        `Przedsiębiorca: ${org.legalName}`,
        `NIP: ${org.nip}${org.regon ? `, REGON: ${org.regon}` : ""}`,
        `Adres (dane organizacji w SALDO): ${address}`,
        `Data zawieszenia: ${start}`,
        end
          ? `Data wznowienia: ${end}`
          : "Data wznowienia: [uzupełnij — nie wcześniejsza niż 30 dni od daty zawieszenia]",
        "",
        "Wniosek jest bezpłatny. Po złożeniu wpisz w sprawie SALDO datę i sygnaturę/numer wniosku jako dowód złożenia.",
      ];
      break;
    }
    case "ceidg-closure": {
      title = "Dane do wniosku CEIDG-1 — wykreślenie przedsiębiorcy";
      const closure = strParam(params, "closureDate") ?? "";
      body = [
        "Składane do: CEIDG — Biznes.gov.pl (Konto Przedsiębiorcy) / urząd gminy / pocztą, w terminie 7 dni od trwałego zaprzestania działalności.",
        "",
        "DANE DO WNIOSKU CEIDG-1 (wykreślenie przedsiębiorcy z CEIDG):",
        `Przedsiębiorca: ${org.legalName}`,
        `NIP: ${org.nip}${org.regon ? `, REGON: ${org.regon}` : ""}`,
        `Adres (dane organizacji w SALDO): ${address}`,
        `Data trwałego zaprzestania wykonywania działalności: ${closure}`,
        "",
        "Wniosek jest bezpłatny. Po złożeniu wpisz w sprawie SALDO datę i sygnaturę/numer wniosku jako dowód złożenia.",
      ];
      break;
    }
    case "krs-liquidation-opening": {
      title = "Dane do wniosku KRS — zgłoszenie otwarcia likwidacji";
      const number = strParam(params, "resolutionNumber") ?? "";
      const date = strParam(params, "resolutionDate") ?? "";
      const representation = strParam(params, "representation");
      body = [
        "Składane do: sąd rejestrowy KRS za pośrednictwem Portalu Rejestrów Sądowych (e-formularze KRS); spółka ze wzorca S24 — także w systemie S24. Termin: 7 dni od uchwały. Opłata sądowa: 250 zł (PRS) / 200 zł (S24).",
        "",
        "DANE DO E-FORMULARZA (wniosek o zmianę danych podmiotu w rejestrze przedsiębiorców):",
        `Podmiot: ${org.legalName}`,
        `KRS: ${org.krs}, NIP: ${org.nip}${org.regon ? `, REGON: ${org.regon}` : ""}`,
        `Siedziba i adres: ${address}`,
        `Uchwała o rozwiązaniu i otwarciu likwidacji: nr ${number} z dnia ${date}`,
        `Likwidatorzy: ${liquidators.join(", ")}`,
        representation
          ? `Sposób reprezentacji w likwidacji: ${representation}`
          : "Sposób reprezentacji w likwidacji: [uzupełnij z uchwały/umowy spółki przed złożeniem — SALDO nie ma tej danej w sprawie]",
        "Zgłaszane zmiany: otwarcie likwidacji i dopisanie oznaczenia „w likwidacji”, wpis likwidatorów, wykreślenie dotychczasowego zarządu i prokurentów.",
        "",
        "ZAŁĄCZNIKI: protokół zgromadzenia z uchwałą o rozwiązaniu, zgody likwidatorów na pełnienie funkcji, oświadczenie o sposobie reprezentacji.",
      ];
      break;
    }
    case "krs-removal": {
      title = "Dane do wniosku KRS — wykreślenie podmiotu po likwidacji";
      const filings = await loadFilings(pool, process.id);
      const msig = filings.find((f) => f.filingKind === "msig-announcement");
      const distributable = numParam(params, "distributableMinor");
      body = [
        "Składane do: sąd rejestrowy KRS za pośrednictwem Portalu Rejestrów Sądowych (e-formularze KRS). Opłata sądowa: 300 zł.",
        "",
        "DANE DO E-FORMULARZA (wniosek o wykreślenie podmiotu z rejestru przedsiębiorców):",
        `Podmiot: ${org.legalName}`,
        `KRS: ${org.krs}, NIP: ${org.nip}${org.regon ? `, REGON: ${org.regon}` : ""}`,
        `Siedziba i adres: ${address}`,
        `Uchwała o rozwiązaniu: nr ${strParam(params, "resolutionNumber") ?? "—"} z dnia ${strParam(params, "resolutionDate") ?? "—"}`,
        msig?.status === "submitted_confirmed"
          ? `Ogłoszenie w MSiG: opublikowane ${msig.submittedOn ?? ""}, sygnatura ${msig.reference ?? "—"}`
          : "Ogłoszenie w MSiG: brak potwierdzonej publikacji w sprawie — wniosek o wykreślenie wymaga zakończonej likwidacji.",
        distributable != null
          ? `Majątek po likwidacji podzielony między wspólników: ${zl(distributable)} (plan podziału w dokumentach sprawy).`
          : "Podział majątku: wg planu podziału w dokumentach sprawy.",
        "",
        "ZAŁĄCZNIKI: sprawozdanie likwidacyjne z uchwałą o zatwierdzeniu, końcowe sprawozdanie finansowe, oświadczenia likwidatorów o zakończeniu czynności likwidacyjnych i rozliczeniu zobowiązań, potwierdzenie ogłoszenia w MSiG.",
      ];
      break;
    }
    case "msig-announcement": {
      title = "Dane zamówienia ogłoszenia w MSiG (formularz MSiG-M1 / moduł MSiG PRS)";
      const office = strParam(params, "registeredOffice") ?? address;
      body = [
        "Kanał zamówienia: moduł MSiG Portalu Rejestrów Sądowych albo punkt przyjęć ogłoszeń przy sądzie rejestrowym (formularz MSiG-M1). Opłata: 0,70 zł za znak treści, nie mniej niż 60 zł.",
        "",
        `Zamawiający: ${org.legalName}, KRS: ${org.krs}, NIP: ${org.nip}`,
        `Siedziba: ${office}`,
        "",
        "TREŚĆ OGŁOSZENIA (z danych sprawy, art. 279 KSH):",
        `Likwidatorzy spółki ${org.legalName} (NIP: ${org.nip ?? "—"}, siedziba: ${office}) ogłaszają rozwiązanie spółki i otwarcie likwidacji oraz wzywają wierzycieli do zgłoszenia wierzytelności w terminie 3 miesięcy od dnia ukazania się tego ogłoszenia.`,
        `Zgłoszenia należy kierować na adres: ${office}. Likwidatorzy: ${liquidators.join(", ") || "[brak likwidatorów w parametrach sprawy]"}.`,
        "",
        "Jako dowód w sprawie SALDO wpisz DATĘ PUBLIKACJI i numer MSiG — od publikacji biegną terminy ustawowe (3 i 6 miesięcy).",
      ];
      break;
    }
    case "zus-deregistration": {
      title = "Dane do wyrejestrowania w ZUS (ZUS ZWUA / ZUS ZWPA)";
      const closure = strParam(params, "closureDate") ?? "";
      body = [
        "Składane przez: eZUS (aplikacja ePłatnik) albo program Płatnik, w terminie 7 dni od zaprzestania działalności. Dla przedsiębiorcy z CEIDG ZUS sporządza ZWPA/ZWUA z urzędu na podstawie danych z CEIDG — w eZUS zweryfikuj, czy wyrejestrowanie nastąpiło.",
        "",
        "DANE WYREJESTROWANIA:",
        `Płatnik: ${org.legalName}`,
        `NIP: ${org.nip}${org.regon ? `, REGON: ${org.regon}` : ""}`,
        `Adres: ${address}`,
        `Data zaprzestania działalności (ustanie tytułu do ubezpieczeń): ${closure}`,
        "Dokumenty: ZUS ZWUA — wyrejestrowanie osób ubezpieczonych (z kodem przyczyny wyrejestrowania), ZUS ZCNA — członkowie rodzin, ZUS ZWPA — wyrejestrowanie płatnika składek.",
        "",
        "Jako dowód w sprawie SALDO wpisz datę przekazania dokumentów i ich identyfikator z eZUS albo datę wyrejestrowania z urzędu.",
      ];
      break;
    }
    case "vat-z": {
      title = "Dane do zgłoszenia VAT-Z(6) o zaprzestaniu wykonywania czynności opodatkowanych";
      const closure = strParam(params, "closureDate") ?? "";
      body = [
        "Składane do: naczelnik urzędu skarbowego właściwy dla podatnika w ostatnim dniu wykonywania czynności opodatkowanych — osobiście, pocztą, w e-Urzędzie Skarbowym albo przez e-Deklaracje, w terminie 7 dni od zaprzestania czynności (art. 96 ust. 6 i 12 ustawy o VAT).",
        "",
        "DANE FORMULARZA VAT-Z(6):",
        "Część A — miejsce składania: [nazwę właściwego naczelnika urzędu skarbowego uzupełnia składający — SALDO nie zna właściwości miejscowej i jej nie zgaduje]",
        `Część B — NIP: ${org.nip}; pełna nazwa: ${org.legalName}; adres siedziby: ${address}`,
        `Część C — data zaprzestania wykonywania czynności: ${closure}; przyczyna: likwidacja / zaprzestanie działalności (pole 17 formularza)`,
        "Część D — osoba reprezentująca podatnika: podpisuje składający.",
        "",
        "Po złożeniu elektronicznie zachowaj UPO i wpisz jego numer oraz datę jako dowód w sprawie SALDO. Od 1 stycznia 2027 r. podatnicy wykreślani z CEIDG/KRS co do zasady nie składają VAT-Z (art. 96 ust. 6a–6b ustawy o VAT).",
      ];
      break;
    }
    default:
      throw new LifecycleError(422, `Brak pisma dla złożenia: ${input.filingKind}`);
  }

  const content = [...head, title, "", ...body, ...sign].join("\n");
  const artifactKind = `letter-${input.filingKind}`;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into lifecycle_artifacts
         (organization_id, process_id, stage_key, artifact_kind, title, content, data, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [
        input.organizationId, process.id, stage.key, artifactKind,
        title, content,
        JSON.stringify({ filingKind: input.filingKind, letter: true }),
        input.userId,
      ],
    );
    await caseEvent(client, input.organizationId, process.caseId, input.userId, "document",
      "Wygenerowano pismo do złożenia z danych sprawy", `${title} (${artifactKind})`);
    await audit(client, input.organizationId, input.userId, "lifecycle.letter_generated",
      `lifecycle:${process.id}`, { filingKind: input.filingKind });
    await client.query("commit");
    return { id: (rows[0] as { id: string }).id, artifactKind };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- złożenia ------------------------------- */

const FILING_CHANNELS: Record<string, string> = {
  "ceidg-suspension": "ceidg",
  "ceidg-resumption": "ceidg",
  "ceidg-closure": "ceidg",
  "krs-liquidation-opening": "krs-prs",
  "krs-removal": "krs-prs",
  "msig-announcement": "msig",
  "zus-deregistration": "zus-pue",
  "vat-z": "tax-office",
};

export async function prepareFiling(
  pool: Pool,
  input: { organizationId: string; userId: string; processId: string; filingKind: string },
): Promise<{ id: string }> {
  const process = await loadProcess(pool, input.organizationId, input.processId);
  const channel = FILING_CHANNELS[input.filingKind];
  if (!channel) throw new LifecycleError(422, `Nieznane złożenie: ${input.filingKind}`);
  const defs = stageDefs(process.kind, process.subtype);
  if (!defs.some((d) => d.requiredFiling === input.filingKind)) {
    throw new LifecycleError(422, `Złożenie ${input.filingKind} nie należy do tego procesu.`);
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into lifecycle_filings (organization_id, process_id, filing_kind, channel, created_by)
       values ($1,$2,$3,$4,$5)
       on conflict (process_id, filing_kind) do nothing
       returning id`,
      [input.organizationId, process.id, input.filingKind, channel, input.userId],
    );
    let id = (rows[0] as { id: string } | undefined)?.id;
    if (!id) {
      const existing = await client.query(
        `select id from lifecycle_filings where process_id = $1 and filing_kind = $2`,
        [process.id, input.filingKind],
      );
      id = (existing.rows[0] as { id: string }).id;
    }
    await audit(client, input.organizationId, input.userId, "lifecycle.filing_prepared",
      `lifecycle:${process.id}`, { filingKind: input.filingKind, channel });
    await client.query("commit");
    return { id };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Potwierdzenie ręcznego złożenia — WYŁĄCZNIE z dowodem: data
 * złożenia + sygnatura/UPO/numer wniosku. Bez dowodu status zostaje
 * 'prepared' i etap pozostaje zablokowany.
 */
export async function confirmFiling(
  pool: Pool,
  input: {
    organizationId: string; userId: string; processId: string;
    filingKind: string; submittedOn: string; reference: string;
    note?: string | null; evidenceDocumentId?: string | null;
  },
): Promise<{ id: string }> {
  const process = await loadProcess(pool, input.organizationId, input.processId);
  if (!FILING_CHANNELS[input.filingKind]) {
    throw new LifecycleError(422, `Nieznane złożenie: ${input.filingKind}`);
  }
  if (!isIsoDate(input.submittedOn ?? "")) {
    throw new LifecycleError(422, "Podaj datę faktycznego złożenia (dowód złożenia).");
  }
  if (!input.reference?.trim()) {
    throw new LifecycleError(422, "Podaj sygnaturę/UPO/numer wniosku — bez dowodu złożenie nie istnieje w SALDO.");
  }
  if (input.evidenceDocumentId) {
    // Plik dowodu musi być dokumentem TEJ organizacji — cudzy dokument
    // nie może domykać etapu sprawy.
    const { rows: docRows } = await pool.query(
      `select id from documents where id = $1 and organization_id = $2`,
      [input.evidenceDocumentId, input.organizationId],
    );
    if (docRows.length === 0) {
      throw new LifecycleError(422, "Wskazany dokument dowodu nie istnieje w tej organizacji — wgraj potwierdzenie do modułu dokumentów tej organizacji.");
    }
  }
  await prepareFiling(pool, {
    organizationId: input.organizationId, userId: input.userId,
    processId: input.processId, filingKind: input.filingKind,
  });
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update lifecycle_filings
          set status = 'submitted_confirmed', submitted_on = $3,
              reference = $4, note = $5, evidence_document_id = $6,
              confirmed_by = $7, updated_at = now()
        where process_id = $1 and filing_kind = $2
        returning id`,
      [
        process.id, input.filingKind, input.submittedOn,
        input.reference.trim(), input.note?.trim() || null,
        input.evidenceDocumentId ?? null, input.userId,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    // Ogłoszenie MSiG otwiera ustawowe terminy wierzycieli i podziału.
    if (input.filingKind === "msig-announcement") {
      const timeline = creditorTimeline({
        resolutionDate: strParam(process.params, "resolutionDate") ?? input.submittedOn,
        announcementDate: input.submittedOn,
      });
      if (timeline.claimsBy) {
        await addDeadlineRow(client, input.organizationId, process.caseId, input.userId, {
          title: "Termin zgłoszenia wierzytelności w likwidacji (3 miesiące od ogłoszenia MSiG)",
          dueDate: timeline.claimsBy,
          kind: "statutory",
          source: timeline.legalBasis,
        });
      }
      if (timeline.distributionNotBefore) {
        await addDeadlineRow(client, input.organizationId, process.caseId, input.userId, {
          title: "Najwcześniejszy podział majątku po likwidacji (6 miesięcy od ogłoszenia MSiG)",
          dueDate: timeline.distributionNotBefore,
          kind: "statutory",
          source: timeline.legalBasis,
        });
      }
    }
    if (input.filingKind === "ceidg-suspension") {
      await client.query(
        `update organizations set lifecycle_state = 'suspended' where id = $1`,
        [input.organizationId],
      );
    }
    if (input.filingKind === "ceidg-resumption") {
      await client.query(
        `update organizations set lifecycle_state = 'active' where id = $1`,
        [input.organizationId],
      );
    }
    await caseEvent(client, input.organizationId, process.caseId, input.userId, "decision",
      "Potwierdzono ręczne złożenie z dowodem",
      `${input.filingKind}: ${input.submittedOn}, sygnatura ${input.reference.trim()}`);
    await audit(client, input.organizationId, input.userId, "lifecycle.filing_confirmed",
      `lifecycle:${process.id}`, { filingKind: input.filingKind, submittedOn: input.submittedOn });
    await client.query("commit");
    return { id };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/* --------------------------- etapy i zamknięcie -------------------------- */

export async function completeStage(
  pool: Pool,
  input: { organizationId: string; userId: string; processId: string; stageKey: string },
): Promise<{ stageKey: string; status: string }> {
  const process = await loadProcess(pool, input.organizationId, input.processId);
  if (process.status !== "active") {
    throw new LifecycleError(409, "Proces nie jest aktywny.");
  }
  const [stages, artifacts, filings] = await Promise.all([
    loadStages(pool, process),
    loadArtifacts(pool, process.id),
    loadFilings(pool, process.id),
  ]);
  const stage = stages.find((s) => s.stageKey === input.stageKey);
  if (!stage) throw new LifecycleError(404, "Nie znaleziono etapu w tym procesie.");
  if (stage.status === "done") return { stageKey: stage.stageKey, status: "done" };

  const gate = canCompleteStage({
    stageKey: stage.stageKey,
    requiredArtifacts: stage.requiredArtifacts,
    requiredFiling: stage.requiredFiling,
    artifactKindsPresent: artifacts.map((a) => a.artifactKind),
    filings: filings.map((f) => ({ filingKind: f.filingKind, status: f.status })),
  });
  const reasons = [...gate.reasons];

  // Dodatkowa bramka czasowa podziału majątku (art. 286 § 1 KSH).
  if (process.kind === "company_liquidation" && stage.stageKey === "distribution") {
    const plan = artifacts.filter((a) => a.artifactKind === "distribution-plan").at(-1);
    const check = plan?.data.check as { status?: string; reasons?: string[] } | undefined;
    if (!check || check.status !== "ok") {
      reasons.push(...(check?.reasons ?? ["Plan podziału nie przeszedł kontroli silnika (suma udziałów / termin 6 miesięcy)."]));
    }
  }
  // Bramka spisu przy wznowieniu JDG.
  if (process.kind === "jdg_suspension" && stage.stageKey === "resume") {
    const stock = resumeStocktakeRequired({
      startDate: strParam(process.params, "startDate") ?? "",
      resumeDate: strParam(process.params, "endDate") ?? new Date().toISOString().slice(0, 10),
      stockChangedDeclared: process.params.stockChangedDeclared === true,
    });
    if (stock.required && !artifacts.some((a) => a.artifactKind === "resume-stocktake")) {
      reasons.push(`Wymagany spis z natury przy wznowieniu: ${stock.reason}`);
    }
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    if (reasons.length > 0) {
      await client.query(
        `update lifecycle_stages set blocked_reason = $3, updated_at = now()
          where process_id = $1 and stage_key = $2`,
        [process.id, stage.stageKey, reasons.join(" ")],
      );
      await client.query("commit");
      throw new LifecycleError(422, `Etap zablokowany: ${reasons.join(" ")}`);
    }
    await client.query(
      `update lifecycle_stages
          set status = 'done', blocked_reason = null,
              completed_by = $3, completed_at = now(), updated_at = now()
        where process_id = $1 and stage_key = $2`,
      [process.id, stage.stageKey, input.userId],
    );
    await caseEvent(client, input.organizationId, process.caseId, input.userId, "step",
      "Ukończono etap cyklu życia", `${stage.title} (${stage.stageKey})`);
    await audit(client, input.organizationId, input.userId, "lifecycle.stage_completed",
      `lifecycle:${process.id}`, { stageKey: stage.stageKey });
    await client.query("commit");
    return { stageKey: stage.stageKey, status: "done" };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function completeProcess(
  pool: Pool,
  input: { organizationId: string; userId: string; processId: string },
): Promise<{ id: string; status: string; organizationState: string }> {
  const process = await loadProcess(pool, input.organizationId, input.processId);
  if (process.status !== "active") {
    throw new LifecycleError(409, "Proces nie jest aktywny.");
  }
  const stages = await loadStages(pool, process);
  const open = stages.filter((s) => s.status !== "done");
  if (open.length > 0) {
    throw new LifecycleError(
      422,
      `Nieukończone etapy: ${open.map((s) => s.title).join(", ")}. Proces zamyka się dopiero po wszystkich etapach.`,
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update lifecycle_processes
          set status = 'completed', completed_at = now(), updated_at = now()
        where id = $1`,
      [process.id],
    );
    let organizationState = "active";
    if (process.kind === "jdg_suspension") {
      await client.query(
        `update organizations set lifecycle_state = 'active' where id = $1`,
        [input.organizationId],
      );
    } else {
      const baseDate = process.kind === "jdg_closure"
        ? strParam(process.params, "closureDate") ?? new Date().toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);
      const retention = retentionUntil(baseDate);
      await client.query(
        `update organizations
            set lifecycle_state = 'closed', lifecycle_closed_at = now(),
                lifecycle_retention_until = $2
          where id = $1`,
        [input.organizationId, retention.retentionUntil],
      );
      organizationState = "closed";
    }
    await client.query(
      `update cases set status = 'completed', closed_at = now(), updated_at = now()
        where id = $1`,
      [process.caseId],
    );
    await caseEvent(client, input.organizationId, process.caseId, input.userId, "status",
      "Zakończono sprawę cyklu życia firmy",
      organizationState === "closed"
        ? "Organizacja zamknięta w SALDO: zapisy zamrożone, odczyt i eksport dostępne do końca retencji."
        : "Działalność wznowiona — organizacja aktywna.");
    await audit(client, input.organizationId, input.userId, "lifecycle.process_completed",
      `lifecycle:${process.id}`, { kind: process.kind, organizationState });
    await client.query("commit");
    return { id: process.id, status: "completed", organizationState };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function cancelProcess(
  pool: Pool,
  input: { organizationId: string; userId: string; processId: string },
): Promise<{ id: string; status: string }> {
  const process = await loadProcess(pool, input.organizationId, input.processId);
  if (process.status !== "active") {
    throw new LifecycleError(409, "Proces nie jest aktywny.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update lifecycle_processes set status = 'cancelled', updated_at = now() where id = $1`,
      [process.id],
    );
    if (process.kind === "jdg_suspension") {
      await client.query(
        `update organizations set lifecycle_state = 'active'
          where id = $1 and lifecycle_state = 'suspended'`,
        [input.organizationId],
      );
    }
    await caseEvent(client, input.organizationId, process.caseId, input.userId, "status",
      "Anulowano sprawę cyklu życia firmy", process.kind);
    await audit(client, input.organizationId, input.userId, "lifecycle.process_cancelled",
      `lifecycle:${process.id}`, { kind: process.kind });
    await client.query("commit");
    return { id: process.id, status: "cancelled" };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
