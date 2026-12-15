import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import {
  buildBrainProposal,
  classifyCoreDiagnostics,
  coreBrainTemplate,
  isBrainTaskTerminal,
  mapBrainTaskStatus,
  scrubBrainText,
  type CoreBrainTaskStatus,
  type CoreDiagnostics,
} from "@/domain/coreBrain";
import { appendAudit } from "@/server/audit";
import {
  CoreBrainError,
  coreBrainConfig,
  coreCreateTask,
  coreForecastAccuracy,
  coreGetTask,
  coreHealth,
  coreProbeDeployment,
  coreSendFeedback,
  type ForecastAccuracy,
} from "@/server/coreBrain/client";

/**
 * Serwis integracji CORE BRAIN (migracja 0056, docs/CORE_BRAIN_INTEGRATION.md).
 *
 * Zasady warstwy:
 *  - bez konfiguracji (SALDO_CORE_URL / SALDO_CORE_API_KEY) każdy
 *    odczyt zwraca jawny status core_not_configured, a próba wysyłki
 *    kończy się odmową 409 — SALDO działa wtedy w pełni samodzielnie;
 *  - kill switch organizacji (core_brain_links.enabled=false) odcina
 *    wysyłkę i odświeżanie bez wpływu na resztę SALDO;
 *  - wynik zadania mózgu staje się PROPOZYCJĄ w kolejce akceptacji
 *    (core_brain_proposals, widoczna też w Centrum dowodzenia) —
 *    mózg niczego w SALDO nie wykonuje;
 *  - decyzja człowieka (zatwierdź / odrzuć) wraca do CORE jako
 *    feedback; błąd wysyłki feedbacku nie cofa decyzji — status
 *    feedbacku jest jawny i ponawialny;
 *  - błąd CORE przy odświeżaniu nie zmienia statusów księgowych ani
 *    spraw: zadanie zostaje w poprzednim stanie z zapisanym błędem.
 */

