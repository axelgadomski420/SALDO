import type { Pool, PoolClient } from "pg";
import {
  SEED_MEMORY,
  canTransitionProposal,
  detectConflicts,
  isForbiddenLearningScope,
  isStale,
  learningQualityScore,
  memoryDedupeHash,
  scanForSecrets,
  validateMemoryInput,
  type MemoryRecord,
  type MemoryRecordInput,
  type ProposalStage,
} from "../../domain/memory.ts";
import { appendAudit } from "../audit.ts";

/**
 * EXPERIENCE & MEMORY ENGINE service (Etap A, prompt 3.0).
 * Tenant-isolated records with provenance; seed decision registry is
 * written per organization on first use. Secrets are rejected before
 * write. Conflicts are reported, never silently merged. Learning
 * proposals move only through the gated stage cycle; forbidden
 * scopes cannot be approved or deployed.
 */

export class MemoryError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function todayWarsaw(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

interface Row {
  id: string;
  memory_type: string;
  classification: string;
  topic: string;
  content: string;
  source_type: string;
  source_reference: string;
  confidence: number;
  verification_status: string;
  importance: number;
  valid_from: string | null;
  valid_until: string | null;
  status: string;
  superseded_by: string | null;
  seed_key: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = `id, memory_type, classification, topic, content,
  source_type, source_reference, confidence, verification_status,
  importance, valid_from::text as valid_from,
  valid_until::text as valid_until, status, superseded_by, seed_key,
  created_at, updated_at`;

function toRecord(row: Row): MemoryRecord {
  return {
    id: row.id,
    memoryType: row.memory_type as MemoryRecord["memoryType"],
    classification: row.classification as MemoryRecord["classification"],
    topic: row.topic,
    content: row.content,
    sourceType: row.source_type,
    sourceReference: row.source_reference,
    confidence: row.confidence,
    verificationStatus:
      row.verification_status as MemoryRecord["verificationStatus"],
    importance: row.importance,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    status: row.status as MemoryRecord["status"],
    supersededBy: row.superseded_by,
    seedKey: row.seed_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function audit(
  client: PoolClient,
  organizationId: string,
  actor: string,
  action: string,
  subject: string,
  details: Record<string, string> = {},
): Promise<void> {
  await appendAudit(client, {
    organizationId,
    actor,
    action,
    subject,
    occurredAt: new Date().toISOString(),
    details,
  });
}

/** Write the seed decision registry once per organization. */
export async function ensureSeedMemory(
  pool: Pool,
  organizationId: string,
): Promise<void> {
  const existing = await pool.query(
    "select count(*)::int as n from memory_records where organization_id = $1 and seed_key is not null",
    [organizationId],
  );
  if (existing.rows[0].n > 0) return;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const ids = new Map<string, string>();
    for (const seed of SEED_MEMORY) {
      const { rows } = await client.query(
        `insert into memory_records
           (organization_id, memory_type, classification, topic, content,
            source_type, source_reference, confidence, verification_status,
            importance, valid_from, valid_until, status, dedupe_hash,
            seed_key)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         on conflict (organization_id, seed_key) where seed_key is not null
         do nothing
         returning id`,
        [
          organizationId,
          seed.memoryType,
          seed.classification,
          seed.topic,
          seed.content,
          seed.sourceType,
          seed.sourceReference,
          seed.confidence,
          seed.verificationStatus,
          seed.importance,
          seed.validFrom ?? null,
          seed.validUntil ?? null,
          seed.status ?? "active",
          memoryDedupeHash(seed),
          seed.seedKey,
        ],
      );
      if (rows[0]) ids.set(seed.seedKey, rows[0].id);
    }
    // Supersede chain: pricing v1 -> v2 -> v3 (current).
    for (const seed of SEED_MEMORY) {
      if (!seed.supersedesSeedKey) continue;
      const newId = ids.get(seed.seedKey);
      const oldId = ids.get(seed.supersedesSeedKey);
      if (newId && oldId) {
        await client.query(
          `update memory_records
              set status = 'superseded', superseded_by = $3,
                  updated_at = now()
            where id = $1 and organization_id = $2`,
          [oldId, organizationId, newId],
        );
      }
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function listMemory(
  pool: Pool,
  organizationId: string,
  query = "",
  memoryType = "",
) {
  await ensureSeedMemory(pool, organizationId);
  const params: unknown[] = [organizationId];
  let where = "organization_id = $1";
  if (memoryType) {
    params.push(memoryType);
    where += ` and memory_type = $${params.length}`;
  }
  if (query.trim()) {
    params.push(query.trim());
    const i = params.length;
    // Wyszukiwanie podciągiem (ilike). Gałąź FTS (to_tsvector/plainto)
    // usunięta przy porcie D1: D1 nie ma tsvector, a zachowanie ma być
    // identyczne na obu backendach (docs/D1_PORT.md).
    where += ` and (topic ilike '%' || $${i} || '%'
      or content ilike '%' || $${i} || '%')`;
  }
  const { rows } = await pool.query(
    `select ${COLUMNS} from memory_records where ${where}
      order by status = 'active' desc, importance desc, created_at desc
      limit 300`,
    params,
  );
  const records = (rows as Row[]).map(toRecord);
  const today = todayWarsaw();
  const { rows: proposalRows } = await pool.query(
    `select id, title, problem, cause, proposal, scope, stage,
            cycle_step, evidence, test_result, metrics, created_at,
            updated_at
       from learning_proposals where organization_id = $1
      order by created_at desc limit 100`,
    [organizationId],
  );
  const quality = await computeQuality(pool, organizationId, records);
  return {
    records,
    conflicts: detectConflicts(records, today),
    stale: records.filter((r) => isStale(r, today)).map((r) => r.id),
    unverified: records
      .filter((r) => r.status === "active" && r.verificationStatus === "unverified")
      .map((r) => r.id),
    currentDecisions: records.filter(
      (r) =>
        r.status === "active" &&
        (r.classification === "EXPLICIT_DECISION" ||
          r.classification === "REQUIREMENT"),
    ),
    proposals: proposalRows,
    quality,
    searchNotePl:
      "Wyszukiwanie dokładne i pełnotekstowe. Wyszukiwanie semantyczne wymaga zatwierdzonego providera embeddingów i nie jest udawane.",
  };
}

async function computeQuality(
  pool: Pool,
  organizationId: string,
  records: MemoryRecord[],
) {
  const today = todayWarsaw();
  const exp = await pool.query(
    `select count(*) filter (where outcome in ('confirmed','refuted','partial'))::int as evaluated,
            avg(effectiveness) filter (where effectiveness is not null) as mean_eff
       from agent_experiences where organization_id = $1`,
    [organizationId],
  );
  const repeated = await pool.query(
    `select count(*)::int as n from agent_experiences e
      where e.organization_id = $1 and e.outcome = 'refuted'
        and exists (select 1 from agent_experiences p
                     where p.organization_id = e.organization_id
                       and p.subject_key = e.subject_key
                       and p.outcome = 'refuted'
                       and p.created_at < e.created_at)`,
    [organizationId],
  ).catch(() => ({ rows: [{ n: 0 }] }));
  const proposals = await pool.query(
    `select count(*) filter (where stage = 'done')::int as done,
            count(*) filter (where stage = 'rollback')::int as rolled
       from learning_proposals where organization_id = $1`,
    [organizationId],
  );
  const active = records.filter((r) => r.status === "active");
  return learningQualityScore({
    evaluatedExperiences: exp.rows[0].evaluated ?? 0,
    meanEffectiveness:
      exp.rows[0].mean_eff == null ? null : Number(exp.rows[0].mean_eff),
    repeatedErrors: repeated.rows[0].n ?? 0,
    conflicts: detectConflicts(records, today).length,
    staleRecords: records.filter((r) => isStale(r, today)).length,
    unverifiedRecords: active.filter(
      (r) => r.verificationStatus === "unverified",
    ).length,
    totalRecords: active.length,
    reportedRegressions: 0,
    proposalsDone: proposals.rows[0].done ?? 0,
    proposalsRolledBack: proposals.rows[0].rolled ?? 0,
  });
}

export async function createMemory(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: Partial<MemoryRecordInput> & { supersedesId?: string },
) {
  const errors = validateMemoryInput(input);
  if (errors.length > 0) {
    throw new MemoryError(
      422,
      `Nieprawidłowy rekord pamięci: ${errors.join(", ")}.`,
    );
  }
  const secrets = scanForSecrets(
    `${input.topic}\n${input.content}\n${input.sourceReference}`,
  );
  if (secrets.length > 0) {
    throw new MemoryError(
      422,
      `Pamięć nie przechowuje sekretów (wykryto: ${secrets.join(", ")}). Usuń dane uwierzytelniające i zapisz sam wniosek.`,
    );
  }
  await ensureSeedMemory(pool, organizationId);
  const record = input as MemoryRecordInput;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into memory_records
         (organization_id, memory_type, classification, topic, content,
          source_type, source_reference, confidence, verification_status,
          importance, valid_from, valid_until, dedupe_hash, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       on conflict (organization_id, dedupe_hash) where status = 'active'
       do nothing
       returning ${COLUMNS}`,
      [
        organizationId,
        record.memoryType,
        record.classification,
        record.topic.trim(),
        record.content.trim(),
        record.sourceType,
        record.sourceReference,
        record.confidence,
        record.verificationStatus,
        record.importance,
        record.validFrom ?? null,
        record.validUntil ?? null,
        memoryDedupeHash(record),
        actorUserId,
      ],
    );
    if (!rows[0]) {
      await client.query("rollback");
      throw new MemoryError(
        409,
        "Identyczny aktywny rekord pamięci już istnieje (deduplikacja).",
      );
    }
    const created = toRecord(rows[0] as Row);
    if (input.supersedesId) {
      const upd = await client.query(
        `update memory_records
            set status = 'superseded', superseded_by = $3, updated_at = now()
          where id = $1 and organization_id = $2 and status = 'active'`,
        [input.supersedesId, organizationId, created.id],
      );
      if (upd.rowCount === 0) {
        await client.query("rollback");
        throw new MemoryError(
          404,
          "Nie znaleziono aktywnego rekordu do zastąpienia w tej organizacji.",
        );
      }
    }
    await audit(client, organizationId, actorUserId, "memory.created", created.id, {
      topic: created.topic,
      classification: created.classification,
    });
    await client.query("commit");
    return { record: created };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateMemory(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    id?: string;
    action?: string;
    updateAction?: string;
    content?: string;
    verificationStatus?: string;
  },
) {
  if (!input.id) throw new MemoryError(422, "Brak identyfikatora rekordu.");
  const updateAction = input.updateAction ?? input.action;
  const client = await pool.connect();
  try {
    await client.query("begin");
    let rows: Row[] = [];
    if (updateAction === "correct") {
      const content = (input.content ?? "").trim();
      if (!content) throw new MemoryError(422, "Brak poprawionej treści.");
      const secrets = scanForSecrets(content);
      if (secrets.length > 0) {
        throw new MemoryError(
          422,
          `Pamięć nie przechowuje sekretów (wykryto: ${secrets.join(", ")}).`,
        );
      }
      const res = await client.query(
        `update memory_records
            set content = $3, verification_status = 'unverified',
                updated_at = now()
          where id = $1 and organization_id = $2 and seed_key is null
          returning ${COLUMNS}`,
        [input.id, organizationId, content],
      );
      rows = res.rows as Row[];
    } else if (updateAction === "verify") {
      const status = ["verified", "unverified", "stale", "rejected"].includes(
        input.verificationStatus ?? "",
      )
        ? input.verificationStatus
        : null;
      if (!status) throw new MemoryError(422, "Nieprawidłowy status weryfikacji.");
      const res = await client.query(
        `update memory_records
            set verification_status = $3, updated_at = now()
          where id = $1 and organization_id = $2 and seed_key is null
          returning ${COLUMNS}`,
        [input.id, organizationId, status],
      );
      rows = res.rows as Row[];
    } else if (updateAction === "archive" || updateAction === "expire") {
      const res = await client.query(
        `update memory_records
            set status = $3, updated_at = now()
          where id = $1 and organization_id = $2 and seed_key is null
          returning ${COLUMNS}`,
        [
          input.id,
          organizationId,
          updateAction === "archive" ? "archived" : "expired",
        ],
      );
      rows = res.rows as Row[];
    } else if (updateAction === "delete") {
      // Retention: user records may be deleted; seed decision history
      // is never deleted, only superseded.
      const res = await client.query(
        `delete from memory_records
          where id = $1 and organization_id = $2 and seed_key is null
          returning ${COLUMNS}`,
        [input.id, organizationId],
      );
      rows = res.rows as Row[];
    } else {
      throw new MemoryError(400, "Nieznana akcja pamięci.");
    }
    if (!rows[0]) {
      await client.query("rollback");
      throw new MemoryError(
        404,
        "Nie znaleziono rekordu w tej organizacji albo jest to rekord rejestru decyzji (historia nie jest kasowana).",
      );
    }
    await audit(
      client,
      organizationId,
      actorUserId,
      `memory.${updateAction}`,
      input.id,
    );
    await client.query("commit");
    return { record: toRecord(rows[0]) };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createProposal(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: {
    title?: string;
    problem?: string;
    cause?: string;
    proposal?: string;
    scope?: string;
    evidence?: string;
  },
) {
  const title = (input.title ?? "").trim();
  const problem = (input.problem ?? "").trim();
  const proposal = (input.proposal ?? "").trim();
  if (!title || !problem || !proposal) {
    throw new MemoryError(
      422,
      "Propozycja uczenia wymaga tytułu, problemu i propozycji rozwiązania.",
    );
  }
  const secrets = scanForSecrets(`${title}\n${problem}\n${proposal}`);
  if (secrets.length > 0) {
    throw new MemoryError(
      422,
      `Propozycja nie może zawierać sekretów (wykryto: ${secrets.join(", ")}).`,
    );
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into learning_proposals
         (organization_id, title, problem, cause, proposal, scope,
          evidence, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       returning id, title, problem, cause, proposal, scope, stage,
                 cycle_step, evidence, test_result, metrics, created_at,
                 updated_at`,
      [
        organizationId,
        title,
        problem,
        (input.cause ?? "").trim(),
        proposal,
        (input.scope ?? "process").trim() || "process",
        (input.evidence ?? "").trim(),
        actorUserId,
      ],
    );
    await audit(
      client,
      organizationId,
      actorUserId,
      "learning.proposal_created",
      rows[0].id,
      { scope: rows[0].scope },
    );
    await client.query("commit");
    return { proposal: rows[0] };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function transitionProposal(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: { id?: string; stage?: string; testResult?: string },
) {
  if (!input.id || !input.stage) {
    throw new MemoryError(422, "Brak propozycji albo etapu docelowego.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select id, scope, stage from learning_proposals
        where id = $1 and organization_id = $2 for update`,
      [input.id, organizationId],
    );
    if (!rows[0]) {
      await client.query("rollback");
      throw new MemoryError(404, "Nie znaleziono propozycji w tej organizacji.");
    }
    const from = rows[0].stage as ProposalStage;
    const to = input.stage as ProposalStage;
    if (!canTransitionProposal(from, to)) {
      await client.query("rollback");
      throw new MemoryError(
        422,
        `Niedozwolone przejście etapu uczenia: ${from} → ${to}. Obowiązuje cykl PROPOSE→REVIEW→TEST→APPROVE→DEPLOY→MONITOR→ROLLBACK.`,
      );
    }
    if (
      isForbiddenLearningScope(rows[0].scope) &&
      (to === "approve" || to === "deploy")
    ) {
      await client.query("rollback");
      throw new MemoryError(
        422,
        "Zakres chroniony: uczenie nie zmienia zabezpieczeń, uprawnień, reguł podatkowych, cen ani dostawców bez kontroli właściciela poza tym cyklem.",
      );
    }
    if (to === "approve" && !(input.testResult ?? "").trim()) {
      // Approval requires recorded test evidence (TEST before APPROVE).
      const existing = await client.query(
        "select test_result from learning_proposals where id = $1",
        [input.id],
      );
      if (!existing.rows[0]?.test_result?.trim()) {
        await client.query("rollback");
        throw new MemoryError(
          422,
          "Zatwierdzenie wymaga zapisanego wyniku testu (etap TEST przed APPROVE).",
        );
      }
    }
    const cycleStep =
      to === "test"
        ? "TEST"
        : to === "approve"
          ? "APPROVE"
          : to === "deploy"
            ? "DEPLOY"
            : to === "monitor"
              ? "EVALUATE"
              : to === "done"
                ? "REMEMBER"
                : to === "review"
                  ? "VERIFY"
                  : "PROPOSE";
    const res = await client.query(
      `update learning_proposals
          set stage = $3, cycle_step = $4,
              test_result = case when $5 <> '' then $5 else test_result end,
              decided_by = case when $3 in ('approve','rejected')
                                then $6::uuid else decided_by end,
              decided_at = case when $3 in ('approve','rejected')
                                then now() else decided_at end,
              updated_at = now()
        where id = $1 and organization_id = $2
        returning id, title, problem, cause, proposal, scope, stage,
                  cycle_step, evidence, test_result, metrics, created_at,
                  updated_at`,
      [
        input.id,
        organizationId,
        to,
        cycleStep,
        (input.testResult ?? "").trim(),
        actorUserId,
      ],
    );
    await audit(
      client,
      organizationId,
      actorUserId,
      "learning.proposal_transition",
      input.id,
      { from, to },
    );
    await client.query("commit");
    return { proposal: res.rows[0] };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
