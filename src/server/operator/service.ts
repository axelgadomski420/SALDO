import type { Pool, PoolClient } from "pg";
import { AGENTS, type AgentId } from "@/domain/agents";
import { localDateInTimezone } from "@/domain/briefing";
import { operatorOutcomeExperience } from "@/domain/experiences";
import {
  OPERATOR_MAX_ATTEMPTS,
  OPERATOR_TASK_LABELS,
  isOperatorCadence,
  nextScheduleRun,
  operatorBackoffSeconds,
  operatorStep,
  validateOperatorTaskKind,
  type OperatorCadence,
  type OperatorStep,
  type OperatorTaskKind,
  type OperatorTaskStatus,
} from "@/domain/operator";
import { monthlyReportPeriod } from "@/domain/reports";
import { generateProposals } from "@/server/accounting/service";
import { runAgents } from "@/server/agents/service";
import { evaluateForecasts, recordExperience } from "@/server/agents/experiences";
import { appendAudit } from "@/server/audit";
import { generateBriefing } from "@/server/briefing/service";
import { KsefSyncError, syncKsefPurchases } from "@/server/ksef/sync";
import {
  loadLoopStats,
  loadScorecards,
  refreshRuleProposals,
  refreshTuningProposals,
} from "@/server/learning/service";
import { generateAndSaveReport } from "@/server/reports/service";
import { refreshFxRates } from "@/server/scout-legal/service";
import {
  BackupError,
  runDatabaseBackup,
  verifyStorageSample,
} from "@/server/backup/service";
import { runCeoCollective } from "@/server/strategy/service";
import {
  processExportJob,
  purgeDueDeletions,
} from "@/server/privacy/service";
import { DEFAULT_SCENARIO_PARAMS } from "@/domain/strategy";
import {
  backpressureDecision,
  priorityForOperatorKind,
  type BackpressureDecision,
} from "@/domain/autonomy-scaling";

/**
 * SALDO OPERATOR service: durable queue of SAFE internal tasks with
 * atomic claim, exponential-backoff retries and dead-letter, recurring
 * schedules, and a PCAFE-lite trail (plan → check → act → verify →
 * evidence) on every run. Mandate-only work cannot be queued — the
 * domain allow-list rejects it by name.
 */

export class OperatorError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Retry cannot help until a human fixes configuration. */
class BlockedTaskError extends Error {}

export interface OperatorTaskRecord {
  readonly id: string;
  readonly kind: OperatorTaskKind;
  readonly label: string;
  readonly payload: Record<string, unknown>;
  readonly status: OperatorTaskStatus;
  readonly scheduledFor: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly idempotencyKey: string;
  readonly result: Record<string, unknown> | null;
  readonly error: string | null;
  readonly steps: OperatorStep[];
  readonly createdByKind: string;
  readonly createdAt: string;
  readonly finishedAt: string | null;
  /** Etap E queue priority 0-100 (higher runs first). */
  readonly priority: number;
}

const TASK_COLUMNS = `id, kind, payload, status, scheduled_for, attempts,
  max_attempts, idempotency_key, result, error, steps, created_by_kind,
  created_at, finished_at, priority`;

function toTask(row: Record<string, unknown>): OperatorTaskRecord {
  const kind = row.kind as OperatorTaskKind;
  return {
    id: row.id as string,
    kind,
    label: OPERATOR_TASK_LABELS[kind] ?? kind,
    payload: (row.payload as Record<string, unknown>) ?? {},
    status: row.status as OperatorTaskStatus,
    scheduledFor: new Date(row.scheduled_for as string | Date).toISOString(),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    idempotencyKey: row.idempotency_key as string,
    result: (row.result as Record<string, unknown> | null) ?? null,
    error: (row.error as string | null) ?? null,
    steps: (row.steps as OperatorStep[] | null) ?? [],
    createdByKind: row.created_by_kind as string,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    finishedAt: row.finished_at
      ? new Date(row.finished_at as string | Date).toISOString()
      : null,
    priority: Number(row.priority ?? 0),
  };
}

