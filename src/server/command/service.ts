import type { Pool, PoolClient } from "pg";
import nodemailer from "nodemailer";
import {
  AUTONOMY_LEVELS,
  DEFAULT_NOTIFICATION_PREFERENCES,
  OPERATION_STATE_LABELS_PL,
  PROFILE_DASHBOARDS,
  autonomyGate,
  notificationDecision,
  operationStateFor,
  profileOfKind,
  recognizeIntent,
  summarizeApprovals,
  type ApprovalItem,
  type NotificationPreferences,
  type NotificationPriority,
} from "../../domain/command.ts";
import { buildDayBrief } from "../../domain/dayBrief.ts";
import {
  categoryBreaksQuiet,
  categoryForDeadlineKind,
  focusQueueOrder,
  type NotificationCategory,
} from "../../domain/lumenPlus.ts";
import type { OrganizationKind } from "../../domain/organizations.ts";
import { appendAudit } from "../audit.ts";
import {
  getAutonomySettings,
  listMandates,
  setAutonomySettings,
  setMandateStatus,
} from "../autonomy/service.ts";
import { smtpConfig } from "../briefing/email.ts";
import { createCase } from "../cases/service.ts";
import { pushConfig, sendPushToUser } from "../push/service.ts";
import {
  sendSmsNotification,
  signSmsStatus,
} from "../sign-sms/service.ts";
import { loadTwinBundle } from "../twin/service.ts";

/**
 * COMMAND CENTER service (Etap B, prompt 3.0). Aggregates real queues
 * only: PCAFE, posting proposals, bank matches, learning proposals,
 * documents to review, cases, deadlines, findings, forecast. A command
 * becomes a proposal awaiting consent — chat never executes anything.
 * Notifications record honest per-channel delivery; SMS goes through
 * the JustSend adapter (Etap D) only when configured and consented,
 * otherwise the channel stays explicitly not_configured/skipped.
 */

export class CommandError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "CommandError";
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

async function profilesForUser(pool: Pool, userId: string) {
  const { rows } = await pool.query(
    `select o.id, o.kind, o.legal_name, m.role, o.color_variant,
            (select organization_id from user_active_organization
              where user_id = $1) as active_id
       from memberships m
       join organizations o on o.id = m.organization_id
      where m.user_id = $1
      order by o.created_at asc`,
    [userId],
  );
  return rows.map((row: Record<string, unknown>) => ({
    id: row.id as string,
    kind: row.kind as OrganizationKind,
    profile: profileOfKind(row.kind as OrganizationKind),
    legalName: row.legal_name as string,
    colorVariant: (row.color_variant as string | null) ?? null,
    role: row.role as string,
    active: row.active_id === row.id,
  }));
}

async function autonomyState(pool: Pool, organizationId: string) {
  const settings = await getAutonomySettings(pool, organizationId);
  const { rows } = await pool.query(
    `select autonomy_level from autonomy_settings where organization_id = $1`,
    [organizationId],
  );
  const level = rows[0] ? Number(rows[0].autonomy_level) : 2;
  const mandates = await listMandates(pool, organizationId).catch(() => []);
  return {
    enabled: settings.enabled,
    killSwitch: !settings.enabled,
    pausedUntil: settings.pausedUntil,
    pauseReason: settings.pauseReason,
    level,
    levels: AUTONOMY_LEVELS,
    gates: {
      prepare: autonomyGate({ level, enabled: settings.enabled, action: "prepare" }),
      approveExecute: autonomyGate({ level, enabled: settings.enabled, action: "approve-execute" }),
      delegatedExecute: autonomyGate({
        level,
        enabled: settings.enabled,
        action: "delegated-execute",
        hasActiveMandate: mandates.some((m) => m.status === "active"),
      }),
    },
    mandates: mandates.map((m) => ({
      id: m.id,
      name: m.name,
      status: m.status,
      actions: m.actions,
      monthlyRemainingMinor: m.monthlyRemainingMinor,
    })),
  };
}