export class CoreBrainServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LinkRow {
  organization_id: string;
  core_organization_id: string | null;
  enabled: boolean;
  linked_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface TaskRow {
  id: string;
  organization_id: string;
  case_id: string | null;
  core_task_id: string;
  template_key: string;
  goal: string;
  status: CoreBrainTaskStatus;
  mission_status: string | null;
  verification_status: string | null;
  findings: unknown[];
  forecast: Record<string, unknown> | null;
  error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ProposalRow {
  id: string;
  organization_id: string;
  brain_task_id: string;
  title: string;
  detail: string;
  findings: unknown[];
  status: string;
  decided_by: string | null;
  decided_at: Date | string | null;
  created_task_id: string | null;
  feedback_status: string;
  feedback_outcome: string | null;
  feedback_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const iso = (v: Date | string | null): string | null =>
  v === null ? null : v instanceof Date ? v.toISOString() : String(v);

async function linkRow(pool: Pool, organizationId: string): Promise<LinkRow | null> {
  const { rows } = await pool.query(
    `select * from core_brain_links where organization_id = $1`,
    [organizationId],
  );
  return (rows[0] as LinkRow | undefined) ?? null;
}

function assertConfiguredAndEnabled(
  config: ReturnType<typeof coreBrainConfig>,
  link: LinkRow | null,
): void {
  if (!config.configured) {
    throw new CoreBrainServiceError(
      409,
      config.urlProblem ??
        "CORE nie jest skonfigurowany — ustaw SALDO_CORE_URL i SALDO_CORE_API_KEY. SALDO działa samodzielnie.",
    );
  }
  if (!link) {
    throw new CoreBrainServiceError(
      409,
      "Organizacja nie jest połączona z mózgiem CORE — najpierw wykonaj połączenie (link).",
    );
  }
  if (!link.enabled) {
    throw new CoreBrainServiceError(
      409,
      "Integracja z mózgiem CORE jest wyłączona dla tej organizacji (kill switch).",
    );
  }
}

/* ------------------------------- status ------------------------------- */

export async function getCoreBrainStatus(pool: Pool, organizationId: string) {
  const config = coreBrainConfig();
  const link = await linkRow(pool, organizationId);
  // Diagnostyka żywego wdrożenia NAJPIERW: jej wywołania (healthz,
  // readyz, sonda klucza) zapisują się w core_brain_calls, więc
  // statystyki i ostatnie wywołania poniżej obejmują także bieżącą
  // sondę — panel nie pokazuje zer przy żywym połączeniu. healthz
  // i readyz nie wymagają klucza, więc diagnostyka działa też przy
  // samym SALDO_CORE_URL i odróżnia „CORE żyje, brak klucza
  // aplikacji SALDO” od „CORE nieosiągalne”.
  let diagnostics: CoreDiagnostics = classifyCoreDiagnostics({
    url: config.url,
    urlProblem: config.urlProblem,
    keyPresent: config.keyPresent,
    healthz: null,
    readyz: null,
    probeHttpStatus: null,
  });
  let health: { reachable: boolean; status: string | null; version: string | null; error: string | null } = {
    reachable: false,
    status: null,
    version: null,
    error: null,
  };
  if (config.url && !config.urlProblem) {
    const probe = await coreProbeDeployment({ pool, organizationId });
    diagnostics = classifyCoreDiagnostics({
      url: config.url,
      urlProblem: config.urlProblem,
      keyPresent: config.keyPresent,
      healthz: probe.healthz,
      readyz: probe.readyz,
      probeHttpStatus: probe.probeHttpStatus,
    });
    health = probe.healthz.ok
      ? {
          reachable: true,
          status: probe.healthz.status,
          version: probe.healthz.version,
          error: null,
        }
      : {
          reachable: false,
          status: null,
          version: null,
          error: probe.healthz.error,
        };
  }
  const { rows: taskCounts } = await pool.query(
    `select status, count(*)::int as n from core_brain_tasks
      where organization_id = $1 group by status`,
    [organizationId],
  );
  const { rows: proposalCounts } = await pool.query(
    `select count(*)::int as n from core_brain_proposals
      where organization_id = $1 and status = 'awaiting_approval'`,
    [organizationId],
  );
  const { rows: calls } = await pool.query(
    `select operation, http_status, error_code, latency_ms, created_at
       from core_brain_calls where organization_id = $1
      order by created_at desc limit 10`,
    [organizationId],
  );
  const { rows: statRows } = await pool.query(
    `select operation,
            count(*)::int as total,
            count(*) filter (where error_code is not null)::int as errors,
            percentile_cont(0.5) within group (order by latency_ms) as p50,
            percentile_cont(0.95) within group (order by latency_ms) as p95,
            max(latency_ms)::int as max_ms
       from core_brain_calls
      where organization_id = $1 and created_at > now() - interval '30 days'
      group by operation order by operation`,
    [organizationId],
  );
  const { rows: errorRows } = await pool.query(
    `select error_code, count(*)::int as n, max(created_at) as last_at
       from core_brain_calls
      where organization_id = $1 and error_code is not null
        and created_at > now() - interval '30 days'
      group by error_code order by n desc limit 5`,
    [organizationId],
  );
  const { rows: mismatchRows } = await pool.query(
    `select count(*)::int as n, max(created_at) as last_at
       from core_brain_calls
      where organization_id = $1 and error_code = 'contract_mismatch'
        and created_at > now() - interval '30 days'`,
    [organizationId],
  );
  let host: string | null = null;
  if (config.url) {
    try {
      host = new URL(config.url).host;
    } catch {
      host = null;
    }
  }
  return {
    configured: config.configured,
    configState: !config.url
      ? "core_not_configured"
      : config.urlProblem
        ? "core_url_invalid"
        : !config.keyPresent
          ? "core_key_missing"
          : "configured",
    urlProblem: config.urlProblem,
    coreHost: host,
    health,
    diagnostics,
    callStats: (() => {
      const byOperation = (
        statRows as {
          operation: string;
          total: number;
          errors: number;
          p50: number | null;
          p95: number | null;
          max_ms: number | null;
        }[]
      ).map((r) => ({
        operation: r.operation,
        total: r.total,
        errors: r.errors,
        errorRate: r.total > 0 ? Math.round((r.errors / r.total) * 1000) / 1000 : 0,
        p50Ms: r.p50 === null ? null : Math.round(r.p50),
        p95Ms: r.p95 === null ? null : Math.round(r.p95),
        maxMs: r.max_ms,
      }));
      const total = byOperation.reduce((acc, r) => acc + r.total, 0);
      const errors = byOperation.reduce((acc, r) => acc + r.errors, 0);
      const topErrors = (
        errorRows as { error_code: string; n: number; last_at: Date | string }[]
      ).map((r) => ({
        code: r.error_code,
        count: r.n,
        lastAt: iso(r.last_at),
      }));
      const mismatchRow = mismatchRows[0] as
        | { n: number; last_at: Date | string | null }
        | undefined;
      return {
        windowDays: 30,
        total,
        errors,
        errorRate: total > 0 ? Math.round((errors / total) * 1000) / 1000 : 0,
        byOperation,
        topErrors,
        contractMismatches: mismatchRow?.n ?? 0,
        lastContractMismatchAt: mismatchRow?.last_at
          ? iso(mismatchRow.last_at)
          : null,
      };
    })(),
    link: link
      ? {
          linked: true,
          coreOrganizationId: link.core_organization_id,
          coreOrganizationConfirmed: link.core_organization_id !== null,
          enabled: link.enabled,
          linkedAt: iso(link.created_at),
        }
      : { linked: false, coreOrganizationId: null, coreOrganizationConfirmed: false, enabled: false, linkedAt: null },
    tasksByStatus: Object.fromEntries(
      (taskCounts as { status: string; n: number }[]).map((r) => [r.status, r.n]),
    ) as Record<string, number>,
    proposalsAwaiting: (proposalCounts[0]?.n as number | undefined) ?? 0,
    recentCalls: (calls as Record<string, unknown>[]).map((c) => ({
      operation: c.operation as string,
      httpStatus: (c.http_status as number | null) ?? null,
      errorCode: (c.error_code as string | null) ?? null,
      latencyMs: c.latency_ms as number,
      at: iso(c.created_at as Date | string),
    })),
  };
}

/* ------------------------------- link / kill switch ------------------------------- */

export async function linkOrganization(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  const config = coreBrainConfig();
  if (!config.configured) {
    throw new CoreBrainServiceError(
      409,
      config.urlProblem ??
        "CORE nie jest skonfigurowany — ustaw SALDO_CORE_URL i SALDO_CORE_API_KEY, aby połączyć organizację.",
    );
  }
  // Żywotność przed zapisem mapowania: link do martwego mózgu nie powstaje.
  await coreHealth({ pool, organizationId });
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into core_brain_links (organization_id, linked_by)
       values ($1, $2)
       on conflict (organization_id) do update
         set updated_at = now()
       returning *`,
      [organizationId, userId],
    );
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "core_brain.linked",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: { coreOrganizationConfirmed: String(Boolean(rows[0]?.core_organization_id)) },
    });
    await client.query("commit");
    return { linked: true, coreOrganizationId: (rows[0] as LinkRow).core_organization_id };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function setCoreBrainEnabled(
  pool: Pool,
  organizationId: string,
  userId: string,
  enabled: boolean,
) {
  const link = await linkRow(pool, organizationId);
  if (!link) {
    throw new CoreBrainServiceError(404, "Organizacja nie jest połączona z mózgiem CORE.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update core_brain_links set enabled = $2, updated_at = now()
        where organization_id = $1`,
      [organizationId, enabled],
    );
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: enabled ? "core_brain.enabled" : "core_brain.disabled",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: {},
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { enabled };
}

/* ------------------------------- zadania mózgu ------------------------------- */

export async function sendCaseToBrain(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { caseId?: unknown; templateKey?: unknown },
) {
  const config = coreBrainConfig();
  const link = await linkRow(pool, organizationId);
  assertConfiguredAndEnabled(config, link);
  const caseId = typeof input.caseId === "string" ? input.caseId : "";
  if (!UUID.test(caseId)) {
    throw new CoreBrainServiceError(400, "Wybierz sprawę do wysłania do mózgu.");
  }
  const templateKey =
    typeof input.templateKey === "string" ? input.templateKey : "company-research";
  if (!coreBrainTemplate(templateKey)) {
    throw new CoreBrainServiceError(
      400,
      "Nieznany szablon zadania mózgu — dozwolone są wyłącznie szablony seedowane w CORE.",
    );
  }
  const { rows: caseRows } = await pool.query(
    `select id, number, title, category, institution, institution_kind, status
       from cases where organization_id = $1 and id = $2`,
    [organizationId, caseId],
  );
  const caseRow = caseRows[0] as Record<string, unknown> | undefined;
  if (!caseRow) throw new CoreBrainServiceError(404, "Sprawa nie istnieje w tej organizacji.");
  const { rows: active } = await pool.query(
    `select id from core_brain_tasks
      where organization_id = $1 and case_id = $2 and template_key = $3
        and status in ('submitted', 'running', 'blocked')`,
    [organizationId, caseId, templateKey],
  );
  if (active[0]) {
    throw new CoreBrainServiceError(
      409,
      "Dla tej sprawy trwa już zadanie mózgu o tym szablonie — poczekaj na wynik albo sprawdź jego status.",
    );
  }
  // Do mózgu wychodzi wyłącznie kontekst zadania: tytuł sprawy po
  // deterministycznym usunięciu identyfikatorów osób, kategoria,
  // rodzaj instytucji i numer sprawy (wewnętrzny identyfikator
  // SALDO). Bez PESEL/NIP/e-maili — scrub jest ostatnią bramą.
  const goal = scrubBrainText(
    `Sprawa ${String(caseRow.number)}: ${String(caseRow.title)}`,
  ).slice(0, 1000);
  const idempotencyKey = `saldo-${randomUUID()}`;
  const envelope = await coreCreateTask(
    { pool, organizationId },
    {
      templateKey,
      goal,
      title: goal.slice(0, 200),
      idempotencyKey,
      input: {
        data_class: "task_internal",
        subject_ref: String(caseRow.number),
        case_category: String(caseRow.category),
        institution_kind: (caseRow.institution_kind as string | null) ?? null,
      },
    },
  );
  const coreTaskId = String(envelope.data.id ?? "");
  if (!coreTaskId) {
    throw new CoreBrainServiceError(502, "CORE nie zwróciło identyfikatora zadania.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into core_brain_tasks
         (organization_id, case_id, core_task_id, template_key, goal,
          status, mission_status, verification_status, findings, forecast,
          idempotency_key, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12)
       returning *`,
      [
        organizationId,
        caseId,
        coreTaskId,
        templateKey,
        goal,
        mapBrainTaskStatus(envelope.data.status),
        envelope.data.status ?? null,
        envelope.provenance?.verification?.status ?? null,
        JSON.stringify(envelope.data.findings ?? []),
        envelope.data.forecast ? JSON.stringify(envelope.data.forecast) : null,
        idempotencyKey,
        userId,
      ],
    );
    if (link && !link.core_organization_id && envelope.provenance?.organization_id) {
      await client.query(
        `update core_brain_links set core_organization_id = $2, updated_at = now()
          where organization_id = $1`,
        [organizationId, envelope.provenance.organization_id],
      );
    }
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "core_brain.task_sent",
      subject: rows[0].id as string,
      occurredAt: new Date().toISOString(),
      details: { templateKey, caseId },
    });
    await client.query("commit");
    return taskDto(rows[0] as TaskRow);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function taskDto(row: TaskRow) {
  return {
    id: row.id,
    caseId: row.case_id,
    coreTaskId: row.core_task_id,
    templateKey: row.template_key,
    goal: row.goal,
    status: row.status,
    missionStatus: row.mission_status,
    verificationStatus: row.verification_status,
    findings: row.findings ?? [],
    forecast: row.forecast,
    error: row.error,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function proposalDto(row: ProposalRow) {
  return {
    id: row.id,
    brainTaskId: row.brain_task_id,
    title: row.title,
    detail: row.detail,
    findings: row.findings ?? [],
    status: row.status,
    decidedBy: row.decided_by,
    decidedAt: iso(row.decided_at),
    createdTaskId: row.created_task_id,
    feedbackStatus: row.feedback_status,
    feedbackOutcome: row.feedback_outcome,
    feedbackError: row.feedback_error,
    createdAt: iso(row.created_at),
  };
}

export async function listBrainData(pool: Pool, organizationId: string) {
  const { rows: tasks } = await pool.query(
    `select t.*, c.number as case_number
       from core_brain_tasks t
       left join cases c on c.id = t.case_id
      where t.organization_id = $1
      order by t.created_at desc limit 100`,
    [organizationId],
  );
  const { rows: proposals } = await pool.query(
    `select * from core_brain_proposals
      where organization_id = $1 order by created_at desc limit 100`,
    [organizationId],
  );
  const { rows: cases } = await pool.query(
    `select id, number, title, category, status from cases
      where organization_id = $1 and status not in ('completed', 'rejected')
      order by updated_at desc limit 100`,
    [organizationId],
  );
  return {
    tasks: (tasks as (TaskRow & { case_number: string | null })[]).map((t) => ({
      ...taskDto(t),
      caseNumber: t.case_number,
    })),
    proposals: (proposals as ProposalRow[]).map(proposalDto),
    openCases: cases as Record<string, unknown>[],
  };
}

/**
 * Odświeżenie statusów zadań z CORE. Błąd CORE przy pojedynczym
 * zadaniu zapisuje błąd na wierszu i NIE przerywa reszty; ukończone
 * zadanie tworzy propozycję do kolejki akceptacji (dokładnie raz —
 * unique na brain_task_id).
 */
export async function refreshBrainTasks(pool: Pool, organizationId: string) {
  const config = coreBrainConfig();
  const link = await linkRow(pool, organizationId);
  assertConfiguredAndEnabled(config, link);
  const { rows } = await pool.query(
    `select * from core_brain_tasks
      where organization_id = $1 and status in ('submitted', 'running', 'blocked')
      order by created_at asc limit 50`,
    [organizationId],
  );
  let updated = 0;
  let proposalsCreated = 0;
  let errors = 0;
  for (const row of rows as TaskRow[]) {
    try {
      const envelope = await coreGetTask({ pool, organizationId }, row.core_task_id);
      const missionStatus =
        (envelope.data.mission?.status as string | undefined) ??
        envelope.data.status ??
        null;
      const status = mapBrainTaskStatus(missionStatus);
      const findings = (envelope.data.findings ?? []) as Record<string, unknown>[];
      const verificationStatus =
        envelope.provenance?.verification?.status ?? row.verification_status;
      await pool.query(
        `update core_brain_tasks
            set status = $2, mission_status = $3, verification_status = $4,
                findings = $5::jsonb, forecast = $6::jsonb, error = null,
                updated_at = now()
          where organization_id = $1 and id = $7`,
        [
          organizationId,
          status,
          missionStatus,
          verificationStatus,
          JSON.stringify(findings),
          envelope.data.forecast ? JSON.stringify(envelope.data.forecast) : row.forecast ? JSON.stringify(row.forecast) : null,
          row.id,
        ],
      );
      updated += 1;
      if (status === "completed") {
        const proposal = buildBrainProposal({
          goal: row.goal,
          templateKey: row.template_key,
          verificationStatus,
          findings,
        });
        const inserted = await pool.query(
          `insert into core_brain_proposals
             (organization_id, brain_task_id, title, detail, findings)
           values ($1, $2, $3, $4, $5::jsonb)
           on conflict (brain_task_id) do nothing
           returning id`,
          [organizationId, row.id, proposal.title, proposal.detail, JSON.stringify(findings)],
        );
        if (inserted.rows[0]) proposalsCreated += 1;
      }
    } catch (error) {
      errors += 1;
      await pool.query(
        `update core_brain_tasks set error = $2, updated_at = now()
          where organization_id = $1 and id = $3`,
        [
          organizationId,
          error instanceof CoreBrainError
            ? `${error.code}: ${error.message}`
            : "Błąd odświeżania zadania mózgu.",
          row.id,
        ],
      ).catch(() => undefined);
    }
  }
  return { checked: (rows as TaskRow[]).length, updated, proposalsCreated, errors };
}

/** Zadanie schedulera: odświeża wszystkie organizacje z aktywnymi zadaniami. */
export async function refreshAllBrainOrganizations(pool: Pool) {
  const { rows } = await pool.query(
    `select distinct t.organization_id as organization_id
       from core_brain_tasks t
       join core_brain_links l on l.organization_id = t.organization_id
      where t.status in ('submitted', 'running', 'blocked') and l.enabled = true`,
  );
  let organizations = 0;
  let proposalsCreated = 0;
  let errors = 0;
  for (const row of rows as { organization_id: string }[]) {
    try {
      const result = await refreshBrainTasks(pool, row.organization_id);
      organizations += 1;
      proposalsCreated += result.proposalsCreated;
      errors += result.errors;
    } catch {
      errors += 1;
    }
  }
  return { organizations, proposalsCreated, errors };
}

/* ------------------------------- decyzje i feedback ------------------------------- */

async function sendFeedbackForProposal(
  pool: Pool,
  organizationId: string,
  proposal: ProposalRow,
  coreTaskId: string,
): Promise<void> {
  const outcome = (proposal.feedback_outcome ?? "partial") as
    | "success"
    | "partial"
    | "failure";
  try {
    await coreSendFeedback(
      { pool, organizationId },
      {
        coreTaskId,
        outcome,
        outcomeCode:
          outcome === "success"
            ? "human_accepted_result"
            : outcome === "failure"
              ? "human_rejected_result"
              : "human_partial_result",
        idempotencyKey: `saldo-feedback-${proposal.id}`,
      },
    );
    await pool.query(
      `update core_brain_proposals
          set feedback_status = 'sent', feedback_error = null, updated_at = now()
        where organization_id = $1 and id = $2`,
      [organizationId, proposal.id],
    );
  } catch (error) {
    await pool.query(
      `update core_brain_proposals
          set feedback_status = 'failed', feedback_error = $3, updated_at = now()
        where organization_id = $1 and id = $2`,
      [
        organizationId,
        proposal.id,
        error instanceof Error ? error.message.slice(0, 500) : "Błąd wysyłki feedbacku.",
      ],
    ).catch(() => undefined);
  }
}

export async function decideBrainProposal(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { id?: unknown; decision?: unknown },
) {
  const id = typeof input.id === "string" ? input.id : "";
  if (!UUID.test(id)) throw new CoreBrainServiceError(400, "Brak identyfikatora propozycji mózgu.");
  const decision =
    input.decision === "approve"
      ? "approve"
      : input.decision === "reject"
        ? "reject"
        : null;
  if (!decision) throw new CoreBrainServiceError(400, "Decyzja: approve albo reject.");
  const { rows } = await pool.query(
    `select p.*, t.core_task_id, t.case_id
       from core_brain_proposals p
       join core_brain_tasks t on t.id = p.brain_task_id
      where p.organization_id = $1 and p.id = $2`,
    [organizationId, id],
  );
  const proposal = rows[0] as
    | (ProposalRow & { core_task_id: string; case_id: string | null })
    | undefined;
  if (!proposal) throw new CoreBrainServiceError(404, "Propozycja mózgu nie istnieje.");
  if (proposal.status !== "awaiting_approval") {
    throw new CoreBrainServiceError(409, "Propozycja została już rozstrzygnięta.");
  }
  const outcome = decision === "approve" ? "success" : "failure";
  let createdTaskId: string | null = null;
  const client = await pool.connect();
  try {
    await client.query("begin");
    if (decision === "approve") {
      const { rows: taskRows } = await client.query(
        `insert into command_tasks
           (organization_id, title, detail, source, case_id, created_by)
         values ($1, $2, $3, 'core-brain', $4, $5)
         returning id`,
        [organizationId, proposal.title, proposal.detail, proposal.case_id, userId],
      );
      createdTaskId = taskRows[0].id as string;
    }
    await client.query(
      `update core_brain_proposals
          set status = $3, decided_by = $4, decided_at = now(),
              created_task_id = $5, feedback_outcome = $6, updated_at = now()
        where organization_id = $1 and id = $2`,
      [
        organizationId,
        id,
        decision === "approve" ? "confirmed" : "rejected",
        userId,
        createdTaskId,
        outcome,
      ],
    );
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action:
        decision === "approve"
          ? "core_brain.proposal_approved"
          : "core_brain.proposal_rejected",
      subject: id,
      occurredAt: new Date().toISOString(),
      details: { createdTaskId: createdTaskId ?? "" },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  // Feedback po decyzji człowieka wraca do CORE (uczenie na błędach
  // mózgu). Jego błąd nie cofa decyzji — status jest jawny i ponawialny.
  const { rows: fresh } = await pool.query(
    `select * from core_brain_proposals where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  if (fresh[0]) {
    await sendFeedbackForProposal(
      pool,
      organizationId,
      fresh[0] as ProposalRow,
      proposal.core_task_id,
    );
  }
  const { rows: finalRows } = await pool.query(
    `select * from core_brain_proposals where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  return {
    ...(finalRows[0] ? proposalDto(finalRows[0] as ProposalRow) : {}),
    createdTaskId,
  };
}

export async function resendBrainFeedback(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { id?: unknown },
) {
  const id = typeof input.id === "string" ? input.id : "";
  if (!UUID.test(id)) throw new CoreBrainServiceError(400, "Brak identyfikatora propozycji mózgu.");
  const { rows } = await pool.query(
    `select p.*, t.core_task_id
       from core_brain_proposals p
       join core_brain_tasks t on t.id = p.brain_task_id
      where p.organization_id = $1 and p.id = $2`,
    [organizationId, id],
  );
  const proposal = rows[0] as
    | (ProposalRow & { core_task_id: string })
    | undefined;
  if (!proposal) throw new CoreBrainServiceError(404, "Propozycja mózgu nie istnieje.");
  if (proposal.status === "awaiting_approval") {
    throw new CoreBrainServiceError(409, "Propozycja nie została jeszcze rozstrzygnięta — feedback powstaje dopiero po decyzji.");
  }
  if (proposal.feedback_status === "sent") {
    return { feedbackStatus: "sent" as const };
  }
  void userId;
  await sendFeedbackForProposal(pool, organizationId, proposal, proposal.core_task_id);
  const { rows: finalRows } = await pool.query(
    `select * from core_brain_proposals where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  return {
    feedbackStatus: (finalRows[0] as ProposalRow | undefined)?.feedback_status ?? "failed",
  };
}

/**
 * Polecenie z okna czatu jako zadanie mózgu (PROGRAM PRODUKCYJNY,
 * migracja 0059). Zadanie nie ma sprawy (case_id = null): celem jest
 * polecenie użytkownika po scrubberze, a kontekst strukturalny to
 * wyłącznie agregaty organizacji (liczby pozycji kolejek i briefu
 * dnia) — bez danych osobowych i bez treści dokumentów. Szablon to
 * 'company-research' — jedyny seedowany w CORE szablon analityczny;
 * wynik wraca standardową drogą: refresh tworzy propozycję w kolejce
 * akceptacji (źródło core). Mózg niczego nie wykonuje.
 */
export async function sendChatCommandToBrain(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { command: string; contextSummary: string },
) {
  const config = coreBrainConfig();
  const link = await linkRow(pool, organizationId);
  assertConfiguredAndEnabled(config, link);
  const command = input.command.trim();
  if (command.length < 3 || command.length > 1000) {
    throw new CoreBrainServiceError(400, "Polecenie czatu ma mieć od 3 do 1000 znaków.");
  }
  const goal = scrubBrainText(
    `Polecenie z czatu SALDO: ${command}\nKontekst organizacji (agregaty): ${input.contextSummary}`,
  ).slice(0, 1500);
  const idempotencyKey = `saldo-chat-${randomUUID()}`;
  const envelope = await coreCreateTask(
    { pool, organizationId },
    {
      templateKey: "company-research",
      goal,
      title: goal.slice(0, 200),
      idempotencyKey,
      input: {
        data_class: "task_internal",
        subject_ref: "chat-command",
        case_category: "other",
        institution_kind: null,
      },
    },
  );
  const coreTaskId = String(envelope.data.id ?? "");
  if (!coreTaskId) {
    throw new CoreBrainServiceError(502, "CORE nie zwróciło identyfikatora zadania.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into core_brain_tasks
         (organization_id, case_id, core_task_id, template_key, goal,
          status, mission_status, verification_status, findings, forecast,
          idempotency_key, created_by)
       values ($1, null, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11)
       returning *`,
      [
        organizationId,
        coreTaskId,
        "company-research",
        goal,
        mapBrainTaskStatus(envelope.data.status),
        envelope.data.status ?? null,
        envelope.provenance?.verification?.status ?? null,
        JSON.stringify(envelope.data.findings ?? []),
        envelope.data.forecast ? JSON.stringify(envelope.data.forecast) : null,
        idempotencyKey,
        userId,
      ],
    );
    if (link && !link.core_organization_id && envelope.provenance?.organization_id) {
      await client.query(
        `update core_brain_links set core_organization_id = $2, updated_at = now()
          where organization_id = $1`,
        [organizationId, envelope.provenance.organization_id],
      );
    }
    await appendAudit(client, {
      organizationId,
      actor: userId,
      action: "core_brain.chat_task_sent",
      subject: rows[0].id as string,
      occurredAt: new Date().toISOString(),
      details: { templateKey: "company-research", source: "chat" },
    });
    await client.query("commit");
    return taskDto(rows[0] as TaskRow);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------- forecast accuracy ------------------------------- */

export async function getForecastAccuracy(
  pool: Pool,
  organizationId: string,
): Promise<
  | { available: true; accuracy: ForecastAccuracy }
  | { available: false; reason: string; message: string }
> {
  const config = coreBrainConfig();
  if (!config.configured) {
    return {
      available: false,
      reason: "core_not_configured",
      message: "Mózg CORE nie jest skonfigurowany — trafność prognoz mózgu jest niedostępna. Prognozy SALDO (Twin) działają bez zmian.",
    };
  }
  const link = await linkRow(pool, organizationId);
  if (!link) {
    return {
      available: false,
      reason: "organization_not_linked",
      message: "Organizacja nie jest połączona z mózgiem CORE — połącz ją w panelu Mózgu CORE, aby zobaczyć trafność prognoz mózgu.",
    };
  }
  if (!link.enabled) {
    return {
      available: false,
      reason: "integration_disabled",
      message: "Integracja z mózgiem CORE jest wyłączona (kill switch) — trafność prognoz mózgu nie jest pobierana.",
    };
  }
  try {
    const envelope = await coreForecastAccuracy({ pool, organizationId });
    return { available: true, accuracy: envelope.data };
  } catch (error) {
    return {
      available: false,
      reason: "core_unreachable",
      message:
        error instanceof Error
          ? `CORE nie odpowiedziało: ${error.message}`
          : "CORE nie odpowiedziało — trafność prognoz mózgu jest chwilowo niedostępna.",
    };
  }
}

export { isBrainTaskTerminal };