export async function enqueueOperatorTask(
  pool: Pool,
  input: {
    organizationId: string;
    kind: unknown;
    payload?: Record<string, unknown>;
    scheduledFor?: Date;
    idempotencyKey?: string;
    createdByKind?: "agent" | "human" | "schedule";
    actorUserId?: string | null;
    maxAttempts?: number;
    /** Etap E: explicit queue priority 0-100; default per task kind. */
    priority?: number;
  },
): Promise<{ task: OperatorTaskRecord; created: boolean }> {
  const verdict = validateOperatorTaskKind(input.kind);
  if (!verdict.ok) throw new OperatorError(422, verdict.error);
  const priority =
    input.priority === undefined
      ? priorityForOperatorKind(verdict.kind)
      : Math.min(100, Math.max(0, Math.trunc(input.priority) || 0));
  const scheduledFor = input.scheduledFor ?? new Date();
  const idempotencyKey =
    input.idempotencyKey ??
    `${verdict.kind}:${scheduledFor.toISOString().slice(0, 16)}`;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into operator_tasks
         (organization_id, kind, payload, scheduled_for, max_attempts,
          idempotency_key, created_by_kind, created_by, priority)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (organization_id, idempotency_key) do nothing
       returning ${TASK_COLUMNS}`,
      [
        input.organizationId,
        verdict.kind,
        JSON.stringify(input.payload ?? {}),
        scheduledFor.toISOString(),
        Math.min(10, Math.max(1, input.maxAttempts ?? OPERATOR_MAX_ATTEMPTS)),
        idempotencyKey,
        input.createdByKind ?? "human",
        input.actorUserId ?? null,
        priority,
      ],
    );
    let task: OperatorTaskRecord;
    let created = true;
    if (rows[0]) {
      task = toTask(rows[0] as Record<string, unknown>);
    } else {
      created = false;
      const existing = await client.query(
        `select ${TASK_COLUMNS} from operator_tasks
          where organization_id = $1 and idempotency_key = $2`,
        [input.organizationId, idempotencyKey],
      );
      task = toTask(existing.rows[0] as Record<string, unknown>);
    }
    if (created) {
      await appendAudit(client, {
        organizationId: input.organizationId,
        actor: input.actorUserId ?? `agent:operator`,
        action: "operator.task.enqueued",
        subject: task.id,
        occurredAt: new Date().toISOString(),
        details: { kind: task.kind, idempotencyKey },
      });
    }
    await client.query("commit");
    return { task, created };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listOperatorTasks(
  pool: Pool,
  organizationId: string,
  status: string | null,
): Promise<OperatorTaskRecord[]> {
  const { rows } = await pool.query(
    `select ${TASK_COLUMNS} from operator_tasks
      where organization_id = $1
        and ($2::text is null or status = $2)
      order by created_at desc
      limit 100`,
    [organizationId, status],
  );
  return (rows as Record<string, unknown>[]).map(toTask);
}

export async function cancelOperatorTask(
  pool: Pool,
  input: { organizationId: string; taskId: string; actorUserId: string },
): Promise<OperatorTaskRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update operator_tasks
          set status = 'cancelled', finished_at = now(), updated_at = now(),
              error = 'Anulowane przez użytkownika przed wykonaniem.'
        where organization_id = $1 and id = $2 and status = 'queued'
        returning ${TASK_COLUMNS}`,
      [input.organizationId, input.taskId],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      await client.query("rollback");
      const existing = await pool.query(
        `select status from operator_tasks
          where organization_id = $1 and id = $2`,
        [input.organizationId, input.taskId],
      );
      if (existing.rows[0]) {
        throw new OperatorError(
          409,
          "Zadania nie można anulować w obecnym stanie (anulować można tylko oczekujące).",
        );
      }
      return null;
    }
    const task = toTask(row);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "operator.task.cancelled",
      subject: task.id,
      occurredAt: new Date().toISOString(),
      details: { kind: task.kind },
    });
    await client.query("commit");
    return task;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------ Schedules ----------------------------- */

export interface OperatorScheduleRecord {
  readonly id: string;
  readonly kind: OperatorTaskKind;
  readonly label: string;
  readonly cadence: OperatorCadence;
  readonly hour: number;
  readonly enabled: boolean;
  readonly nextRunAt: string;
  readonly lastRunAt: string | null;
}

function toSchedule(row: Record<string, unknown>): OperatorScheduleRecord {
  const kind = row.kind as OperatorTaskKind;
  return {
    id: row.id as string,
    kind,
    label: OPERATOR_TASK_LABELS[kind] ?? kind,
    cadence: row.cadence as OperatorCadence,
    hour: Number(row.hour),
    enabled: row.enabled as boolean,
    nextRunAt: new Date(row.next_run_at as string | Date).toISOString(),
    lastRunAt: row.last_run_at
      ? new Date(row.last_run_at as string | Date).toISOString()
      : null,
  };
}