async function approvalQueue(pool: Pool, organizationId: string): Promise<ApprovalItem[]> {
  const queries: { source: string; href: string; sql: string }[] = [
    {
      source: "command",
      href: "/command",
      sql: `select id, suggested_title as title, status, created_at
              from command_proposals
             where organization_id = $1 and status = 'awaiting_approval'`,
    },
    {
      source: "pcafe",
      href: "/autonomy",
      sql: `select id, action || ' · ' || coalesce(counterparty_label, subject_type) as title,
                   status, created_at
              from pcafe_operations
             where organization_id = $1
               and status in ('awaiting_approval','needs_reconciliation','blocked')`,
    },
    {
      source: "posting",
      href: "/accounting",
      sql: `select id, description as title, status, created_at
              from posting_proposals
             where organization_id = $1 and status = 'proposed'`,
    },
    {
      source: "match",
      href: "/banking",
      sql: `select id, 'Dopasowanie bankowe (pewność ' || score || ')' as title,
                   status, created_at
              from transaction_matches
             where organization_id = $1 and status = 'proposed'`,
    },
    {
      source: "learning",
      href: "/memory",
      sql: `select id, title, stage as status, created_at
              from learning_proposals
             where organization_id = $1
               and stage in ('propose','review','test','approve')`,
    },
    {
      source: "rule",
      href: "/learning",
      sql: `select id, title, status, created_at
              from learning_rule_proposals
             where organization_id = $1 and status = 'proposed'`,
    },
    {
      // Wynik zadania mózgu CORE jest propozycją jak każda inna:
      // mózg niczego nie wykonuje, decyzję podejmuje człowiek.
      source: "core",
      href: "/core-brain",
      sql: `select id, title, status, created_at
              from core_brain_proposals
             where organization_id = $1 and status = 'awaiting_approval'`,
    },
  ];
  const items: ApprovalItem[] = [];
  for (const query of queries) {
    const { rows } = await pool.query(query.sql, [organizationId]);
    for (const row of rows as Record<string, unknown>[]) {
      items.push({
        source: query.source,
        id: row.id as string,
        title: row.title as string,
        state: operationStateFor(query.source, row.status as string),
        createdAt: iso(row.created_at),
        href: query.href,
      });
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function recentOperations(pool: Pool, organizationId: string) {
  const { rows } = await pool.query(
    `select id, action, status, counterparty_label, subject_type, error,
            created_at, updated_at
       from pcafe_operations
      where organization_id = $1
      order by updated_at desc limit 15`,
    [organizationId],
  );
  const { rows: tasks } = await pool.query(
    `select id, kind, status, error, created_at, finished_at
       from operator_tasks
      where organization_id = $1
      order by created_at desc limit 10`,
    [organizationId],
  );
  return [
    ...rows.map((row: Record<string, unknown>) => ({
      source: "pcafe",
      id: row.id as string,
      title: `${row.action} · ${(row.counterparty_label as string) ?? row.subject_type}`,
      state: operationStateFor("pcafe", row.status as string),
      stateLabelPl: OPERATION_STATE_LABELS_PL[operationStateFor("pcafe", row.status as string)],
      error: (row.error as string | null) ?? null,
      at: iso(row.updated_at),
    })),
    ...tasks.map((row: Record<string, unknown>) => ({
      source: "operator",
      id: row.id as string,
      title: `OPERATOR · ${row.kind}`,
      state: operationStateFor("operator", row.status as string),
      stateLabelPl: OPERATION_STATE_LABELS_PL[operationStateFor("operator", row.status as string)],
      error: (row.error as string | null) ?? null,
      at: iso(row.finished_at ?? row.created_at),
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
}

async function profileCounts(pool: Pool, organizationId: string, kind: OrganizationKind) {
  const one = async (sql: string): Promise<number> => {
    const { rows } = await pool.query(sql, [organizationId]);
    return Number(rows[0]?.n ?? 0);
  };
  const counts: Record<string, number> = {
    cases: await one(
      `select count(*)::int n from cases where organization_id=$1 and status not in ('completed','rejected')`,
    ),
    deadlines: await one(
      `select count(*)::int n from case_deadlines where organization_id=$1 and status='open' and due_date <= current_date + 14`,
    ),
    documentsReview: await one(
      `select count(*)::int n from document_extractions where organization_id=$1 and status in ('needs_review','needs_ocr_provider')`,
    ),
    overdueInvoices: await one(
      `select count(*)::int n from sales_invoices where organization_id=$1 and status not in ('draft','rejected') and payment_due_date < current_date`,
    ),
  };
  if (kind === "personal") {
    counts.pit = await one(
      `select count(*)::int n from personal_tax_returns where organization_id=$1 and status='draft'`,
    );
    counts.zus = await one(
      `select count(*)::int n from zus_decisions where organization_id=$1`,
    );
  }
  if (kind === "ngo") {
    counts.grants = await one(
      `select count(*)::int n from grant_projects where organization_id=$1 and status='active'`,
    );
  }
  if (kind === "company" || kind === "jdg") {
    counts.posting = await one(
      `select count(*)::int n from posting_proposals where organization_id=$1 and status='proposed'`,
    );
  }
  return counts;
}

export async function getCommandCenter(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  const { rows: orgRows } = await pool.query(
    `select id, kind, legal_name from organizations where id = $1`,
    [organizationId],
  );
  const org = orgRows[0] as { id: string; kind: OrganizationKind; legal_name: string };
  const profile = profileOfKind(org.kind);

  const [profiles, autonomy, approvals, operations, counts] = await Promise.all([
    profilesForUser(pool, userId),
    autonomyState(pool, organizationId),
    approvalQueue(pool, organizationId),
    recentOperations(pool, organizationId),
    profileCounts(pool, organizationId, org.kind),
  ]);

  const { rows: cases } = await pool.query(
    `select id, number, title, category, institution, status, priority, updated_at
       from cases where organization_id = $1
        and status not in ('completed','rejected')
      order by updated_at desc limit 10`,
    [organizationId],
  );
  const { rows: deadlines } = await pool.query(
    `select d.id, d.title, d.due_date::text as due_date, d.kind, d.confirmed,
            c.number as case_number, c.title as case_title
       from case_deadlines d join cases c on c.id = d.case_id
      where d.organization_id = $1 and d.status = 'open'
      order by d.due_date asc limit 10`,
    [organizationId],
  );
  const { rows: tasks } = await pool.query(
    `select id, title, detail, due_date::text as due_date, status, source
       from command_tasks
      where organization_id = $1 and status in ('pending','in_progress','blocked')
      order by due_date nulls last, created_at desc limit 15`,
    [organizationId],
  );
  const { rows: steps } = await pool.query(
    `select s.id, s.title, s.status, s.due_date::text as due_date,
            c.number as case_number
       from case_steps s join cases c on c.id = s.case_id
      where s.organization_id = $1 and s.status in ('pending','in_progress','blocked')
        and c.status not in ('completed','rejected')
      order by s.due_date nulls last, s.created_at asc limit 15`,
    [organizationId],
  );
  const { rows: documents } = await pool.query(
    `select e.document_id, e.status, d.evidence_id, d.original_filename, e.created_at
       from document_extractions e join documents d on d.id = e.document_id
      where e.organization_id = $1
        and e.status in ('needs_review','needs_ocr_provider','pending')
      order by e.created_at desc limit 10`,
    [organizationId],
  );
  const { rows: findings } = await pool.query(
    `select id, agent_id, severity, title, recommendation, created_at
       from agent_findings
      where organization_id = $1 and status = 'open'
      order by case severity when 'critical' then 0 when 'warning' then 1 else 2 end,
               created_at desc limit 10`,
    [organizationId],
  );
  const { rows: proposals } = await pool.query(
    `select id, kind, input_text, intent, category, institution, confidence,
            evidence, detected_dates, suggested_title, status, document_id,
            created_case_id, created_task_id, created_at
       from command_proposals
      where organization_id = $1
      order by created_at desc limit 15`,
    [organizationId],
  );
  const { rows: agentHistory } = await pool.query(
    `select id, agent_id, status, findings_count, new_findings_count, error,
            started_at, finished_at
       from agent_runs where organization_id = $1
      order by started_at desc limit 10`,
    [organizationId],
  );
  // „Dzień w SALDO” inputs: nearest open statutory deadlines and the
  // overdue-receivables aggregate with the open balance computed the
  // same way as in collections (gross incl. corrections, minus
  // confirmed bank matches and manual principal allocations).
  const { rows: statutoryDeadlines } = await pool.query(
    `select d.id, d.title, d.due_date::text as due_date, c.number as case_number
       from case_deadlines d join cases c on c.id = d.case_id
      where d.organization_id = $1 and d.status = 'open' and d.kind = 'statutory'
        and c.status not in ('completed','rejected')
      order by d.due_date asc limit 5`,
    [organizationId],
  );
  const { rows: overdueRows } = await pool.query(
    `select count(*)::int as n, coalesce(sum(open_minor), 0)::bigint as total
       from (
         select greatest(
                  coalesce(i.base_gross_minor, i.gross_minor)
                  + coalesce((select sum(coalesce(c.base_gross_minor, c.gross_minor))
                                from sales_invoices c
                               where c.organization_id = i.organization_id
                                 and c.correction_root_invoice_id = i.id
                                 and c.status in ('accepted','issued_offline','imported')), 0)
                  - coalesce((select sum(t.amount_minor) from transaction_matches m
                                join bank_transactions t on t.id = m.transaction_id
                               where m.sales_invoice_id = i.id
                                 and m.status = 'confirmed' and t.amount_minor > 0), 0)
                  - coalesce((select sum((p.allocation->>'principalMinor')::bigint)
                                from collection_payments p
                               where p.sales_invoice_id = i.id), 0),
                  0) as open_minor
           from sales_invoices i
          where i.organization_id = $1
            and i.document_type in ('invoice', 'settlement')
            and i.status in ('sent', 'accepted', 'imported', 'issued_offline')
            and coalesce(i.payment_due_date, i.issue_date + 14) < current_date
       ) overdue
      where open_minor > 0`,
    [organizationId],
  );
  const overdueAgg = overdueRows[0] as { n: number; total: string } | undefined;

  const notifications = await listNotifications(pool, organizationId, userId);
  const preferences = await getNotificationPreferences(pool, organizationId, userId);
  const sms = (await signSmsStatus()).justsend;

  let forecast: Record<string, unknown> | null = null;
  try {
    const bundle = await loadTwinBundle(pool, organizationId);
    const base = bundle.forecast.scenarios.find(
      (s) => s.assumptions.id === "base",
    );
    forecast = {
      startingKnown: bundle.forecast.startingKnown,
      startingMinor: bundle.forecast.startingMinor,
      restrictedExcludedMinor: bundle.forecast.restrictedExcludedMinor,
      uncertaintyRangeMinor: bundle.forecast.uncertaintyRangeMinor,
      note: bundle.forecast.note,
      baseEndingMinor: base?.endingMinor ?? null,
      baseMinMinor: base?.minBalanceMinor ?? null,
      firstNegativeDate: base?.firstNegativeDate ?? null,
      healthScore: bundle.twin.health?.score ?? null,
      freeCashMinor: bundle.twin.cash.freeMinor,
      restrictedCashMinor: bundle.twin.cash.restrictedMinor,
    };
  } catch {
    forecast = null;
  }

  return {
    organization: { id: org.id, kind: org.kind, legalName: org.legal_name, profile },
    profiles,
    dashboard: {
      profile,
      sections: PROFILE_DASHBOARDS[profile].map((section) => ({
        ...section,
        count: counts[section.id] ?? null,
      })),
      counts,
    },
    autonomy,
    approvals: {
      items: approvals,
      // Focus mode (LUMEN+): the same items, decision-first order —
      // reordered, never filtered (pinned by tests).
      focusItems: focusQueueOrder(approvals),
      summary: summarizeApprovals(approvals),
    },
    operations,
    operationStates: OPERATION_STATE_LABELS_PL,
    cases: cases.map((r: Record<string, unknown>) => ({
      id: r.id, number: r.number, title: r.title, category: r.category,
      institution: r.institution, status: r.status, priority: r.priority,
      updatedAt: iso(r.updated_at),
    })),
    deadlines: deadlines.map((r: Record<string, unknown>) => ({
      id: r.id, title: r.title, dueDate: r.due_date, kind: r.kind,
      confirmed: r.confirmed, caseNumber: r.case_number, caseTitle: r.case_title,
    })),
    tasks: [
      ...tasks.map((r: Record<string, unknown>) => ({
        id: r.id, title: r.title, detail: r.detail, dueDate: r.due_date,
        status: r.status, source: r.source, caseNumber: null,
      })),
      ...steps.map((r: Record<string, unknown>) => ({
        id: r.id, title: r.title, detail: null, dueDate: r.due_date,
        status: r.status, source: "case-step", caseNumber: r.case_number,
      })),
    ],
    documentsToReview: documents.map((r: Record<string, unknown>) => ({
      documentId: r.document_id, status: r.status, evidenceId: r.evidence_id,
      filename: r.original_filename, createdAt: iso(r.created_at),
    })),
    findings: findings.map((r: Record<string, unknown>) => ({
      id: r.id, agentId: r.agent_id, severity: r.severity, title: r.title,
      recommendation: r.recommendation, createdAt: iso(r.created_at),
    })),
    proposals: proposals.map((r: Record<string, unknown>) => ({
      id: r.id, kind: r.kind, inputText: r.input_text, intent: r.intent,
      category: r.category, institution: r.institution,
      confidence: r.confidence, evidence: r.evidence,
      detectedDates: r.detected_dates, suggestedTitle: r.suggested_title,
      status: r.status,
      state: operationStateFor("command", r.status as string),
      documentId: r.document_id, createdCaseId: r.created_case_id,
      createdTaskId: r.created_task_id, createdAt: iso(r.created_at),
    })),
    agentHistory: agentHistory.map((r: Record<string, unknown>) => ({
      id: r.id, agentId: r.agent_id, status: r.status,
      findingsCount: r.findings_count, newFindingsCount: r.new_findings_count,
      error: r.error, startedAt: iso(r.started_at), finishedAt: r.finished_at ? iso(r.finished_at) : null,
    })),
    forecast,
    dayBrief: buildDayBrief({
      today: new Date().toISOString().slice(0, 10),
      statutoryDeadlines: statutoryDeadlines.map((r: Record<string, unknown>) => ({
        id: r.id as string,
        title: r.title as string,
        dueDate: r.due_date as string,
        caseNumber: r.case_number as string,
      })),
      approvals,
      forecast: forecast
        ? {
            startingKnown: Boolean(forecast.startingKnown),
            firstNegativeDate: (forecast.firstNegativeDate as string | null) ?? null,
            baseMinMinor: (forecast.baseMinMinor as number | null) ?? null,
            freeCashMinor: (forecast.freeCashMinor as number | null) ?? null,
          }
        : null,
      overdue: {
        count: Number(overdueAgg?.n ?? 0),
        totalOpenMinor: Number(overdueAgg?.total ?? 0),
      },
    }),
    notifications,
    notificationPreferences: preferences,
    smsStatus: sms.status,
    smsNotePl: sms.configured
      ? "SMS: JustSend skonfigurowane — wysyłka tylko za zgodą i z numerem telefonu (ustawienia integracji)."
      : "SMS: JustSend nieskonfigurowane (brak JUSTSEND_APP_KEY/JUSTSEND_SENDER) — kanał jawnie niedostępny.",
  };
}

/* ------------------------------ Commands ----------------------------- */

export async function createCommandProposal(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { text?: unknown; documentId?: unknown; kind?: unknown },
) {
  const autonomy = await autonomyState(pool, organizationId);
  const gate = autonomyGate({
    level: autonomy.level,
    enabled: true, // preparing a suggestion is allowed even with kill switch
    action: "prepare",
  });
  if (autonomy.level < 2) {
    throw new CommandError(
      403,
      `Poziom autonomii ${autonomy.level} (${AUTONOMY_LEVELS[autonomy.level].name}) nie pozwala przygotowywać propozycji. Podnieś poziom do PREPARE.`,
    );
  }
  void gate;
  let text = typeof input.text === "string" ? input.text.trim() : "";
  const documentId =
    typeof input.documentId === "string" && UUID.test(input.documentId)
      ? input.documentId
      : null;
  if (documentId) {
    const { rows } = await pool.query(
      `select d.original_filename, e.raw_text
         from documents d
         left join document_extractions e on e.document_id = d.id
        where d.organization_id = $1 and d.id = $2`,
      [organizationId, documentId],
    );
    if (!rows[0]) throw new CommandError(404, "Dokument nie istnieje w tej organizacji.");
    const docText = (rows[0].raw_text as string | null) ?? (rows[0].original_filename as string);
    text = text ? `${text}\n${docText}` : docText;
  }
  if (text.length < 3 || text.length > 8000) {
    throw new CommandError(400, "Opisz sprawę własnymi słowami (3–8000 znaków) albo wybierz dokument.");
  }
  const recognition = recognizeIntent(text);
  const kind = input.kind === "task" ? "task" : "case";
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into command_proposals
         (organization_id, created_by, kind, input_text, document_id, intent,
          category, institution, institution_kind, confidence, evidence,
          detected_dates, suggested_title)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13)
       returning id, status, created_at`,
      [
        organizationId, userId, kind, text.slice(0, 8000), documentId,
        recognition.intent, recognition.category, recognition.institution,
        recognition.institutionKind, recognition.confidence,
        JSON.stringify(recognition.evidence),
        JSON.stringify(recognition.detectedDates),
        recognition.suggestedTitle,
      ],
    );
    await audit(client, organizationId, userId, "command.proposal_created", rows[0].id, {
      intent: recognition.intent,
      confidence: String(recognition.confidence),
    });
    await client.query("commit");
    return {
      id: rows[0].id as string,
      status: rows[0].status as string,
      state: operationStateFor("command", rows[0].status as string),
      recognition,
      notePl: "To sugestia. Nic nie zostało wykonane — zatwierdź, aby utworzyć sprawę.",
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function decideCommandProposal(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { id?: unknown; decision?: unknown; title?: unknown },
) {
  const id = typeof input.id === "string" ? input.id : "";
  if (!UUID.test(id)) throw new CommandError(400, "Brak identyfikatora propozycji.");
  const decision = input.decision === "approve" ? "approve" : input.decision === "reject" ? "reject" : null;
  if (!decision) throw new CommandError(400, "Decyzja: approve albo reject.");
  const { rows } = await pool.query(
    `select * from command_proposals where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  const proposal = rows[0] as Record<string, unknown> | undefined;
  if (!proposal) throw new CommandError(404, "Propozycja nie istnieje.");
  if (proposal.status !== "awaiting_approval" && proposal.status !== "suggested") {
    throw new CommandError(409, "Propozycja została już rozstrzygnięta.");
  }
  if (decision === "reject") {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `update command_proposals set status='rejected', decided_by=$3,
                decided_at=now(), updated_at=now()
          where organization_id=$1 and id=$2`,
        [organizationId, id, userId],
      );
      await audit(client, organizationId, userId, "command.proposal_rejected", id);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    return { id, status: "rejected" };
  }
  const title =
    (typeof input.title === "string" && input.title.trim()) ||
    (proposal.suggested_title as string);
  let createdCaseId: string | null = null;
  let createdTaskId: string | null = null;
  if (proposal.kind === "task") {
    const { rows: taskRows } = await pool.query(
      `insert into command_tasks (organization_id, title, detail, created_by)
       values ($1,$2,$3,$4) returning id`,
      [organizationId, title, proposal.input_text, userId],
    );
    createdTaskId = taskRows[0].id as string;
  } else {
    const created = await createCase(pool, organizationId, userId, {
      title,
      category: proposal.category as string,
      institution: (proposal.institution as string | null) ?? null,
      institutionKind: (proposal.institution_kind as string | null) ?? null,
      summary: proposal.input_text as string,
    });
    createdCaseId = created.id;
    if (proposal.document_id) {
      await pool.query(
        `insert into case_documents (organization_id, case_id, document_id, role)
         values ($1,$2,$3,'source') on conflict do nothing`,
        [organizationId, createdCaseId, proposal.document_id],
      );
    }
    const dates = (proposal.detected_dates as string[]) ?? [];
    const future = dates.filter((d) => d >= new Date().toISOString().slice(0, 10));
    if (future.length > 0) {
      await pool.query(
        `insert into case_deadlines
           (organization_id, case_id, title, due_date, kind, confirmed, source, created_by)
         values ($1,$2,$3,$4,'predicted',false,$5,$6)`,
        [
          organizationId, createdCaseId,
          "Termin wykryty w poleceniu — potwierdź",
          future[0],
          "COMMAND CENTER: data z tekstu, niezweryfikowana",
          userId,
        ],
      );
    }
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update command_proposals
          set status='confirmed', created_case_id=$3, created_task_id=$4,
              decided_by=$5, decided_at=now(), updated_at=now()
        where organization_id=$1 and id=$2`,
      [organizationId, id, createdCaseId, createdTaskId, userId],
    );
    await audit(client, organizationId, userId, "command.proposal_approved", id, {
      caseId: createdCaseId ?? "",
      taskId: createdTaskId ?? "",
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return { id, status: "confirmed", createdCaseId, createdTaskId };
}

export async function completeTask(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: { id?: unknown; status?: unknown },
) {
  const id = typeof input.id === "string" ? input.id : "";
  if (!UUID.test(id)) throw new CommandError(400, "Brak identyfikatora zadania.");
  const status = ["pending", "in_progress", "done", "blocked", "skipped"].includes(
    input.status as string,
  )
    ? (input.status as string)
    : "done";
  const { rows } = await pool.query(
    `update command_tasks
        set status=$3, completed_at = case when $3='done' then now() else null end,
            updated_at=now()
      where organization_id=$1 and id=$2 returning id, status`,
    [organizationId, id, status],
  );
  if (!rows[0]) {
    const { rows: stepRows } = await pool.query(
      `update case_steps
          set status=$3, completed_at = case when $3='done' then now() else null end,
              updated_at=now()
        where organization_id=$1 and id=$2 returning id, status`,
      [organizationId, id, status],
    );
    if (!stepRows[0]) throw new CommandError(404, "Zadanie nie istnieje.");
    return { id, status, source: "case-step" };
  }
  void userId;
  return { id, status, source: "command" };
}

/* --------------------- Autonomy / profiles --------------------------- */

export async function setAutonomyLevel(
  pool: Pool,
  organizationId: string,
  userId: string,
  level: unknown,
) {
  const value = Number(level);
  if (!Number.isInteger(value) || value < 0 || value > 5) {
    throw new CommandError(400, "Poziom autonomii: liczba całkowita 0–5.");
  }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into autonomy_settings (organization_id, autonomy_level, updated_by)
       values ($1,$2,$3)
       on conflict (organization_id) do update
         set autonomy_level = excluded.autonomy_level,
             updated_by = excluded.updated_by, updated_at = now()`,
      [organizationId, value, userId],
    );
    await audit(client, organizationId, userId, "command.autonomy_level", organizationId, {
      level: String(value),
      name: AUTONOMY_LEVELS[value].name,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return autonomyState(pool, organizationId);
}

export async function setKillSwitch(
  pool: Pool,
  organizationId: string,
  userId: string,
  enabled: unknown,
) {
  if (typeof enabled !== "boolean") {
    throw new CommandError(400, "Kill switch: enabled true/false.");
  }
  await setAutonomySettings(pool, {
    organizationId,
    actorUserId: userId,
    enabled,
    pauseReason: enabled ? null : "Kill switch z COMMAND CENTER",
  });
  return autonomyState(pool, organizationId);
}

export async function revokeMandateFromCommand(
  pool: Pool,
  organizationId: string,
  userId: string,
  mandateId: unknown,
) {
  if (typeof mandateId !== "string" || !UUID.test(mandateId)) {
    throw new CommandError(400, "Brak identyfikatora mandatu.");
  }
  const result = await setMandateStatus(pool, {
    organizationId,
    mandateId,
    actorUserId: userId,
    status: "revoked",
    reason: "Odwołany z COMMAND CENTER",
  });
  if (!result) throw new CommandError(404, "Mandat nie istnieje.");
  return autonomyState(pool, organizationId);
}

export async function switchProfile(
  pool: Pool,
  userId: string,
  organizationId: unknown,
) {
  if (typeof organizationId !== "string" || !UUID.test(organizationId)) {
    throw new CommandError(400, "Wybierz profil (organizację).");
  }
  const { rows } = await pool.query(
    `select 1 from memberships where user_id = $1 and organization_id = $2`,
    [userId, organizationId],
  );
  if (!rows[0]) throw new CommandError(404, "Profil nie istnieje dla tego użytkownika.");
  await pool.query(
    `insert into user_active_organization (user_id, organization_id)
     values ($1,$2)
     on conflict (user_id) do update
       set organization_id = excluded.organization_id, updated_at = now()`,
    [userId, organizationId],
  );
  return { activeOrganizationId: organizationId, profiles: await profilesForUser(pool, userId) };
}

/* --------------------------- Notifications --------------------------- */

export async function getNotificationPreferences(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<NotificationPreferences & { smsStatus: string }> {
  const { rows } = await pool.query(
    `select * from notification_preferences
      where organization_id = $1 and user_id = $2`,
    [organizationId, userId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  const smsStatus = (await signSmsStatus()).justsend.status;
  if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES, smsStatus };
  return {
    inApp: row.in_app as boolean,
    email: row.email as boolean,
    push: row.push as boolean,
    sms: row.sms as boolean,
    quietFromHour: Number(row.quiet_from_hour),
    quietToHour: Number(row.quiet_to_hour),
    cooldownMinutes: Number(row.cooldown_minutes),
    minPriority: row.min_priority as NotificationPriority,
    digestEnabled: (row.digest_enabled as boolean | null) ?? false,
    digestHour: Number(row.digest_hour ?? 8),
    breakQuietCategories: (row.break_quiet_categories as string[] | null) ??
      [...DEFAULT_NOTIFICATION_PREFERENCES.breakQuietCategories],
    smsStatus,
  };
}

export async function setNotificationPreferences(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: Record<string, unknown>,
) {
  const current = await getNotificationPreferences(pool, organizationId, userId);
  const bool = (key: string, fallback: boolean) =>
    typeof input[key] === "boolean" ? (input[key] as boolean) : fallback;
  const hour = (key: string, fallback: number) => {
    const value = Number(input[key]);
    return Number.isInteger(value) && value >= 0 && value <= 23 ? value : fallback;
  };
  const cooldown = Number(input.cooldownMinutes);
  const digestHour = Number(input.digestHour);
  const breakCats = Array.isArray(input.breakQuietCategories)
    ? (input.breakQuietCategories as unknown[]).filter(
        (value): value is string =>
          typeof value === "string" &&
          ["statutory_deadline", "approval", "security", "finding", "digest", "general"].includes(value),
      )
    : current.breakQuietCategories;
  const prefs: NotificationPreferences = {
    inApp: bool("inApp", current.inApp),
    email: bool("email", current.email),
    push: bool("push", current.push),
    sms: bool("sms", current.sms),
    quietFromHour: hour("quietFromHour", current.quietFromHour),
    quietToHour: hour("quietToHour", current.quietToHour),
    cooldownMinutes:
      Number.isInteger(cooldown) && cooldown >= 0 && cooldown <= 10080
        ? cooldown
        : current.cooldownMinutes,
    minPriority: ["low", "normal", "high", "critical"].includes(input.minPriority as string)
      ? (input.minPriority as NotificationPriority)
      : current.minPriority,
    digestEnabled: bool("digestEnabled", current.digestEnabled),
    digestHour:
      Number.isInteger(digestHour) && digestHour >= 0 && digestHour <= 23
        ? digestHour
        : current.digestHour,
    breakQuietCategories: breakCats,
  };
  await pool.query(
    `insert into notification_preferences
       (organization_id, user_id, in_app, email, push, sms, quiet_from_hour,
        quiet_to_hour, cooldown_minutes, min_priority, digest_enabled,
        digest_hour, break_quiet_categories)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     on conflict (organization_id, user_id) do update set
       in_app=excluded.in_app, email=excluded.email, push=excluded.push,
       sms=excluded.sms, quiet_from_hour=excluded.quiet_from_hour,
       quiet_to_hour=excluded.quiet_to_hour,
       cooldown_minutes=excluded.cooldown_minutes,
       min_priority=excluded.min_priority,
       digest_enabled=excluded.digest_enabled,
       digest_hour=excluded.digest_hour,
       break_quiet_categories=excluded.break_quiet_categories,
       updated_at=now()`,
    [
      organizationId, userId, prefs.inApp, prefs.email, prefs.push, prefs.sms,
      prefs.quietFromHour, prefs.quietToHour, prefs.cooldownMinutes,
      prefs.minPriority, prefs.digestEnabled, prefs.digestHour,
      prefs.breakQuietCategories,
    ],
  );
  return getNotificationPreferences(pool, organizationId, userId);
}

export async function listNotifications(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  const { rows } = await pool.query(
    `select id, dedupe_key, priority, category, title, body, href, status,
            suppressed_reason, channels, created_at, read_at
       from notifications
      where organization_id = $1 and user_id = $2
      order by created_at desc limit 30`,
    [organizationId, userId],
  );
  return rows.map((r: Record<string, unknown>) => ({
    id: r.id, dedupeKey: r.dedupe_key, priority: r.priority,
    category: r.category, title: r.title,
    body: r.body, href: r.href, status: r.status,
    suppressedReason: r.suppressed_reason, channels: r.channels,
    createdAt: iso(r.created_at), readAt: r.read_at ? iso(r.read_at) : null,
  }));
}

function hourWarsaw(now = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Warsaw",
      hour: "2-digit",
      hour12: false,
    }).format(now),
  ) % 24;
}

/**
 * Generate notifications from real signals (deadlines, critical
 * findings, approvals). Dedupe + cooldown + quiet hours decide; every
 * channel records its honest delivery status.
 */
export async function refreshNotifications(
  pool: Pool,
  organizationId: string,
  userId: string,
) {
  const prefs = await getNotificationPreferences(pool, organizationId, userId);
  const signals: {
    dedupeKey: string;
    priority: NotificationPriority;
    category: NotificationCategory;
    title: string;
    body: string;
    href: string;
  }[] = [];
  const { rows: deadlines } = await pool.query(
    `select d.id, d.title, d.due_date::text as due_date, d.kind, c.number
       from case_deadlines d join cases c on c.id = d.case_id
      where d.organization_id = $1 and d.status = 'open'
        and d.due_date <= current_date + 7
      order by d.due_date asc limit 20`,
    [organizationId],
  );
  for (const row of deadlines as Record<string, unknown>[]) {
    const overdue = (row.due_date as string) < new Date().toISOString().slice(0, 10);
    signals.push({
      dedupeKey: `deadline:${row.id}:${row.due_date}`,
      priority: overdue ? "critical" : "high",
      category: categoryForDeadlineKind(row.kind as string),
      title: overdue ? "Termin minął" : "Zbliża się termin",
      body: `${row.number}: ${row.title} — ${row.due_date} (${row.kind})`,
      href: "/cases",
    });
  }
  const { rows: findings } = await pool.query(
    `select id, title, severity from agent_findings
      where organization_id = $1 and status = 'open' and severity = 'critical'
      order by created_at desc limit 10`,
    [organizationId],
  );
  for (const row of findings as Record<string, unknown>[]) {
    signals.push({
      dedupeKey: `finding:${row.id}`,
      priority: "critical",
      category: "finding",
      title: "Krytyczne ustalenie agenta",
      body: row.title as string,
      href: "/agents",
    });
  }
  const approvals = await approvalQueue(pool, organizationId);
  if (approvals.length > 0) {
    signals.push({
      dedupeKey: `approvals:${approvals.length}:${approvals[0].id}`,
      priority: "normal",
      category: "approval",
      title: "Oczekujące zatwierdzenia",
      body: `W kolejce: ${approvals.length} pozycji wymaga decyzji.`,
      href: "/command",
    });
  }

  const emailCfg = smtpConfig();
  const pushCfg = pushConfig();
  const smsConfigured = (await signSmsStatus()).justsend.configured;
  const { rows: userRows } = await pool.query(
    `select email from users where id = $1`,
    [userId],
  );
  const userEmail = userRows[0]?.email as string | undefined;
  let created = 0;
  let suppressed = 0;
  for (const signal of signals) {
    const { rows: last } = await pool.query(
      `select extract(epoch from (now() - max(created_at))) / 60 as minutes
         from notifications
        where organization_id = $1 and user_id = $2 and dedupe_key = $3
          and status <> 'suppressed'`,
      [organizationId, userId, signal.dedupeKey],
    );
    const minutesAgo =
      last[0]?.minutes == null ? null : Number(last[0].minutes);
    const breaksQuiet = categoryBreaksQuiet(
      signal.category,
      prefs.breakQuietCategories,
    );
    const decision = notificationDecision({
      priority: signal.priority,
      prefs,
      hourWarsaw: hourWarsaw(),
      lastSameDedupeMinutesAgo: minutesAgo,
      emailConfigured: Boolean(emailCfg),
      pushConfigured: pushCfg.configured,
      smsConfigured,
      categoryBreaksQuiet: breaksQuiet,
    });
    const channels: { channel: string; status: string }[] = decision.channels.map(
      (c) => ({ channel: c.channel, status: c.status }),
    );
    // LUMEN+ digest: with the daily digest on, non-critical signals
    // that do not break quiet hours are batched — in-app still lands
    // immediately, external channels wait for the one daily digest
    // instead of serial alerts. Their status says "digest", honestly.
    if (
      prefs.digestEnabled &&
      decision.deliver &&
      signal.priority !== "critical" &&
      !breaksQuiet
    ) {
      for (const channel of channels) {
        if (channel.channel !== "in_app" && channel.status === "deliver") {
          channel.status = "digest";
        }
      }
    }
    if (decision.deliver) {
      for (const channel of channels) {
        if (channel.status !== "deliver") continue;
        if (channel.channel === "in_app") channel.status = "delivered";
        if (channel.channel === "email" && emailCfg && userEmail) {
          try {
            const transport = nodemailer.createTransport({
              host: emailCfg.host,
              port: emailCfg.port,
              secure: emailCfg.secure,
              auth: emailCfg.user
                ? { user: emailCfg.user, pass: emailCfg.pass ?? undefined }
                : undefined,
            });
            const info = await transport.sendMail({
              from: emailCfg.from,
              to: userEmail,
              subject: `SALDO: ${signal.title}`,
              text: signal.body,
            });
            channel.status = info.messageId ? "delivered" : "failed";
          } catch {
            channel.status = "failed";
          }
        }
        if (channel.channel === "push" && pushCfg.configured) {
          try {
            const result = await sendPushToUser(pool, userId, {
              title: `SALDO: ${signal.title}`,
              body: signal.body,
              url: signal.href,
            });
            channel.status = result.sent > 0 ? "delivered" : "failed";
          } catch {
            channel.status = "failed";
          }
        }
      }
    }
    const inserted = await pool.query(
      `insert into notifications
         (organization_id, user_id, dedupe_key, priority, category, title,
          body, href, status, suppressed_reason, channels)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
       returning id`,
      [
        organizationId, userId, signal.dedupeKey, signal.priority,
        signal.category,
        signal.title, signal.body, signal.href,
        decision.deliver ? "unread" : "suppressed",
        decision.suppressedReasonPl,
        JSON.stringify(channels),
      ],
    );
    // SMS after the notification row exists, so sms_messages can link
    // to it; delivery truth arrives later via the JustSend postback.
    const smsChannel = channels.find((c) => c.channel === "sms");
    if (decision.deliver && smsChannel?.status === "deliver") {
      try {
        const smsResult = await sendSmsNotification(
          pool,
          organizationId,
          userId,
          {
            templateKind: signal.priority === "critical" ? "critical" : "deadline",
            title: signal.title,
            notificationId: inserted.rows[0].id as string,
          },
        );
        smsChannel.status =
          smsResult.status === "sent"
            ? "sent"
            : smsResult.status === "skipped_no_consent"
              ? "skipped_no_consent"
              : smsResult.status;
      } catch {
        smsChannel.status = "failed";
      }
      await pool.query(
        `update notifications set channels = $2::jsonb where id = $1`,
        [inserted.rows[0].id, JSON.stringify(channels)],
      );
    }
    if (decision.deliver) created += 1;
    else suppressed += 1;
  }
  return {
    created,
    suppressed,
    notifications: await listNotifications(pool, organizationId, userId),
  };
}

export async function markNotificationRead(
  pool: Pool,
  organizationId: string,
  userId: string,
  id: unknown,
) {
  if (typeof id !== "string" || !UUID.test(id)) {
    throw new CommandError(400, "Brak identyfikatora powiadomienia.");
  }
  const { rows } = await pool.query(
    `update notifications set status='read', read_at=now()
      where organization_id=$1 and user_id=$2 and id=$3
      returning id, status`,
    [organizationId, userId, id],
  );
  if (!rows[0]) throw new CommandError(404, "Powiadomienie nie istnieje.");
  return { id, status: "read" };
}
