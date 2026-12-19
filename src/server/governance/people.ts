import type { Pool, PoolClient } from "pg";
import {
  BENEFICIAL_OWNER_CRBR_LABELS_PL,
  GOVERNANCE_BODY_LABELS_PL,
  ORG_PERSON_ACCESS_LABELS_PL,
  ORG_PERSON_KIND_LABELS_PL,
  SERVICE_FIRM_KIND_LABELS_PL,
  beneficialOwnerCrbrObligation,
  planKrsBoardImport,
  type BeneficialOwnerCrbrStatus,
  type GovernanceBodyKind,
  type OrgPersonAccessLevel,
  type OrgPersonKind,
  type ServiceFirmKind,
} from "@/domain/governance";
import { parseKrsFull } from "@/domain/mainstream";
import type { KrsRepresentation } from "@/domain/legal-intelligence";
import {
  GovernanceError,
  assertGovernanceKind,
  audit,
  dateOrNull,
  ensureProfile,
  inTransaction,
  orgKind,
  today,
  upsertObligation,
} from "./service";

/**
 * SALDO MODEL LUDZI W ORGANIZACJI (COMPANY + FOUNDATION) — domknięcie
 * governance z migracji 0038/0063:
 *  - import składu zarządu z odpisu KRS do governance_members
 *    (source='krs') — rekordy ręczne/uchwałowe nigdy nie są
 *    nadpisywane; prokurenci z odpisu trafiają do organization_people;
 *  - rejestr beneficjentów rzeczywistych z obowiązkiem CRBR
 *    (termin ustawowy 14 dni; zgłoszenie jest ręczne, SALDO prowadzi
 *    termin i status — nigdy nie udaje złożenia);
 *  - podmioty obsługi (kancelaria podatkowa, biuro rachunkowe…);
 *  - osoby współpracujące spoza organów z opisowym poziomem dostępu
 *    (poziom NIE jest uprawnieniem systemowym — dostęp daje tylko
 *    membership z rolą);
 *  - widok zbiorczy wszystkich ludzi organizacji w jednej liście.
 */

type Row = Record<string, unknown>;

const normalizeName = (name: string): string =>
  name.trim().toLocaleLowerCase("pl-PL").replace(/\s+/g, " ");

function assertBps(value: number | null, label: string): void {
  if (value !== null && (!Number.isInteger(value) || value < 0 || value > 10000)) {
    throw new GovernanceError(400, `${label} musi być liczbą całkowitą 0–10000 (bps).`);
  }
}

/* ------------------------- (a) import KRS --------------------------- */

export interface KrsBoardImportResult {
  bodyId: string;
  bodyKind: GovernanceBodyKind;
  bodyName: string;
  inserted: number;
  roleUpdated: number;
  ended: number;
  skippedManual: readonly string[];
  skippedExtract: readonly string[];
  prokurenciInserted: number;
  prokurenciSkippedManual: number;
  namesMaskedBySource: boolean;
  extractDate: string | null;
}