export async function listOperatorSchedules(
  pool: Pool,
  organizationId: string,
): Promise<OperatorScheduleRecord[]> {
  const { rows } = await pool.query(
    `select id, kind, cadence, hour, enabled, next_run_at, last_run_at
       from operator_schedules
      where organization_id = $1
      order by kind, cadence`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map(toSchedule);
}

export async function upsertOperatorSchedule(
  pool: Pool,
  input: {
    organizationId: string;
    kind: unknown;
    cadence: unknown;
    hour: unknown;
    enabled: unknown;
    actorUserId: string;
    now?: Date;
  },
): Promise<OperatorScheduleRecord> {
  const verdict = validateOperatorTaskKind(input.kind);
  if (!verdict.ok) throw new OperatorError(422, verdict.error);
  if (!isOperatorCadence(input.cadence)) {
    throw new OperatorError(
      400,
      "Cadence musi być jedną z wartości: daily, weekly, monthly.",
    );
  }
  const hour = Number(input.hour ?? 7);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new OperatorError(400, "Godzina harmonogramu musi być liczbą 0–23.");
  }
  const enabled = input.enabled !== false;
  const nextRunAt = nextScheduleRun(
    input.cadence,
    hour,
    input.now ?? new Date(),
  );
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into operator_schedules
         (organization_id, kind, cadence, hour, enabled, next_run_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (organization_id, kind, cadence) do update set
         hour = excluded.hour,
         enabled = excluded.enabled,
         next_run_at = excluded.next_run_at,
         updated_at = now()
       returning id, kind, cadence, hour, enabled, next_run_at, last_run_at`,
      [
        input.organizationId,
        verdict.kind,
        input.cadence,
        hour,
        enabled,
        nextRunAt.toISOString(),
        input.actorUserId,
      ],
    );
    const schedule = toSchedule(rows[0] as Record<string, unknown>);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "operator.schedule.saved",
      subject: schedule.id,
      occurredAt: new Date().toISOString(),
      details: {
        kind: schedule.kind,
        cadence: schedule.cadence,
        hour: String(schedule.hour),
        enabled: String(schedule.enabled),
      },
    });
    await client.query("commit");
    return schedule;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Materialize due schedules into queued tasks (idempotent per slot). */
async function materializeDueSchedules(
  pool: Pool,
  now: Date,
  organizationId: string | null,
): Promise<number> {
  const { rows } = await pool.query(
    `select id, organization_id, kind, cadence, hour, next_run_at
       from operator_schedules
      where enabled and next_run_at <= $1
        and ($2::uuid is null or organization_id = $2)
      order by next_run_at
      limit 100`,
    [now.toISOString(), organizationId],
  );
  let created = 0;
  for (const row of rows as Record<string, unknown>[]) {
    const nextRunAt = new Date(row.next_run_at as string | Date);
    const result = await enqueueOperatorTask(pool, {
      organizationId: row.organization_id as string,
      kind: row.kind as string,
      scheduledFor: nextRunAt,
      idempotencyKey: `schedule:${row.id as string}:${nextRunAt.toISOString()}`,
      createdByKind: "schedule",
      actorUserId: null,
    });
    if (result.created) created += 1;
    const following = nextScheduleRun(
      row.cadence as OperatorCadence,
      Number(row.hour),
      now,
    );
    await pool.query(
      `update operator_schedules
          set next_run_at = $2, last_run_at = $3, updated_at = now()
        where id = $1`,
      [row.id as string, following.toISOString(), now.toISOString()],
    );
  }
  return created;
}

/* ------------------------------ Execution ----------------------------- */

const ANALYST_AGENTS: readonly AgentId[] = [
  "cfo",
  "future",
  "guardian",
  "tax",
  "accountant",
  "ngo",
  "scout",
  "legal",
  "banking",
  // BRAIN agents (Etap C) also produce findings; without them the
  // scheduled refresh never surfaces case deadlines, payment
  // duplicates or memory conflicts (audit F-06).
  "payroll",
  "memory",
  "government",
  "document",
  "payment",
  "supplier",
  "grant",
];

async function resolveActor(
  pool: Pool,
  organizationId: string,
  createdBy: string | null,
): Promise<string> {
  if (createdBy) return createdBy;
  const { rows } = await pool.query(
    `select user_id from memberships
      where organization_id = $1 and role in ('owner', 'admin')
      order by case role when 'owner' then 0 else 1 end
      limit 1`,
    [organizationId],
  );
  const userId = (rows[0] as { user_id: string } | undefined)?.user_id;
  if (!userId) {
    throw new BlockedTaskError(
      "Organizacja nie ma właściciela ani administratora, w którego imieniu OPERATOR mógłby wykonać zadanie wewnętrzne.",
    );
  }
  return userId;
}

interface HandlerOutcome {
  readonly result: Record<string, unknown>;
  readonly verifyNote: string;
}

async function executeTask(
  pool: Pool,
  task: OperatorTaskRecord & { organizationId: string; createdBy: string | null },
  steps: OperatorStep[],
): Promise<HandlerOutcome> {
  const { organizationId } = task;
  steps.push(
    operatorStep(
      "plan",
      true,
      task.kind === "pcafe-execute"
        ? `Plan: ${task.label}. Operacja PCAFE zatwierdzona w mandacie albo przez człowieka; wykonanie wyłącznie z jednorazowym tokenem.`
        : `Plan: ${task.label}. Operacja wewnętrzna, odwracalna, bez skutku finansowego i prawnego.`,
    ),
  );
  const actorUserId = await resolveActor(pool, organizationId, task.createdBy);
  steps.push(
    operatorStep(
      "check",
      true,
      task.kind === "pcafe-execute"
        ? "Kontrola: kill switch, status mandatu i token wykonania zweryfikowane w executeOperation przed skutkiem."
        : "Kontrola: rodzaj zadania na liście dozwolonych OPERATORA, aktor organizacji ustalony, brak operacji mandatowej.",
    ),
  );

  let outcome: HandlerOutcome;
  switch (task.kind) {
    case "refresh-findings": {
      const runs = await runAgents(pool, {
        organizationId,
        actorUserId,
        agentIds: ANALYST_AGENTS,
        explainWithAi: false,
      });
      const failed = runs.filter((r) => r.status === "failed");
      if (failed.length === runs.length) {
        throw new Error(
          `Wszystkie przebiegi agentów nie powiodły się: ${failed[0]?.error ?? "nieznany błąd"}`,
        );
      }
      outcome = {
        result: {
          runs: runs.map((r) => ({
            agentId: r.agentId,
            status: r.status,
            findings: r.findingsCount,
            newFindings: r.newFindingsCount,
          })),
        },
        verifyNote: `Zweryfikowano: ${runs.length - failed.length}/${runs.length} przebiegów agentów zakończonych, ustalenia zapisane i deduplikowane.`,
      };
      break;
    }
    case "generate-posting-proposals": {
      const generated = await generateProposals(pool, {
        organizationId,
        actorUserId,
      });
      outcome = {
        result: { ...generated },
        verifyNote:
          "Zweryfikowano: propozycje dekretacji wygenerowane; żadne księgowanie nie nastąpiło bez zatwierdzenia człowieka.",
      };
      break;
    }
    case "generate-briefing": {
      const { briefing, created } = await generateBriefing(pool, {
        organizationId,
        actorUserId,
        force: task.payload.force === true,
      });
      outcome = {
        result: {
          briefingId: briefing.id,
          date: briefing.date,
          created,
          headline: briefing.headline,
        },
        verifyNote: `Zweryfikowano: briefing na ${briefing.date} istnieje w bazie (${created ? "nowy" : "istniejący, idempotencja"}).`,
      };
      break;
    }
    case "monthly-report": {
      const localDate = localDateInTimezone(new Date(), "Europe/Warsaw");
      const period = monthlyReportPeriod(localDate);
      const { saved, created } = await generateAndSaveReport(
        pool,
        organizationId,
        period,
        { kind: "monthly", source: "cron", userId: actorUserId },
      );
      outcome = {
        result: { reportId: saved.id, period: period.label, created },
        verifyNote: `Zweryfikowano: raport miesięczny ${period.label} zapisany (${created ? "nowy" : "istniejący, idempotencja"}).`,
      };
      break;
    }
    case "evaluate-forecasts": {
      const evaluated = await evaluateForecasts(pool, {
        organizationId,
        actorUserId,
      });
      outcome = {
        result: { ...evaluated },
        verifyNote: `Zweryfikowano: oceniono ${evaluated.evaluated} dojrzałych prognoz względem rzeczywistych sald.`,
      };
      break;
    }
    case "refresh-fx": {
      const refreshed = await refreshFxRates(pool, {
        organizationId,
        actorUserId,
      });
      outcome = {
        result: { ...refreshed },
        verifyNote: `Zweryfikowano: tabela NBP ${refreshed.tableNo} z ${refreshed.effectiveDate} zapisana w cache (${refreshed.ratesCount} kursów).`,
      };
      break;
    }
    case "ksef-sync": {
      try {
        const report = await syncKsefPurchases(pool, {
          organizationId,
          actorUserId,
          days:
            typeof task.payload.days === "number" ? task.payload.days : 30,
        });
        outcome = {
          result: { ...report },
          verifyNote: `Zweryfikowano: synchronizacja KSeF read-only zakończona (znaleziono ${report.found}, zapisano ${report.stored}, duplikaty ${report.duplicates}).`,
        };
      } catch (error) {
        if (error instanceof KsefSyncError && error.blocked) {
          throw new BlockedTaskError(error.message);
        }
        throw error;
      }
      break;
    }
    case "internal-reminders": {
      const { rows } = await pool.query(
        `select
           (select count(*)::int from agent_findings
             where organization_id = $1 and status = 'open'
               and severity = 'critical') as critical_findings,
           (select count(*)::int from agent_findings
             where organization_id = $1 and status = 'open'
               and severity = 'warning') as warning_findings,
           (select count(*)::int from tax_obligations
             where organization_id = $1 and status <> 'done'
               and due_date < current_date) as overdue_obligations,
           (select count(*)::int from posting_proposals
             where organization_id = $1 and status = 'proposed') as pending_proposals`,
        [organizationId],
      );
      const counts = rows[0] as Record<string, number>;
      const reminders: string[] = [];
      if (counts.critical_findings > 0) {
        reminders.push(
          `${counts.critical_findings} ustaleń krytycznych czeka na decyzję człowieka.`,
        );
      }
      if (counts.warning_findings > 0) {
        reminders.push(`${counts.warning_findings} ustaleń ostrzegawczych otwartych.`);
      }
      if (counts.overdue_obligations > 0) {
        reminders.push(
          `${counts.overdue_obligations} obowiązków podatkowych po terminie.`,
        );
      }
      if (counts.pending_proposals > 0) {
        reminders.push(
          `${counts.pending_proposals} propozycji dekretacji czeka na zatwierdzenie.`,
        );
      }
      outcome = {
        result: { counts, reminders },
        verifyNote:
          "Zweryfikowano: przypomnienia policzone z bazy i zapisane wyłącznie wewnętrznie — nic nie wysłano do kontrahentów.",
      };
      break;
    }
    case "learning-review": {
      const [scorecards, review, ruleReview, loops] = await Promise.all([
        loadScorecards(pool, organizationId),
        refreshTuningProposals(pool, { organizationId, actorUserId }),
        refreshRuleProposals(pool, { organizationId, actorUserId }),
        loadLoopStats(pool, organizationId),
      ]);
      outcome = {
        result: {
          agents: scorecards.length,
          driftAgents: scorecards.filter((s) => s.drift).map((s) => s.agentId),
          proposalsProposed: review.proposed,
          proposalsCreated: review.created.length,
          ruleProposalsProposed: ruleReview.proposed,
          ruleProposalsCreated: ruleReview.created.length,
          loopDrift: loops.filter((l) => l.drift).map((l) => l.loop),
        },
        verifyNote:
          "Zweryfikowano: karty skuteczności i pętle sprzężenia policzone, propozycje strojenia i reguł zapisane w trybie shadow z progiem dowodów — żaden parametr ani reguła nie zmieniły się bez decyzji człowieka.",
      };
      break;
    }
    case "ceo-cycle": {
      const cycle = await runCeoCollective(pool, {
        organizationId,
        actorUserId,
        params: DEFAULT_SCENARIO_PARAMS,
      });
      outcome = {
        result: {
          runId: cycle.runId,
          priorities: cycle.priorities.length,
          conflicts: cycle.conflicts.length,
          packagesCreated: cycle.packages.length,
        },
        verifyNote:
          "Zweryfikowano: cykl CEO zakończony, pakiety decyzyjne czekają na człowieka; agenci niczego nie wykonali finansowo.",
      };
      break;
    }
    case "backup-database": {
      try {
        const backup = await runDatabaseBackup({
          pool,
          trigger: "operator",
        });
        outcome = {
          result: { ...backup },
          verifyNote: `Zweryfikowano: backup zapisany w ${backup.target} (${backup.dumpKey}, ${backup.storedSizeBytes} B${backup.encrypted ? ", zaszyfrowany AES-256-GCM" : ""}), manifest z checksumami, retencja zachowała ${backup.kept} kopii (usunięto ${backup.pruned}).`,
        };
      } catch (error) {
        if (error instanceof BackupError && error.blocked) {
          throw new BlockedTaskError(error.message);
        }
        throw error;
      }
      break;
    }
    case "export-data": {
      const jobId =
        typeof task.payload.exportJobId === "string"
          ? task.payload.exportJobId
          : null;
      if (!jobId) {
        throw new BlockedTaskError(
          "Zadanie export-data wymaga payload.exportJobId z żądania eksportu RODO.",
        );
      }
      const exported = await processExportJob(pool, jobId);
      outcome = {
        result: { ...exported },
        verifyNote: `Zweryfikowano: pakiet eksportu RODO ${exported.jobId} ma status ${exported.status}${exported.sizeBytes ? ` (${exported.sizeBytes} B)` : ""}; link pobrania jest jednorazowy i ważny 24 h.`,
      };
      break;
    }
    case "purge-deleted": {
      const purge = await purgeDueDeletions(pool, {});
      outcome = {
        result: {
          processed: purge.processed,
          completed: purge.completed,
          completedWithLegalHold: purge.completedWithLegalHold,
          failed: purge.failed,
          expiredExportsCleaned: purge.expiredExportsCleaned,
        },
        verifyNote: `Zweryfikowano: purge przetworzył ${purge.processed} żądań usunięcia po karencji (ukończone ${purge.completed}, z legal hold ${purge.completedWithLegalHold}, błędy ${purge.failed}); raporty zapisane przy żądaniach.`,
      };
      break;
    }
    case "verify-storage": {
      const verification = await verifyStorageSample(pool, {
        organizationId,
        sampleSize:
          typeof task.payload.sampleSize === "number"
            ? task.payload.sampleSize
            : undefined,
      });
      outcome = {
        result: {
          checked: verification.checked,
          ok: verification.ok,
          failures: verification.failures.map((f) => ({ ...f })),
        },
        verifyNote:
          verification.failures.length === 0
            ? `Zweryfikowano: ${verification.ok}/${verification.checked} dokumentów z próbki zgodnych z checksumami w bazie.`
            : `WYKRYTO NIEZGODNOŚCI: ${verification.failures.length} z ${verification.checked} dokumentów nie zgadza się z bazą (${verification.failures
                .map((f) => f.evidenceId)
                .join(", ")}). Dokumentów nie modyfikowano — sprawdź magazyn i kopie zapasowe.`,
      };
      break;
    }
    case "pcafe-execute": {
      // Dynamic import: autonomy enqueues operator tasks, so a static
      // cycle would exist. Execution re-checks kill switch, mandate
      // status and the one-time token inside executeOperation.
      const { executeOperation, AutonomyError } = await import(
        "@/server/autonomy/service"
      );
      const operationId =
        typeof task.payload.operationId === "string"
          ? task.payload.operationId
          : null;
      const executionToken =
        typeof task.payload.executionToken === "string"
          ? task.payload.executionToken
          : null;
      if (!operationId || !executionToken) {
        throw new BlockedTaskError(
          "Zadanie pcafe-execute wymaga payload.operationId i jednorazowego tokenu wykonania.",
        );
      }
      try {
        const executed = await executeOperation(pool, {
          organizationId,
          operationId,
          executionToken,
        });
        outcome = {
          result: {
            operationId: executed.operation.id,
            action: executed.operation.action,
            status: executed.operation.status,
          },
          verifyNote: executed.verifyNote,
        };
      } catch (error) {
        if (error instanceof AutonomyError && error.status === 409) {
          throw new BlockedTaskError(error.message);
        }
        throw error;
      }
      break;
    }
    case "ecommerce-sync": {
      const { listConnections, pollShopOrders, EcommerceError } = await import(
        "@/server/ecommerce/service"
      );
      const connections = await listConnections(pool, organizationId);
      const configured = connections.filter((c) => c.hasCredentials && c.status !== "disabled");
      if (configured.length === 0) {
        throw new BlockedTaskError(
          "Żaden sklep nie ma poświadczeń — synchronizacja zamówień e-commerce zablokowana jawnie, nic nie pobrano.",
        );
      }
      let imported = 0;
      let duplicates = 0;
      for (const connection of configured) {
        try {
          const report = await pollShopOrders(pool, {
            organizationId,
            actorUserId,
            connectionId: connection.id,
          });
          imported += report.imported;
          duplicates += report.duplicates;
        } catch (error) {
          if (error instanceof EcommerceError && error.status === 409) {
            throw new BlockedTaskError(error.message);
          }
          throw error;
        }
      }
      outcome = {
        result: { connections: configured.length, imported, duplicates },
        verifyNote: `Zweryfikowano: polling sklepów zakończony (nowe zamówienia ${imported}, duplikaty ${duplicates}).`,
      };
      break;
    }
    case "ecommerce-stock-sync": {
      const { enqueueStockSync, processStockSync } = await import(
        "@/server/ecommerce/service"
      );
      const enqueued = await enqueueStockSync(pool, {
        organizationId,
        actorUserId: "agent:operator",
      });
      const processed = await processStockSync(pool, organizationId);
      outcome = {
        result: { ...enqueued, ...processed },
        verifyNote: `Synchronizacja stanów: zakolejkowano ${enqueued.queued}, wysłano ${processed.sent}, zablokowano ${processed.blocked}, konflikty ${processed.conflict}, błędy ${processed.failed}.`,
      };
      break;
    }
    case "collections-run": {
      const { runCollections } = await import(
        "@/server/collections/service"
      );
      const run = await runCollections(pool, organizationId, "agent:operator");
      outcome = {
        result: { ...run },
        verifyNote: run.enabled
          ? `Windykacja: przeskanowano ${run.scanned} należności, utworzono ${run.operationsCreated} operacji PCAFE przypomnień, pominięto ${run.skipped}, zatrzymano ${run.stopped}. Wysyłka wyłącznie mandatem albo decyzją człowieka.`
          : "Windykacja wyłączona w ustawieniach — nic nie zakolejkowano ani nie wysłano.",
      };
      break;
    }
    case "banking-sync": {
      const { syncDueConnections } = await import(
        "@/server/banking/service"
      );
      const run = await syncDueConnections(pool, {
        organizationId,
        actorUserId,
      });
      outcome = {
        result: { ...run },
        verifyNote:
          run.due === 0
            ? "Brak połączeń bankowych do synchronizacji wg harmonogramu (next_sync_at) — nic nie pobrano."
            : `Synchronizacja banków read-only: wymagalnych ${run.due}, udanych ${run.synced}, błędów ${run.failed}, pominiętych bez konfiguracji dostawcy ${run.skippedUnconfigured}. Wygasłe zgody zgłasza agent BANKING; SALDO nie obchodzi SCA.`,
      };
      break;
    }
    case "case-alerts": {
      const { runCaseAlerts } = await import("@/server/cases/service");
      const run = await runCaseAlerts(pool, organizationId);
      outcome = {
        result: { today: run.today, alertsCreated: run.alerts.length },
        verifyNote: `Alerty terminów spraw na ${run.today}: utworzono ${run.alerts.length} alertów (in-app/e-mail/push wg konfiguracji; nieskonfigurowane kanały oznaczone jawnie).`,
      };
      break;
    }
    case "depreciation-monthly": {
      const { runDepreciation } = await import("@/server/assets/service");
      const period =
        typeof task.payload.period === "string" &&
        /^\d{4}-\d{2}$/.test(task.payload.period)
          ? task.payload.period
          : new Date().toISOString().slice(0, 7);
      const run = await runDepreciation(
        pool,
        organizationId,
        period,
        "agent:operator",
      );
      outcome = {
        result: { ...run },
        verifyNote: `Odpisy do ${period}: ${run.entriesCreated} nowych pozycji, ${run.proposalsCreated} propozycji dekretacji bilansowej. Księgowanie nadal wymaga człowieka albo mandatu post-proposal.`,
      };
      break;
    }
  }
  steps.push(operatorStep("act", true, `Wykonano: ${task.label}.`));
  steps.push(operatorStep("verify", true, outcome.verifyNote));
  return outcome;
}

async function finishTask(
  pool: Pool,
  task: OperatorTaskRecord & { organizationId: string },
  status: "done" | "failed" | "blocked",
  steps: OperatorStep[],
  result: Record<string, unknown> | null,
  error: string | null,
): Promise<void> {
  steps.push(
    operatorStep(
      "evidence",
      status === "done",
      status === "done"
        ? "Dowód: wynik zadania, kroki PCAFE-lite, audyt i doświadczenie operator_outcome zapisane."
        : `Dowód: przyczyna stanu „${status}” zapisana w zadaniu, audycie i doświadczeniu operator_outcome.`,
    ),
  );
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update operator_tasks
          set status = $2, result = $3, error = $4, steps = $5,
              finished_at = now(), updated_at = now()
        where id = $1`,
      [
        task.id,
        status,
        result === null ? null : JSON.stringify(result),
        error,
        JSON.stringify(steps),
      ],
    );
    await recordExperience(
      client,
      task.organizationId,
      operatorOutcomeExperience({
        taskId: task.id,
        taskKind: task.kind,
        status,
        attempts: task.attempts,
        error,
      }),
    );
    await appendAudit(client, {
      organizationId: task.organizationId,
      actor: "agent:operator",
      action: `operator.task.${status}`,
      subject: task.id,
      occurredAt: new Date().toISOString(),
      details: { kind: task.kind, attempts: String(task.attempts) },
    });
    await client.query("commit");
  } catch (error_) {
    await client.query("rollback").catch(() => undefined);
    throw error_;
  } finally {
    client.release();
  }
}

