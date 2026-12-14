import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import {
  ACT_STAGE_LABELS_PL,
  IDENTITY_SERVICES,
  PESEL_NOT_IDENTITY_NOTE,
  actStage,
  classifyLegalImpact,
  eliRequestPath,
  entryIntoForceAlerts,
  isValidPesel,
  maskPesel,
  parseCeidg,
  parseEliAct,
  parseKrsRepresentation,
  poaState,
  poaUsable,
  profileOfKind,
  type ActStage,
  type EliAct,
  type ManualLegalChangeInput,
} from "@/domain/legal-intelligence";
import { isValidNip, normalizeNip, type OrganizationKind } from "@/domain/organizations";
import { appendAudit } from "@/server/audit";
import { encryptSecret, secretBoxKey } from "@/server/secretBox";
import { organizationContext } from "@/server/tax/service";

/**
 * LEGAL INTELLIGENCE + IDENTITY service.
 *
 * External reads only on explicit user action: Sejm ELI API (public,
 * no key), MS open KRS API (public, no key), CEIDG API v3 (free token;
 * without CEIDG_API_TOKEN the answer is an explicit not_configured,
 * never an invented status). mojeID/mObywatel/e-dowód stay
 * ACCESS_REQUIRES_AGREEMENT. Fixture file (non-production only,
 * SALDO_LEGAL_FIXTURE_FILE) feeds documented-shape payloads for tests
 * and is labelled fixture=true. See docs/LEGAL_IDENTITY.md.
 */

export class LegalIdentityError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const ELI_BASE = process.env.SALDO_ELI_API_URL ?? "https://api.sejm.gov.pl/eli";
const KRS_BASE =
  process.env.SALDO_KRS_API_URL ?? "https://api-krs.ms.gov.pl/api/krs";
const CEIDG_BASE =
  process.env.SALDO_CEIDG_API_URL ?? "https://dane.biznes.gov.pl/api/ceidg/v3";

interface FixtureFile {
  eli?: unknown;
  krs?: unknown;
  ceidg?: unknown;
}

async function fixturePayload(): Promise<FixtureFile | null> {
  // Explicit opt-in only: next start forces NODE_ENV=production even in
  // local e2e, so the gate is SALDO_ALLOW_FIXTURES=1 plus never when
  // SALDO_ENV=production.
  const path = process.env.SALDO_LEGAL_FIXTURE_FILE?.trim();
  if (!path || process.env.SALDO_ALLOW_FIXTURES !== "1") return null;
  if (process.env.SALDO_ENV === "production") return null;
  try {
    return JSON.parse(await readFile(path, "utf8")) as FixtureFile;
  } catch {
    return null;
  }
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(15_000),
      headers: { accept: "application/json", ...(init?.headers ?? {}) },
    });
  } catch {
    throw new LegalIdentityError(
      502,
      "Nie udało się połączyć ze źródłem (brak sieci lub przekroczony czas). SALDO nie podstawia danych zastępczych.",
    );
  }
  if (response.status === 404) {
    throw new LegalIdentityError(404, "Źródło nie znalazło takiego wpisu (HTTP 404).");
  }
  if (!response.ok) {
    throw new LegalIdentityError(502, `Źródło zwróciło błąd HTTP ${response.status}.`);
  }
  return response.json();
}

const today = () => new Date().toISOString().slice(0, 10);

/* --------------------------- LEGAL INTELLIGENCE ---------------------- */

interface ActRow extends Record<string, unknown> {}

function actView(row: ActRow, impacts: unknown[]) {
  const stage = row.stage as ActStage;
  return {
    id: row.id as string,
    eli: row.eli as string | null,
    address: row.address as string | null,
    displayAddress: row.display_address as string | null,
    title: row.title as string,
    actType: row.act_type as string | null,
    statusText: row.status_text as string | null,
    stage,
    stageLabel: ACT_STAGE_LABELS_PL[stage],
    source: row.source as string,
    sourceName: row.source_name as string,
    sourceUrl: row.source_url as string,
    promulgationDate: row.promulgation_date as string | null,
    announcementDate: row.announcement_date as string | null,
    entryIntoForceDate: row.entry_into_force_date as string | null,
    validFrom: row.valid_from as string | null,
    repealDate: row.repeal_date as string | null,
    keywords: row.keywords as string[],
    description: row.description as string | null,
    transitionalNotes: row.transitional_notes as string | null,
    transitionalConfirmedAt: row.transitional_confirmed_at
      ? new Date(row.transitional_confirmed_at as string).toISOString()
      : null,
    fetchedAt: row.fetched_at
      ? new Date(row.fetched_at as string).toISOString()
      : null,
    impacts,
  };
}