async function applyKrsRepresentation(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  govKind: "company" | "ngo",
  representation: KrsRepresentation,
  krsNumber: string | null,
): Promise<KrsBoardImportResult> {
  await ensureProfile(client, organizationId, actorUserId);
  const bodyKind: GovernanceBodyKind =
    govKind === "company" ? "board" : "foundation_board";
  const bodyName =
    representation.bodyName?.trim() ||
    GOVERNANCE_BODY_LABELS_PL[bodyKind];
  const body = await client.query(
    `insert into governance_bodies (organization_id, kind, name, created_by)
     values ($1,$2,$3,$4)
     on conflict (organization_id, kind, name) do update set updated_at = now()
     returning id`,
    [organizationId, bodyKind, bodyName, actorUserId],
  );
  const bodyId = (body.rows[0] as Row).id as string;

  const existing = await client.query(
    `select id, person_name, role, source, status, term_start
       from governance_members
      where organization_id = $1 and body_id = $2`,
    [organizationId, bodyId],
  );
  const plan = planKrsBoardImport(
    representation.members,
    (existing.rows as Row[]).map((row) => ({
      id: row.id as string,
      personName: row.person_name as string,
      role: row.role as string,
      source: row.source as string,
      status: row.status as string,
      termStart: dateOrNull(row.term_start) as string,
    })),
  );
  const termStart = representation.extractDate ?? today();
  for (const entry of plan.insert) {
    await client.query(
      `insert into governance_members
         (organization_id, body_id, person_name, role, term_start, source, created_by)
       values ($1,$2,$3,$4,$5::date,'krs',$6)`,
      [organizationId, bodyId, entry.personName, entry.role, termStart, actorUserId],
    );
  }
  for (const entry of plan.updateRole) {
    await client.query(
      `update governance_members set role = $3, updated_at = now()
        where id = $1 and organization_id = $2 and source = 'krs'`,
      [entry.id, organizationId, entry.role],
    );
  }
  for (const entry of plan.end) {
    const endDate =
      termStart >= (entry.termStart ?? "") ? termStart : (entry.termStart as string);
    await client.query(
      `update governance_members
          set status = 'ended', term_end = $3::date, updated_at = now()
        where id = $1 and organization_id = $2 and source = 'krs'`,
      [entry.id, organizationId, endDate],
    );
  }

  // Prokurenci z odpisu → osoby współpracujące (kind='prokurent',
  // source='registry'); rekordy ręczne o tym samym nazwisku wygrywają.
  let prokurenciInserted = 0;
  let prokurenciSkippedManual = 0;
  const people = await client.query(
    `select person_name, source from organization_people
      where organization_id = $1 and kind = 'prokurent' and status = 'active'`,
    [organizationId],
  );
  const knownProkurenci = new Map<string, string>(
    (people.rows as Row[]).map((row) => [
      normalizeName(row.person_name as string),
      row.source as string,
    ]),
  );
  for (const prokurent of representation.prokurenci) {
    if (prokurent.suspended) continue;
    const name = prokurent.name.trim();
    if (!name) continue;
    const known = knownProkurenci.get(normalizeName(name));
    if (known) {
      if (known !== "registry") prokurenciSkippedManual += 1;
      continue;
    }
    await client.query(
      `insert into organization_people
         (organization_id, person_name, kind, access_level, valid_from,
          source, registry_ref, notes, created_by)
       values ($1,$2,'prokurent','none',$3::date,'registry',$4,$5,$6)`,
      [
        organizationId, name, representation.extractDate, krsNumber,
        prokurent.role ? `Rodzaj prokury wg KRS: ${prokurent.role}` : null,
        actorUserId,
      ],
    );
    prokurenciInserted += 1;
  }

  await audit(client, organizationId, actorUserId,
    "governance.krs_board_imported", bodyId, {
      inserted: String(plan.insert.length),
      ended: String(plan.end.length),
      bodyKind,
    });
  return {
    bodyId,
    bodyKind,
    bodyName,
    inserted: plan.insert.length,
    roleUpdated: plan.updateRole.length,
    ended: plan.end.length,
    skippedManual: plan.skippedManual,
    skippedExtract: plan.skippedExtract,
    prokurenciInserted,
    prokurenciSkippedManual,
    namesMaskedBySource: representation.namesMaskedBySource,
    extractDate: representation.extractDate,
  };
}

/**
 * Import zarządu z surowego odpisu KRS (payload API MSiG/KRS).
 * Odpis bez potwierdzonego podmiotu = błąd, nic nie jest tworzone.
 */
export async function importBoardFromKrsExtract(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    payload: unknown; register?: "P" | "S";
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  const govKind = assertGovernanceKind(kind);
  const full = parseKrsFull(input.payload, input.register);
  if (!full.found || !full.representation.found) {
    throw new GovernanceError(
      422, "Odpis KRS nie potwierdza podmiotu — import zarządu przerwany, nic nie zapisano.");
  }
  const root = (input.payload ?? {}) as Row;
  const odpis = (root.odpis ?? {}) as Row;
  const naglowek = (odpis.naglowekA ?? {}) as Row;
  const krsNumber =
    typeof naglowek.numerKRS === "string" ? naglowek.numerKRS : null;
  return inTransaction(pool, (client) =>
    applyKrsRepresentation(
      client, input.organizationId, input.actorUserId, govKind,
      full.representation, krsNumber,
    ));
}