export interface OperatorProcessResult {
  readonly schedulesMaterialized: number;
  readonly claimed: number;
  readonly done: number;
  readonly retried: number;
  readonly failed: number;
  readonly blocked: number;
  readonly tasks: readonly {
    id: string;
    kind: string;
    status: string;
    error: string | null;
  }[];
  /**
   * Etap E backpressure: present when this pass claimed nothing because
   * the running-task count already reached OPERATOR_CONCURRENCY. The
   * queued work is not lost — the next pass claims it once a slot frees.
   */
  readonly backpressure?: BackpressureDecision & {
    readonly running: number;
    readonly concurrency: number;
    readonly queueDepth: number;
  };
}

/** Parallel OPERATOR executions allowed across workers (Etap E). */
export function operatorConcurrency(): number {
  const parsed = Number(process.env.OPERATOR_CONCURRENCY);
  return Number.isInteger(parsed) && parsed >= 1
    ? Math.min(64, parsed)
    : 4;
}

/**
 * Process due tasks: materialize schedules, then claim queued tasks one
 * at a time with an atomic update (skip locked), so two workers never
 * execute the same task. Failures retry with backoff until max_attempts,
 * then dead-letter as failed with the reason.
 */
export async function processOperatorTasks(
  pool: Pool,
  input: {
    organizationId?: string | null;
    limit?: number;
    now?: Date;
  } = {},
): Promise<OperatorProcessResult> {
  const now = input.now ?? new Date();
  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  const schedulesMaterialized = await materializeDueSchedules(
    pool,
    now,
    input.organizationId ?? null,
  );
  const summary = {
    schedulesMaterialized,
    claimed: 0,
    done: 0,
    retried: 0,
    failed: 0,
    blocked: 0,
  };
  const processed: { id: string; kind: string; status: string; error: string | null }[] = [];

  // Etap E backpressure: when other workers already run at least
  // OPERATOR_CONCURRENCY tasks, claim nothing in this pass. This pass
  // executes sequentially, so once a slot is free it may work through
  // its limit without ever adding parallel executions itself.
  const concurrency = operatorConcurrency();
  const { rows: loadRows } = await pool.query(
    `select
       count(*) filter (where status = 'running') as running,
       count(*) filter (where status = 'queued' and scheduled_for <= $1)
         as queue_depth
       from operator_tasks`,
    [now.toISOString()],
  );
  const running = Number(
    (loadRows[0] as { running: string }).running ?? 0,
  );
  const queueDepth = Number(
    (loadRows[0] as { queue_depth: string }).queue_depth ?? 0,
  );
  const decision = backpressureDecision({
    queueDepth,
    running,
    concurrency,
    // The queue itself is durable and unbounded; maxQueue only feeds
    // the domain decision's wait/shed wording, never drops work here.
    maxQueue: Number.MAX_SAFE_INTEGER,
    priority: "critical",
  });
  if (running >= concurrency) {
    return {
      ...summary,
      tasks: processed,
      backpressure: { ...decision, running, concurrency, queueDepth },
    };
  }

  for (let i = 0; i < limit; i += 1) {
    const { rows } = await pool.query(
      `update operator_tasks
          set status = 'running', attempts = attempts + 1,
              claimed_at = now(), updated_at = now()
        where id = (
          select id from operator_tasks
           where status = 'queued' and scheduled_for <= $1
             and ($2::uuid is null or organization_id = $2)
           order by priority desc, scheduled_for, created_at
           for update skip locked
           limit 1
        )
        returning ${TASK_COLUMNS}, organization_id, created_by`,
      [now.toISOString(), input.organizationId ?? null],
    );
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) break;
    const task = {
      ...toTask(row),
      organizationId: row.organization_id as string,
      createdBy: (row.created_by as string | null) ?? null,
    };
    summary.claimed += 1;
    const steps: OperatorStep[] = [...task.steps];
    try {
      const outcome = await executeTask(pool, task, steps);
      await finishTask(pool, task, "done", steps, outcome.result, null);
      summary.done += 1;
      processed.push({ id: task.id, kind: task.kind, status: "done", error: null });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Nieznany błąd zadania OPERATORA.";
      if (error instanceof BlockedTaskError) {
        steps.push(operatorStep("check", false, `Zablokowane: ${message}`));
        await finishTask(pool, task, "blocked", steps, null, message);
        summary.blocked += 1;
        processed.push({ id: task.id, kind: task.kind, status: "blocked", error: message });
      } else if (task.attempts < task.maxAttempts) {
        const backoff = operatorBackoffSeconds(task.attempts);
        const retryAt = new Date(now.getTime() + backoff * 1000);
        steps.push(
          operatorStep(
            "act",
            false,
            `Próba ${task.attempts}/${task.maxAttempts} nie powiodła się: ${message} Ponowna próba za ${backoff} s (backoff wykładniczy).`,
          ),
        );
        await pool.query(
          `update operator_tasks
              set status = 'queued', scheduled_for = $2, error = $3,
                  steps = $4, updated_at = now()
            where id = $1`,
          [task.id, retryAt.toISOString(), message, JSON.stringify(steps)],
        );
        summary.retried += 1;
        processed.push({ id: task.id, kind: task.kind, status: "queued", error: message });
      } else {
        steps.push(
          operatorStep(
            "act",
            false,
            `Dead-letter po ${task.attempts} próbach: ${message}`,
          ),
        );
        await finishTask(pool, task, "failed", steps, null, message);
        summary.failed += 1;
        processed.push({ id: task.id, kind: task.kind, status: "failed", error: message });
      }
    }
  }
  return { ...summary, tasks: processed };
}