const ACT_COLUMNS = `id, eli, address, display_address, title, act_type,
  status_text, stage, source, source_name, source_url,
  promulgation_date::text as promulgation_date,
  announcement_date::text as announcement_date,
  entry_into_force_date::text as entry_into_force_date,
  valid_from::text as valid_from, repeal_date::text as repeal_date,
  keywords, description, transitional_notes, transitional_confirmed_at,
  fetched_at, created_at`;

async function insertActWithImpact(
  client: PoolClient,
  input: {
    organizationId: string;
    actorUserId: string;
    dedupeKey: string;
    eli: string | null;
    address: string | null;
    displayAddress: string | null;
    title: string;
    actType: string | null;
    statusText: string | null;
    stage: ActStage;
    source: "eli" | "manual";
    sourceName: string;
    sourceUrl: string;
    promulgationDate: string | null;
    announcementDate: string | null;
    entryIntoForceDate: string | null;
    validFrom: string | null;
    repealDate: string | null;
    keywords: readonly string[];
    description: string | null;
    fetchedAt: string | null;
    metadata: Record<string, unknown>;
  },
) {
  const { rows } = await client.query(
    `insert into legal_acts
       (organization_id, dedupe_key, eli, address, display_address, title,
        act_type, status_text, stage, source, source_name, source_url,
        promulgation_date, announcement_date, entry_into_force_date,
        valid_from, repeal_date, keywords, description, fetched_at,
        metadata, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
             $18,$19,$20,$21,$22)
     on conflict (organization_id, dedupe_key) do update set
       title = excluded.title, status_text = excluded.status_text,
       stage = excluded.stage,
       entry_into_force_date = excluded.entry_into_force_date,
       valid_from = excluded.valid_from, repeal_date = excluded.repeal_date,
       keywords = excluded.keywords, fetched_at = excluded.fetched_at,
       metadata = excluded.metadata, updated_at = now()
     returning ${ACT_COLUMNS}`,
    [
      input.organizationId, input.dedupeKey, input.eli, input.address,
      input.displayAddress, input.title, input.actType, input.statusText,
      input.stage, input.source, input.sourceName, input.sourceUrl,
      input.promulgationDate, input.announcementDate,
      input.entryIntoForceDate, input.validFrom, input.repealDate,
      JSON.stringify(input.keywords), input.description, input.fetchedAt,
      JSON.stringify(input.metadata), input.actorUserId,
    ],
  );
  const act = rows[0] as ActRow;
  const impacts = classifyLegalImpact({
    title: input.title,
    keywords: input.keywords,
    description: input.description,
  });
  for (const impact of impacts) {
    await client.query(
      `insert into legal_act_impacts
         (organization_id, act_id, profile, matched_terms, rationale)
       values ($1,$2,$3,$4,$5)
       on conflict (act_id, profile) do update set
         matched_terms = excluded.matched_terms,
         rationale = excluded.rationale`,
      [
        input.organizationId, act.id, impact.profile,
        JSON.stringify(impact.matchedTerms), impact.rationale,
      ],
    );
  }
  // Alert tasks before entry into force (never for drafts).
  const alerts = entryIntoForceAlerts({
    stage: input.stage,
    entryIntoForceDate: input.entryIntoForceDate,
    asOf: today(),
  });
  for (const alert of alerts) {
    await client.query(
      `insert into legal_tasks
         (organization_id, act_id, kind, threshold_days, title, due_date,
          dedupe_key)
       values ($1,$2,'entry-into-force-alert',$3,$4,$5,$6)
       on conflict (organization_id, dedupe_key) do nothing`,
      [
        input.organizationId, act.id, alert.thresholdDays,
        alert.thresholdDays === 0
          ? `Prawo wchodzi w życie ${alert.dueDate}: ${input.title}`
          : `Za ${alert.thresholdDays} dni przed wejściem w życie (${alert.dueDate}): ${input.title}`,
        alert.dueDate,
        `legal-alert:${act.id}:${alert.thresholdDays}`,
      ],
    );
  }
  return { act, impacts, alertsCreated: alerts.length };
}