/**
 * Import zarządu z najnowszego snapshotu reprezentacji
 * (representation_snapshots, zapisuje go moduł IDENTITY/mainstream).
 */
export async function importBoardFromLatestSnapshot(
  pool: Pool,
  input: { organizationId: string; actorUserId: string },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  const govKind = assertGovernanceKind(kind);
  const { rows } = await pool.query(
    `select krs_number, entity_name, legal_form, body_name,
            representation_method, members, prokurenci, extract_date
       from representation_snapshots
      where organization_id = $1 and source = 'krs'
      order by fetched_at desc limit 1`,
    [input.organizationId],
  );
  const snap = rows[0] as Row | undefined;
  if (!snap) {
    throw new GovernanceError(
      404, "Brak snapshotu reprezentacji z KRS — najpierw pobierz odpis w module IDENTITY.");
  }
  const asMembers = (value: unknown) =>
    (Array.isArray(value) ? value : []).map((item) => {
      const rec = (item ?? {}) as Row;
      return {
        name: String(rec.name ?? ""),
        role: (rec.role as string | null) ?? null,
        suspended: rec.suspended === true,
      };
    });
  const members = asMembers(snap.members);
  const prokurenci = asMembers(snap.prokurenci);
  const representation: KrsRepresentation = {
    found: true,
    entityName: (snap.entity_name as string | null) ?? null,
    legalForm: (snap.legal_form as string | null) ?? null,
    nip: null,
    regon: null,
    bodyName: (snap.body_name as string | null) ?? null,
    representationMethod: (snap.representation_method as string | null) ?? null,
    members,
    prokurenci,
    extractDate: dateOrNull(snap.extract_date),
    lastEntryDate: null,
    namesMaskedBySource: [...members, ...prokurenci].some((m) =>
      m.name.includes("*")),
  };
  return inTransaction(pool, (client) =>
    applyKrsRepresentation(
      client, input.organizationId, input.actorUserId, govKind,
      representation, (snap.krs_number as string | null) ?? null,
    ));
}

/* -------------------- (b) beneficjenci rzeczywiści ------------------- */

function mapBeneficialOwner(row: Row) {
  return {
    id: row.id as string,
    personName: row.person_name as string,
    controlBasis: row.control_basis as string,
    shareBps: row.share_bps === null ? null : Number(row.share_bps),
    votingBps: row.voting_bps === null ? null : Number(row.voting_bps),
    source: row.source as string,
    validFrom: dateOrNull(row.valid_from) as string,
    validTo: dateOrNull(row.valid_to),
    status: row.status as string,
    crbrStatus: row.crbr_status as BeneficialOwnerCrbrStatus,
    crbrStatusLabelPl:
      BENEFICIAL_OWNER_CRBR_LABELS_PL[row.crbr_status as BeneficialOwnerCrbrStatus],
    crbrFiledAt: row.crbr_filed_at
      ? new Date(row.crbr_filed_at as string | Date).toISOString() : null,
    notes: (row.notes as string | null) ?? null,
  };
}

export async function listBeneficialOwners(pool: Pool, organizationId: string) {
  const { kind } = await orgKind(pool, organizationId);
  assertGovernanceKind(kind);
  const { rows } = await pool.query(
    `select * from beneficial_owners where organization_id = $1
      order by status, valid_from`,
    [organizationId]);
  return (rows as Row[]).map(mapBeneficialOwner);
}