/** Failed/blocked operator state for CEO priorities and the briefing. */
export async function loadOperatorCeoSignals(
  pool: Pool,
  organizationId: string,
): Promise<{
  failedTasks: { id: string; kind: string; error: string | null }[];
  blockedTasks: number;
  queuedTasks: number;
}> {
  const { rows } = await pool.query(
    `select id, kind, status, error from operator_tasks
      where organization_id = $1
        and status in ('failed', 'blocked', 'queued')
        and created_at > now() - interval '7 days'
      order by created_at desc
      limit 50`,
    [organizationId],
  );
  const list = rows as {
    id: string;
    kind: string;
    status: string;
    error: string | null;
  }[];
  return {
    failedTasks: list
      .filter((t) => t.status === "failed")
      .map((t) => ({ id: t.id, kind: t.kind, error: t.error })),
    blockedTasks: list.filter((t) => t.status === "blocked").length,
    queuedTasks: list.filter((t) => t.status === "queued").length,
  };
}

export function operatorCatalog() {
  return {
    kinds: AGENTS.length > 0
      ? (Object.keys(OPERATOR_TASK_LABELS) as OperatorTaskKind[]).map(
          (kind) => ({ kind, label: OPERATOR_TASK_LABELS[kind] }),
        )
      : [],
  };
}