/** Fetch act metadata from the Sejm ELI API by ELI id or address. */
export async function fetchEliAct(pool: Pool, input: {
  organizationId: string;
  actorUserId: string;
  identifier: string;
}) {
  const path = eliRequestPath(input.identifier);
  if (!path) {
    throw new LegalIdentityError(
      400,
      "Podaj identyfikator ELI (np. DU/2024/123) albo adres publikacyjny (np. WDU20240000123).",
    );
  }
  const fixture = await fixturePayload();
  const payload = fixture?.eli ?? (await fetchJson(`${ELI_BASE}${path}`));
  let eliAct: EliAct;
  try {
    eliAct = parseEliAct(payload);
  } catch (error) {
    throw new LegalIdentityError(
      502,
      error instanceof Error ? error.message : "Odpowiedź ELI ma nieoczekiwany format.",
    );
  }
  const stage = actStage(eliAct, today());
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await insertActWithImpact(client, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      dedupeKey: `eli:${eliAct.eli ?? eliAct.address ?? input.identifier.toUpperCase()}`,
      eli: eliAct.eli,
      address: eliAct.address,
      displayAddress: eliAct.displayAddress,
      title: eliAct.title,
      actType: eliAct.type,
      statusText: eliAct.status,
      stage,
      source: "eli",
      sourceName: "ISAP / ELI API Sejmu RP",
      sourceUrl: "https://api.sejm.gov.pl/eli",
      promulgationDate: eliAct.promulgationDate,
      announcementDate: eliAct.announcementDate,
      entryIntoForceDate: eliAct.entryIntoForceDate,
      validFrom: eliAct.validFrom,
      repealDate: eliAct.repealDate,
      keywords: eliAct.keywords,
      description: null,
      fetchedAt: new Date().toISOString(),
      metadata: {
        fixture: Boolean(fixture?.eli),
        inForce: eliAct.inForce,
        releasedBy: eliAct.releasedBy,
        referenceKinds: eliAct.referenceKinds,
      },
    });
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "legal.act.fetch-eli",
      subject: String(result.act.id),
      occurredAt: new Date().toISOString(),
      details: { eli: eliAct.eli ?? "", stage },
    });
    await client.query("commit");
    return {
      act: actView(result.act, result.impacts),
      alertsCreated: result.alertsCreated,
      fixture: Boolean(fixture?.eli),
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createManualLegalAct(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    value: ManualLegalChangeInput;
  },
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await insertActWithImpact(client, {
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      dedupeKey: `manual:${input.value.sourceUrl}:${input.value.title}`,
      eli: null, address: null, displayAddress: null,
      title: input.value.title,
      actType: null, statusText: null,
      stage: input.value.stage,
      source: "manual",
      sourceName: input.value.sourceName,
      sourceUrl: input.value.sourceUrl,
      promulgationDate: null,
      announcementDate: input.value.announcementDate,
      entryIntoForceDate: input.value.entryIntoForceDate,
      validFrom: null, repealDate: null,
      keywords: [],
      description: input.value.description,
      fetchedAt: null,
      metadata: {},
    });
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "legal.act.create-manual",
      subject: String(result.act.id),
      occurredAt: new Date().toISOString(),
      details: { stage: input.value.stage, sourceName: input.value.sourceName },
    });
    await client.query("commit");
    return {
      act: actView(result.act, result.impacts),
      alertsCreated: result.alertsCreated,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listLegalIntelligence(pool: Pool, organizationId: string) {
  const org = await organizationContext(pool, organizationId);
  if (!org) throw new LegalIdentityError(404, "Nie znaleziono organizacji.");
  const profile = profileOfKind(org.kind as OrganizationKind);
  const [acts, impacts, tasks] = await Promise.all([
    pool.query(
      `select ${ACT_COLUMNS} from legal_acts
        where organization_id = $1
        order by entry_into_force_date nulls last, created_at desc`,
      [organizationId],
    ),
    pool.query(
      `select act_id, profile, matched_terms, rationale
         from legal_act_impacts where organization_id = $1`,
      [organizationId],
    ),
    pool.query(
      `select id, act_id, kind, threshold_days, title,
              due_date::text as due_date, status, created_at
         from legal_tasks where organization_id = $1
        order by status, due_date`,
      [organizationId],
    ),
  ]);
  const impactsByAct = new Map<string, unknown[]>();
  for (const row of impacts.rows) {
    const list = impactsByAct.get(row.act_id as string) ?? [];
    list.push({
      profile: row.profile, matchedTerms: row.matched_terms,
      rationale: row.rationale,
    });
    impactsByAct.set(row.act_id as string, list);
  }
  const actViews = acts.rows.map((row) =>
    actView(row as ActRow, impactsByAct.get(row.id as string) ?? []),
  );
  const taskViews = tasks.rows.map((row) => ({
    id: row.id, actId: row.act_id, kind: row.kind,
    thresholdDays: row.threshold_days, title: row.title,
    dueDate: row.due_date, status: row.status,
  }));
  const asOf = today();
  const briefing = {
    profile,
    drafts: actViews.filter((a) => a.stage === "draft").length,
    publishedNotInForce: actViews.filter(
      (a) => a.stage === "published-not-in-force",
    ).length,
    inForce: actViews.filter((a) => a.stage === "in-force").length,
    affectingProfile: actViews.filter((a) =>
      (a.impacts as { profile: string }[]).some((i) => i.profile === profile),
    ).length,
    openTasks: taskViews.filter((t) => t.status === "open").length,
    nextEntryIntoForce:
      actViews
        .filter(
          (a) => a.entryIntoForceDate && a.entryIntoForceDate >= asOf &&
            a.stage !== "draft",
        )
        .sort((a, b) =>
          String(a.entryIntoForceDate).localeCompare(String(b.entryIntoForceDate)),
        )[0]?.entryIntoForceDate ?? null,
  };
  return { profile, acts: actViews, tasks: taskViews, briefing };
}

export async function confirmTransitional(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; actId: string; notes: string },
) {
  if (!input.notes.trim()) {
    throw new LegalIdentityError(400, "Opisz przepisy przejściowe ze źródła.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update legal_acts set transitional_notes = $3,
         transitional_confirmed_by = $4, transitional_confirmed_at = now(),
         updated_at = now()
        where organization_id = $1 and id = $2
        returning id`,
      [input.organizationId, input.actId, input.notes.trim(), input.actorUserId],
    );
    if (!rows[0]) throw new LegalIdentityError(404, "Nie znaleziono aktu.");
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "legal.act.confirm-transitional",
      subject: input.actId,
      occurredAt: new Date().toISOString(),
      details: {},
    });
    await client.query("commit");
    return { confirmed: true };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function completeLegalTask(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; taskId: string },
) {
  const { rows } = await pool.query(
    `update legal_tasks set status = 'done', completed_by = $3,
       completed_at = now()
      where organization_id = $1 and id = $2 and status = 'open'
      returning id`,
    [input.organizationId, input.taskId, input.actorUserId],
  );
  if (!rows[0]) throw new LegalIdentityError(404, "Nie znaleziono otwartego zadania.");
  return { done: true };
}

/** Upcoming acts affecting the org profile — LEGAL agent input. */
export async function upcomingLegalActs(pool: Pool, organizationId: string) {
  const { acts, profile } = await listLegalIntelligence(pool, organizationId);
  return acts.filter(
    (act) =>
      act.stage !== "draft" &&
      act.entryIntoForceDate !== null &&
      act.entryIntoForceDate >= today() &&
      (act.impacts as { profile: string }[]).some((i) => i.profile === profile),
  );
}

/* -------------------------------- IDENTITY ---------------------------- */

function identityKey(): Buffer {
  const value =
    process.env.SALDO_IDENTITY_KEY ??
    process.env.HR_SECRET_KEY ??
    process.env.AUTH_SECRET_KEY;
  return secretBoxKey(
    "SALDO_IDENTITY_KEY",
    value,
    "Szyfrowanie identyfikatorów nie jest skonfigurowane (brak SALDO_IDENTITY_KEY). SALDO nie przechowuje PESEL w postaci jawnej.",
  );
}

export async function upsertIdentityProfile(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    subjectKind: "person" | "organization";
    fullName: string;
    pesel?: string | null;
    nip?: string | null;
    regon?: string | null;
    krs?: string | null;
    addresses?: unknown;
    source?: string;
    verificationMethod?: string | null;
    evidenceDocumentId?: string | null;
    notes?: string | null;
  },
) {
  if (input.fullName.trim().length < 2) {
    throw new LegalIdentityError(400, "Podaj imię i nazwisko albo nazwę podmiotu.");
  }
  let peselEncrypted: string | null = null;
  let peselMasked: string | null = null;
  let peselHash: string | null = null;
  if (input.pesel) {
    const pesel = input.pesel.replace(/[\s-]/g, "");
    if (!isValidPesel(pesel)) {
      throw new LegalIdentityError(400, "PESEL ma nieprawidłową sumę kontrolną.");
    }
    const key = identityKey();
    peselEncrypted = encryptSecret(pesel, key);
    peselMasked = maskPesel(pesel);
    peselHash = createHmac("sha256", key).update(`pesel:${pesel}`).digest("hex");
  }
  const nip = input.nip ? normalizeNip(input.nip) : null;
  if (nip && !isValidNip(nip)) {
    throw new LegalIdentityError(400, "NIP ma nieprawidłową sumę kontrolną.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into identity_profiles
         (organization_id, subject_kind, full_name, pesel_encrypted,
          pesel_masked, pesel_hash, nip, regon, krs, addresses, source,
          verification_method, verified_at, evidence_document_id, notes,
          created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::text,
               case when $12::text is null then null else now() end,$13,$14,$15)
       on conflict (organization_id, subject_kind) do update set
         full_name = excluded.full_name,
         pesel_encrypted = coalesce(excluded.pesel_encrypted, identity_profiles.pesel_encrypted),
         pesel_masked = coalesce(excluded.pesel_masked, identity_profiles.pesel_masked),
         pesel_hash = coalesce(excluded.pesel_hash, identity_profiles.pesel_hash),
         nip = coalesce(excluded.nip, identity_profiles.nip),
         regon = coalesce(excluded.regon, identity_profiles.regon),
         krs = coalesce(excluded.krs, identity_profiles.krs),
         addresses = excluded.addresses, source = excluded.source,
         verification_method = excluded.verification_method,
         verified_at = excluded.verified_at,
         evidence_document_id = coalesce(excluded.evidence_document_id, identity_profiles.evidence_document_id),
         notes = excluded.notes, updated_at = now()
       returning id, subject_kind, full_name, pesel_masked, nip, regon, krs,
                 addresses, source, verification_method, verified_at,
                 evidence_document_id, notes, updated_at`,
      [
        input.organizationId, input.subjectKind, input.fullName.trim(),
        peselEncrypted, peselMasked, peselHash, nip,
        input.regon ?? null, input.krs ?? null,
        JSON.stringify(Array.isArray(input.addresses) ? input.addresses : []),
        input.source ?? "manual", input.verificationMethod ?? null,
        input.evidenceDocumentId ?? null, input.notes ?? null,
        input.actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "identity.profile.upsert",
      subject: String(rows[0].id),
      occurredAt: new Date().toISOString(),
      details: { subjectKind: input.subjectKind, peselProvided: String(Boolean(input.pesel)) },
    });
    await client.query("commit");
    return profileView(rows[0] as Record<string, unknown>);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function profileView(row: Record<string, unknown>) {
  return {
    id: row.id, subjectKind: row.subject_kind, fullName: row.full_name,
    peselMasked: row.pesel_masked, nip: row.nip, regon: row.regon,
    krs: row.krs, addresses: row.addresses, source: row.source,
    verificationMethod: row.verification_method,
    verifiedAt: row.verified_at
      ? new Date(row.verified_at as string).toISOString() : null,
    evidenceDocumentId: row.evidence_document_id, notes: row.notes,
  };
}

/** Representation from the MS open KRS API (P, then S register). */
export async function fetchKrsRepresentation(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; krs: string },
) {
  const krs = input.krs.replace(/\D/g, "").padStart(10, "0");
  if (!/^\d{10}$/.test(krs) || krs === "0000000000") {
    throw new LegalIdentityError(400, "Podaj 10-cyfrowy numer KRS.");
  }
  const fixture = await fixturePayload();
  let payload: unknown = fixture?.krs ?? null;
  let register: "P" | "S" = "P";
  if (!payload) {
    try {
      payload = await fetchJson(
        `${KRS_BASE}/OdpisAktualny/${krs}?rejestr=P&format=json`,
      );
    } catch (error) {
      if (error instanceof LegalIdentityError && error.status === 404) {
        register = "S";
        payload = await fetchJson(
          `${KRS_BASE}/OdpisAktualny/${krs}?rejestr=S&format=json`,
        );
      } else throw error;
    }
  }
  const representation = parseKrsRepresentation(payload);
  if (!representation.found) {
    throw new LegalIdentityError(
      404,
      "KRS nie zwrócił odpisu dla tego numeru (podmiot usunięty albo zły rejestr).",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into representation_snapshots
         (organization_id, source, krs_number, register, entity_name,
          legal_form, body_name, representation_method, members,
          prokurenci, extract_date, evidence, created_by)
       values ($1,'krs',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       returning id, fetched_at`,
      [
        input.organizationId, krs, register, representation.entityName,
        representation.legalForm, representation.bodyName,
        representation.representationMethod,
        JSON.stringify(representation.members),
        JSON.stringify(representation.prokurenci),
        representation.extractDate,
        JSON.stringify({
          fixture: Boolean(fixture?.krs),
          lastEntryDate: representation.lastEntryDate,
          namesMaskedBySource: representation.namesMaskedBySource,
          sourceUrl: "https://api-krs.ms.gov.pl/api/krs",
        }),
        input.actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "identity.krs.representation",
      subject: String(rows[0].id),
      occurredAt: new Date().toISOString(),
      details: { krs, register },
    });
    await client.query("commit");
    return {
      snapshotId: rows[0].id as string,
      krs, register, representation,
      fixture: Boolean(fixture?.krs),
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** CEIDG status by NIP — explicit not_configured without a token. */
export async function ceidgLookup(nipRaw: string) {
  const nip = normalizeNip(nipRaw);
  if (!isValidNip(nip)) {
    throw new LegalIdentityError(400, "CEIDG wymaga prawidłowego NIP.");
  }
  const fixture = await fixturePayload();
  const token = process.env.CEIDG_API_TOKEN?.trim();
  if (!fixture?.ceidg && !token) {
    return {
      status: "not_configured" as const,
      result: null,
      instruction: IDENTITY_SERVICES.find((s) => s.id === "ceidg")?.instruction,
    };
  }
  const payload = fixture?.ceidg ??
    (await fetchJson(`${CEIDG_BASE}/firmy?nip=${nip}`, {
      headers: { authorization: `Bearer ${token}` },
    }));
  return {
    status: "ok" as const,
    result: parseCeidg(payload),
    fixture: Boolean(fixture?.ceidg),
  };
}

export async function createPowerOfAttorney(
  pool: Pool,
  input: {
    organizationId: string;
    actorUserId: string;
    grantor: string;
    attorneyName: string;
    scope: string;
    scopeCodes?: readonly string[];
    validFrom: string;
    validTo?: string | null;
    documentId?: string | null;
    evidenceId?: string | null;
  },
) {
  if (!input.grantor.trim() || !input.attorneyName.trim() || !input.scope.trim()) {
    throw new LegalIdentityError(
      400,
      "Podaj mocodawcę, pełnomocnika i zakres pełnomocnictwa.",
    );
  }
  if (input.validTo && input.validTo < input.validFrom) {
    throw new LegalIdentityError(400, "Data końca nie może być przed datą początku.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into powers_of_attorney
         (organization_id, grantor, attorney_name, scope, scope_codes,
          valid_from, valid_to, document_id, evidence_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       returning id, grantor, attorney_name, scope, scope_codes,
                 valid_from::text as valid_from, valid_to::text as valid_to,
                 status, evidence_id`,
      [
        input.organizationId, input.grantor.trim(), input.attorneyName.trim(),
        input.scope.trim(), JSON.stringify(input.scopeCodes ?? []),
        input.validFrom, input.validTo ?? null, input.documentId ?? null,
        input.evidenceId ?? null, input.actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "identity.poa.create",
      subject: String(rows[0].id),
      occurredAt: new Date().toISOString(),
      details: { validTo: input.validTo ?? "" },
    });
    await client.query("commit");
    return poaView(rows[0] as Record<string, unknown>);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function poaView(row: Record<string, unknown>) {
  const validFrom = row.valid_from as string;
  const validTo = row.valid_to as string | null;
  const status = row.status as string;
  return {
    id: row.id, grantor: row.grantor, attorneyName: row.attorney_name,
    scope: row.scope as string, scopeCodes: row.scope_codes, validFrom, validTo,
    status: status as string, evidenceId: row.evidence_id ?? null,
    state: poaState({ status, validFrom, validTo }, today()),
  };
}

export async function revokePowerOfAttorney(
  pool: Pool,
  input: { organizationId: string; actorUserId: string; poaId: string },
) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update powers_of_attorney set status = 'revoked', revoked_at = now(),
         revoked_by = $3
        where organization_id = $1 and id = $2 and status = 'active'
        returning id`,
      [input.organizationId, input.poaId, input.actorUserId],
    );
    if (!rows[0]) {
      throw new LegalIdentityError(404, "Nie znaleziono aktywnego pełnomocnictwa.");
    }
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "identity.poa.revoke",
      subject: input.poaId,
      occurredAt: new Date().toISOString(),
      details: {},
    });
    await client.query("commit");
    return { revoked: true };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Gate: expired/revoked PoA blocks relying on it (explicit reason). */
export async function checkPowerOfAttorney(
  pool: Pool,
  input: { organizationId: string; poaId: string; asOf?: string },
) {
  const { rows } = await pool.query(
    `select id, grantor, attorney_name, scope, scope_codes,
            valid_from::text as valid_from, valid_to::text as valid_to,
            status, evidence_id
       from powers_of_attorney where organization_id = $1 and id = $2`,
    [input.organizationId, input.poaId],
  );
  if (!rows[0]) throw new LegalIdentityError(404, "Nie znaleziono pełnomocnictwa.");
  const poa = poaView(rows[0] as Record<string, unknown>);
  const check = poaUsable(
    { status: poa.status, validFrom: poa.validFrom, validTo: poa.validTo, scope: poa.scope },
    input.asOf ?? today(),
  );
  return { poa, ...check };
}

export async function listIdentity(pool: Pool, organizationId: string) {
  const [profiles, snapshots, poas] = await Promise.all([
    pool.query(
      `select id, subject_kind, full_name, pesel_masked, nip, regon, krs,
              addresses, source, verification_method, verified_at,
              evidence_document_id, notes
         from identity_profiles where organization_id = $1
        order by subject_kind`,
      [organizationId],
    ),
    pool.query(
      `select id, source, krs_number, register, entity_name, legal_form,
              body_name, representation_method, members, prokurenci,
              extract_date::text as extract_date, fetched_at, evidence
         from representation_snapshots where organization_id = $1
        order by fetched_at desc limit 5`,
      [organizationId],
    ),
    pool.query(
      `select id, grantor, attorney_name, scope, scope_codes,
              valid_from::text as valid_from, valid_to::text as valid_to,
              status, evidence_id
         from powers_of_attorney where organization_id = $1
        order by created_at desc`,
      [organizationId],
    ),
  ]);
  return {
    profiles: profiles.rows.map((row) =>
      profileView(row as Record<string, unknown>),
    ),
    representation: snapshots.rows.map((row) => ({
      id: row.id, source: row.source, krsNumber: row.krs_number,
      register: row.register, entityName: row.entity_name,
      legalForm: row.legal_form, bodyName: row.body_name,
      representationMethod: row.representation_method,
      members: row.members, prokurenci: row.prokurenci,
      extractDate: row.extract_date,
      fetchedAt: new Date(row.fetched_at as string).toISOString(),
      evidence: row.evidence,
    })),
    powersOfAttorney: poas.rows.map((row) =>
      poaView(row as Record<string, unknown>),
    ),
    services: IDENTITY_SERVICES.map((service) => ({
      ...service,
      configured:
        service.id === "ceidg"
          ? Boolean(process.env.CEIDG_API_TOKEN?.trim())
          : service.id === "krs",
    })),
    peselNote: PESEL_NOT_IDENTITY_NOTE,
  };
}