/** Refresh (or close) the CRBR obligation tied to one owner record. */
async function syncCrbrObligation(
  client: PoolClient,
  organizationId: string,
  actorUserId: string,
  owner: Row,
): Promise<void> {
  const draft = beneficialOwnerCrbrObligation(
    owner.id as string,
    owner.person_name as string,
    dateOrNull(owner.valid_from) as string,
  );
  if (owner.status === "active" && owner.crbr_status !== "filed") {
    await upsertObligation(client, organizationId, actorUserId, draft, null);
    return;
  }
  // Zakończony rekord albo zgłoszenie CRBR wykonane: zamknij termin.
  await client.query(
    `update governance_obligations set status = 'done',
       completed_at = now(), completed_by = $3, updated_at = now(),
       completion_note = $4
     where organization_id = $1 and dedupe_key = $2 and status = 'open'`,
    [
      organizationId, draft.dedupeKey, actorUserId,
      owner.crbr_status === "filed"
        ? "Beneficjent oznaczony jako zgłoszony do CRBR przez użytkownika."
        : "Rekord beneficjenta zakończony.",
    ],
  );
}

export async function addBeneficialOwner(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    personName: string; controlBasis: string;
    shareBps: number | null; votingBps: number | null;
    source: string; validFrom: string;
    crbrStatus: string; notes: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (!input.personName.trim() || !input.controlBasis.trim()) {
    throw new GovernanceError(400, "Podaj beneficjenta i podstawę kontroli.");
  }
  if (!["manual", "registry"].includes(input.source)) {
    throw new GovernanceError(400, "Nieznane źródło beneficjenta.");
  }
  if (!["unknown", "pending", "filed"].includes(input.crbrStatus)) {
    throw new GovernanceError(400, "Nieznany status CRBR.");
  }
  assertBps(input.shareBps, "Udział (share_bps)");
  assertBps(input.votingBps, "Głosy (voting_bps)");
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    const { rows } = await client.query(
      `insert into beneficial_owners
         (organization_id, person_name, control_basis, share_bps, voting_bps,
          source, valid_from, crbr_status, crbr_filed_at, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11) returning *`,
      [
        input.organizationId, input.personName.trim(), input.controlBasis.trim(),
        input.shareBps, input.votingBps, input.source, input.validFrom,
        input.crbrStatus,
        input.crbrStatus === "filed" ? new Date().toISOString() : null,
        input.notes, input.actorUserId,
      ],
    );
    const row = rows[0] as Row;
    await syncCrbrObligation(client, input.organizationId, input.actorUserId, row);
    await audit(client, input.organizationId, input.actorUserId,
      "governance.beneficial_owner_added", row.id as string,
      { crbrStatus: input.crbrStatus });
    return mapBeneficialOwner(row);
  });
}

export async function updateBeneficialOwner(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; ownerId: string;
    personName?: string; controlBasis?: string;
    shareBps?: number | null; votingBps?: number | null;
    validFrom?: string; validTo?: string | null;
    status?: string; crbrStatus?: string;
    crbrFiledAt?: string | null; notes?: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (input.status && !["active", "ended"].includes(input.status)) {
    throw new GovernanceError(400, "Nieznany status beneficjenta.");
  }
  if (input.crbrStatus && !["unknown", "pending", "filed"].includes(input.crbrStatus)) {
    throw new GovernanceError(400, "Nieznany status CRBR.");
  }
  assertBps(input.shareBps ?? null, "Udział (share_bps)");
  assertBps(input.votingBps ?? null, "Głosy (voting_bps)");
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update beneficial_owners set
         person_name = coalesce($3, person_name),
         control_basis = coalesce($4, control_basis),
         share_bps = $5,
         voting_bps = $6,
         valid_from = coalesce($7::date, valid_from),
         valid_to = $8::date,
         status = coalesce($9, status),
         crbr_status = coalesce($10, crbr_status),
         crbr_filed_at = case
           when $10 = 'filed' then coalesce($11::timestamptz, crbr_filed_at, now())
           when $10 is not null then null
           else crbr_filed_at end,
         notes = $12,
         updated_at = now()
       where id = $1 and organization_id = $2 returning *`,
      [
        input.ownerId, input.organizationId,
        input.personName?.trim() || null,
        input.controlBasis?.trim() || null,
        input.shareBps ?? null, input.votingBps ?? null,
        input.validFrom ?? null, input.validTo ?? null,
        input.status ?? null, input.crbrStatus ?? null,
        input.crbrFiledAt ?? null, input.notes ?? null,
      ],
    );
    const row = rows[0] as Row | undefined;
    if (!row) throw new GovernanceError(404, "Beneficjent nie istnieje w tej organizacji.");
    await syncCrbrObligation(client, input.organizationId, input.actorUserId, row);
    await audit(client, input.organizationId, input.actorUserId,
      "governance.beneficial_owner_updated", input.ownerId,
      { crbrStatus: (row.crbr_status as string) });
    return mapBeneficialOwner(row);
  });
}

/* --------------------- (c) podmioty obsługi ------------------------- */

function mapServiceFirm(row: Row) {
  return {
    id: row.id as string,
    kind: row.kind as ServiceFirmKind,
    kindLabelPl: SERVICE_FIRM_KIND_LABELS_PL[row.kind as ServiceFirmKind],
    firmName: row.firm_name as string,
    firmNip: (row.firm_nip as string | null) ?? null,
    contactName: (row.contact_name as string | null) ?? null,
    contactEmail: (row.contact_email as string | null) ?? null,
    contactPhone: (row.contact_phone as string | null) ?? null,
    scope: (row.scope as string | null) ?? null,
    validFrom: dateOrNull(row.valid_from),
    validTo: dateOrNull(row.valid_to),
    status: row.status as string,
  };
}

export async function listServiceFirms(pool: Pool, organizationId: string) {
  const { kind } = await orgKind(pool, organizationId);
  assertGovernanceKind(kind);
  const { rows } = await pool.query(
    `select * from organization_service_firms where organization_id = $1
      order by status, kind, firm_name`,
    [organizationId]);
  return (rows as Row[]).map(mapServiceFirm);
}

export async function addServiceFirm(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    kind: string; firmName: string; firmNip: string | null;
    contactName: string | null; contactEmail: string | null;
    contactPhone: string | null; scope: string | null;
    validFrom: string | null; validTo: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (!(input.kind in SERVICE_FIRM_KIND_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany rodzaj podmiotu obsługi.");
  }
  if (!input.firmName.trim()) throw new GovernanceError(400, "Podaj nazwę podmiotu obsługi.");
  if (input.firmNip && !/^\d{10}$/.test(input.firmNip.replace(/[\s-]/g, ""))) {
    throw new GovernanceError(400, "NIP podmiotu obsługi musi mieć 10 cyfr.");
  }
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    const { rows } = await client.query(
      `insert into organization_service_firms
         (organization_id, kind, firm_name, firm_nip, contact_name,
          contact_email, contact_phone, scope, valid_from, valid_to, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11) returning *`,
      [
        input.organizationId, input.kind, input.firmName.trim(),
        input.firmNip ? input.firmNip.replace(/[\s-]/g, "") : null,
        input.contactName, input.contactEmail, input.contactPhone,
        input.scope, input.validFrom, input.validTo, input.actorUserId,
      ],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.service_firm_added", row.id as string, { kind: input.kind });
    return mapServiceFirm(row);
  });
}

export async function updateServiceFirm(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; firmId: string;
    firmName?: string; contactName?: string | null;
    contactEmail?: string | null; contactPhone?: string | null;
    scope?: string | null; validFrom?: string | null;
    validTo?: string | null; status?: string;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (input.status && !["active", "ended"].includes(input.status)) {
    throw new GovernanceError(400, "Nieznany status podmiotu obsługi.");
  }
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `update organization_service_firms set
         firm_name = coalesce($3, firm_name),
         contact_name = $4, contact_email = $5, contact_phone = $6,
         scope = $7, valid_from = $8::date, valid_to = $9::date,
         status = coalesce($10, status), updated_at = now()
       where id = $1 and organization_id = $2 returning *`,
      [
        input.firmId, input.organizationId,
        input.firmName?.trim() || null,
        input.contactName ?? null, input.contactEmail ?? null,
        input.contactPhone ?? null, input.scope ?? null,
        input.validFrom ?? null, input.validTo ?? null,
        input.status ?? null,
      ],
    );
    const row = rows[0] as Row | undefined;
    if (!row) throw new GovernanceError(404, "Podmiot obsługi nie istnieje w tej organizacji.");
    await audit(client, input.organizationId, input.actorUserId,
      "governance.service_firm_updated", input.firmId, {});
    return mapServiceFirm(row);
  });
}

/* ------------------ (d) osoby współpracujące ------------------------ */

function mapOrgPerson(row: Row) {
  const accessLevel = row.access_level as OrgPersonAccessLevel;
  return {
    id: row.id as string,
    personName: row.person_name as string,
    kind: row.kind as OrgPersonKind,
    kindLabelPl: ORG_PERSON_KIND_LABELS_PL[row.kind as OrgPersonKind],
    accessLevel,
    accessLevelLabelPl: ORG_PERSON_ACCESS_LABELS_PL[accessLevel],
    validFrom: dateOrNull(row.valid_from),
    validTo: dateOrNull(row.valid_to),
    source: row.source as string,
    registryRef: (row.registry_ref as string | null) ?? null,
    linkedUserId: (row.linked_user_id as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    status: row.status as string,
  };
}

export async function listOrgPeople(pool: Pool, organizationId: string) {
  const { kind } = await orgKind(pool, organizationId);
  assertGovernanceKind(kind);
  const { rows } = await pool.query(
    `select * from organization_people where organization_id = $1
      order by status, kind, person_name`,
    [organizationId]);
  return (rows as Row[]).map(mapOrgPerson);
}

async function assertLinkedUser(
  client: PoolClient,
  organizationId: string,
  linkedUserId: string | null,
): Promise<void> {
  if (!linkedUserId) return;
  const { rows } = await client.query(
    `select user_id from memberships
      where organization_id = $1 and user_id = $2`,
    [organizationId, linkedUserId],
  );
  if (!rows[0]) {
    throw new GovernanceError(
      422, "Powiązany użytkownik nie jest członkiem tej organizacji (najpierw dodaj konto przez członkostwo).");
  }
}

export async function addOrgPerson(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string;
    personName: string; kind: string; accessLevel: string;
    validFrom: string | null; validTo: string | null;
    source: string; registryRef: string | null;
    linkedUserId: string | null; notes: string | null;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (!(input.kind in ORG_PERSON_KIND_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany rodzaj osoby współpracującej.");
  }
  if (!(input.accessLevel in ORG_PERSON_ACCESS_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany poziom dostępu.");
  }
  if (!["manual", "registry"].includes(input.source)) {
    throw new GovernanceError(400, "Nieznane źródło osoby.");
  }
  if (!input.personName.trim()) throw new GovernanceError(400, "Podaj osobę.");
  return inTransaction(pool, async (client) => {
    await ensureProfile(client, input.organizationId, input.actorUserId);
    await assertLinkedUser(client, input.organizationId, input.linkedUserId);
    const { rows } = await client.query(
      `insert into organization_people
         (organization_id, person_name, kind, access_level, valid_from,
          valid_to, source, registry_ref, linked_user_id, notes, created_by)
       values ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,$11) returning *`,
      [
        input.organizationId, input.personName.trim(), input.kind,
        input.accessLevel, input.validFrom, input.validTo, input.source,
        input.registryRef, input.linkedUserId, input.notes, input.actorUserId,
      ],
    );
    const row = rows[0] as Row;
    await audit(client, input.organizationId, input.actorUserId,
      "governance.org_person_added", row.id as string,
      { kind: input.kind, accessLevel: input.accessLevel });
    return mapOrgPerson(row);
  });
}

export async function updateOrgPerson(
  pool: Pool,
  input: {
    organizationId: string; actorUserId: string; personId: string;
    personName?: string; accessLevel?: string;
    validFrom?: string | null; validTo?: string | null;
    linkedUserId?: string | null; notes?: string | null; status?: string;
  },
) {
  const { kind } = await orgKind(pool, input.organizationId);
  assertGovernanceKind(kind);
  if (input.accessLevel && !(input.accessLevel in ORG_PERSON_ACCESS_LABELS_PL)) {
    throw new GovernanceError(400, "Nieznany poziom dostępu.");
  }
  if (input.status && !["active", "ended"].includes(input.status)) {
    throw new GovernanceError(400, "Nieznany status osoby.");
  }
  return inTransaction(pool, async (client) => {
    await assertLinkedUser(client, input.organizationId, input.linkedUserId ?? null);
    const { rows } = await client.query(
      `update organization_people set
         person_name = coalesce($3, person_name),
         access_level = coalesce($4, access_level),
         valid_from = $5::date, valid_to = $6::date,
         linked_user_id = $7, notes = $8,
         status = coalesce($9, status), updated_at = now()
       where id = $1 and organization_id = $2 returning *`,
      [
        input.personId, input.organizationId,
        input.personName?.trim() || null, input.accessLevel ?? null,
        input.validFrom ?? null, input.validTo ?? null,
        input.linkedUserId ?? null, input.notes ?? null,
        input.status ?? null,
      ],
    );
    const row = rows[0] as Row | undefined;
    if (!row) throw new GovernanceError(404, "Osoba nie istnieje w tej organizacji.");
    await audit(client, input.organizationId, input.actorUserId,
      "governance.org_person_updated", input.personId, {});
    return mapOrgPerson(row);
  });
}

/* --------------------- (e) widok zbiorczy --------------------------- */

export type OrganizationPersonCategory =
  | "organ" | "shareholder" | "beneficial_owner"
  | "service_firm" | "collaborator" | "system_user";

export const ORGANIZATION_PERSON_CATEGORY_LABELS_PL:
  Record<OrganizationPersonCategory, string> = {
    organ: "Organ (zarząd, rada, zgromadzenie)",
    shareholder: "Wspólnik",
    beneficial_owner: "Beneficjent rzeczywisty (CRBR)",
    service_firm: "Podmiot obsługi",
    collaborator: "Osoba współpracująca",
    system_user: "Użytkownik systemu",
  };

export interface OrganizationPersonEntry {
  category: OrganizationPersonCategory;
  categoryLabelPl: string;
  name: string;
  roleLabel: string;
  detail: string | null;
  source: string;
  status: string;
  validFrom: string | null;
  validTo: string | null;
  accessLevel: OrgPersonAccessLevel | null;
  accessLevelLabelPl: string | null;
  recordId: string;
}

/**
 * Jedna lista wszystkich ludzi organizacji: członkowie organów,
 * wspólnicy, beneficjenci rzeczywiści, podmioty obsługi (z osobą
 * kontaktową), osoby współpracujące oraz użytkownicy systemu
 * (memberships). Tylko odczyt; źródła oznaczone przy każdym wpisie.
 */
export async function listOrganizationPeople(
  pool: Pool,
  organizationId: string,
) {
  const { kind, legalName } = await orgKind(pool, organizationId);
  const govKind = assertGovernanceKind(kind);
  const entries: OrganizationPersonEntry[] = [];
  const push = (
    entry: Omit<OrganizationPersonEntry, "categoryLabelPl">,
  ) => entries.push({
    ...entry,
    categoryLabelPl: ORGANIZATION_PERSON_CATEGORY_LABELS_PL[entry.category],
  });

  const [members, shareholders, owners, firms, people, users] =
    await Promise.all([
      pool.query(
        `select m.id, m.person_name, m.role, m.term_start, m.term_end,
                m.status, m.source, b.kind as body_kind, b.name as body_name
           from governance_members m
           join governance_bodies b on b.id = m.body_id
          where m.organization_id = $1`, [organizationId]),
      pool.query(
        `select id, name, shares_count, share_value_minor, votes_per_share,
                acquired_date, status
           from governance_shareholders where organization_id = $1`,
        [organizationId]),
      pool.query(
        `select * from beneficial_owners where organization_id = $1`,
        [organizationId]),
      pool.query(
        `select * from organization_service_firms where organization_id = $1`,
        [organizationId]),
      pool.query(
        `select * from organization_people where organization_id = $1`,
        [organizationId]),
      pool.query(
        `select u.id, u.email, u.display_name, m.role
           from memberships m join users u on u.id = m.user_id
          where m.organization_id = $1 order by m.role, u.display_name`,
        [organizationId]),
    ]);

  for (const row of members.rows as Row[]) {
    push({
      category: "organ",
      name: row.person_name as string,
      roleLabel: `${row.body_name} — ${row.role}`,
      detail: GOVERNANCE_BODY_LABELS_PL[row.body_kind as GovernanceBodyKind] ?? null,
      source: row.source as string,
      status: row.status as string,
      validFrom: dateOrNull(row.term_start),
      validTo: dateOrNull(row.term_end),
      accessLevel: null, accessLevelLabelPl: null,
      recordId: row.id as string,
    });
  }
  for (const row of shareholders.rows as Row[]) {
    const votes = Number(row.shares_count) * Number(row.votes_per_share);
    push({
      category: "shareholder",
      name: row.name as string,
      roleLabel: "Wspólnik",
      detail: `${Number(row.shares_count)} udziałów, ${votes} głosów`,
      source: "manual",
      status: row.status as string,
      validFrom: dateOrNull(row.acquired_date),
      validTo: null,
      accessLevel: null, accessLevelLabelPl: null,
      recordId: row.id as string,
    });
  }
  for (const row of owners.rows as Row[]) {
    const mapped = mapBeneficialOwner(row);
    push({
      category: "beneficial_owner",
      name: mapped.personName,
      roleLabel: `Beneficjent rzeczywisty — ${mapped.controlBasis}`,
      detail: [
        mapped.shareBps !== null ? `udział ${mapped.shareBps / 100}%` : null,
        mapped.votingBps !== null ? `głosy ${mapped.votingBps / 100}%` : null,
        mapped.crbrStatusLabelPl,
      ].filter(Boolean).join("; "),
      source: mapped.source,
      status: mapped.status,
      validFrom: mapped.validFrom,
      validTo: mapped.validTo,
      accessLevel: null, accessLevelLabelPl: null,
      recordId: mapped.id,
    });
  }
  for (const row of firms.rows as Row[]) {
    const firm = mapServiceFirm(row);
    push({
      category: "service_firm",
      name: firm.contactName ?? firm.firmName,
      roleLabel: firm.contactName
        ? `${firm.kindLabelPl}: ${firm.firmName} (osoba kontaktowa)`
        : firm.kindLabelPl,
      detail: [firm.firmNip ? `NIP ${firm.firmNip}` : null, firm.scope]
        .filter(Boolean).join("; ") || null,
      source: "manual",
      status: firm.status,
      validFrom: firm.validFrom,
      validTo: firm.validTo,
      accessLevel: null, accessLevelLabelPl: null,
      recordId: firm.id,
    });
  }
  for (const row of people.rows as Row[]) {
    const person = mapOrgPerson(row);
    push({
      category: "collaborator",
      name: person.personName,
      roleLabel: person.kindLabelPl,
      detail: person.notes,
      source: person.source,
      status: person.status,
      validFrom: person.validFrom,
      validTo: person.validTo,
      accessLevel: person.accessLevel,
      accessLevelLabelPl: person.accessLevelLabelPl,
      recordId: person.id,
    });
  }
  for (const row of users.rows as Row[]) {
    push({
      category: "system_user",
      name: row.display_name as string,
      roleLabel: `Użytkownik systemu — rola ${row.role}`,
      detail: row.email as string,
      source: "membership",
      status: "active",
      validFrom: null, validTo: null,
      accessLevel: null, accessLevelLabelPl: null,
      recordId: row.id as string,
    });
  }

  const counts = {} as Record<OrganizationPersonCategory, number>;
  for (const entry of entries) {
    counts[entry.category] = (counts[entry.category] ?? 0) + 1;
  }
  return {
    profileKind: govKind === "company" ? "COMPANY" : "FOUNDATION",
    legalName,
    counts,
    total: entries.length,
    entries,
    notePl: "Poziom dostępu osób współpracujących jest opisowy (podgląd/wprowadzanie/akceptacja) i nie nadaje uprawnień systemowych — dostęp do SALDO wynika wyłącznie z członkostwa (membership) i roli. Zgłoszenia do KRS/CRBR są ręczne; SALDO prowadzi rejestry i terminy.",
  };
}
