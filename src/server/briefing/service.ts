import type { Pool } from "pg";
import {
  buildBriefing,
  DEFAULT_BRIEFING_SETTINGS,
  isBriefingDue,
  localDateInTimezone,
  renderBriefingHtml,
  renderBriefingMarkdown,
  validateBriefingSettings,
  type Briefing,
  type BriefingSettings,
  type TwinSummary,
} from "@/domain/briefing";
import { appendAudit } from "@/server/audit";
import { recordForecastPrediction } from "@/server/agents/experiences";
import { complete } from "@/server/ai/service";
import { loadBackupAlert } from "@/server/backup/service";
import { loadBillingAlert } from "@/server/billing/service";
import { loadWeeklyLearningLines } from "@/server/learning/service";
import { loadCeoPrioritiesForBriefing } from "@/server/strategy/service";
import { loadTwinBundle } from "@/server/twin/service";
import { listDeadlines } from "@/server/ngo/service";
import { sendBriefingEmail, smtpConfigured } from "./email";
import { emitWebhookEvent } from "@/server/publicApi/service";
import { sendPushToOrganization } from "@/server/push/service";
import { translatePhrase } from "@/domain/phrase";

/**
 * Daily Briefing service: deterministic generation from the twin bundle,
 * idempotent per (organization, local date), optional AI summary on
 * aggregates only, in-app delivery always and email when SMTP is
 * configured. Generation and delivery are audited; an SMTP failure never
 * deletes the briefing.
 */

export interface BriefingRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly date: string;
  readonly timezone: string;
  readonly status: string;
  readonly headline: string;
  readonly content: Briefing;
  readonly markdown: string;
  readonly deliveryChannel: string;
  readonly deliveryError: string | null;
  readonly generatedAt: string;
  readonly deliveredAt: string | null;
}

interface BriefingRow {
  id: string;
  organization_id: string;
  briefing_date: string;
  timezone: string;
  status: string;
  headline: string;
  content: Briefing;
  markdown: string;
  delivery_channel: string;
  delivery_error: string | null;
  generated_at: string | Date;
  delivered_at: string | Date | null;
}

function toRecord(row: BriefingRow): BriefingRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    date: String(row.briefing_date).slice(0, 10),
    timezone: row.timezone,
    status: row.status,
    headline: row.headline,
    content: row.content,
    markdown: row.markdown,
    deliveryChannel: row.delivery_channel,
    deliveryError: row.delivery_error,
    generatedAt: new Date(row.generated_at).toISOString(),
    deliveredAt: row.delivered_at
      ? new Date(row.delivered_at).toISOString()
      : null,
  };
}

const BRIEFING_COLUMNS = `id, organization_id, briefing_date::text as briefing_date,
  timezone, status, headline, content, markdown, delivery_channel,
  delivery_error, generated_at, delivered_at`;

export async function getBriefingSettings(
  pool: Pool,
  organizationId: string,
): Promise<BriefingSettings & { smtpConfigured: boolean }> {
  const { rows } = await pool.query(
    `select enabled, local_time, timezone, channels
       from briefing_settings where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as
    | {
        enabled: boolean;
        local_time: string;
        timezone: string;
        channels: ("in_app" | "email")[];
      }
    | undefined;
  const settings = row
    ? {
        enabled: row.enabled,
        localTime: row.local_time,
        timezone: row.timezone,
        channels: row.channels,
      }
    : DEFAULT_BRIEFING_SETTINGS;
  return { ...settings, smtpConfigured: smtpConfigured() };
}

export async function saveBriefingSettings(
  pool: Pool,
  organizationId: string,
  actorUserId: string,
  input: unknown,
): Promise<
  | { ok: true; settings: BriefingSettings & { smtpConfigured: boolean } }
  | { ok: false; errors: Record<string, string> }
> {
  const body =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>)
      : {};
  const validated = validateBriefingSettings(body);
  if (!validated.ok) return validated;
  const { enabled, localTime, timezone, channels } = validated.value;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into briefing_settings
         (organization_id, enabled, local_time, timezone, channels, updated_by)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (organization_id) do update set
         enabled = excluded.enabled,
         local_time = excluded.local_time,
         timezone = excluded.timezone,
         channels = excluded.channels,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [
        organizationId,
        enabled,
        localTime,
        timezone,
        JSON.stringify(channels),
        actorUserId,
      ],
    );
    await appendAudit(client, {
      organizationId,
      actor: actorUserId,
      action: "briefing.settings_updated",
      subject: organizationId,
      occurredAt: new Date().toISOString(),
      details: { enabled: String(enabled), localTime, timezone },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return {
    ok: true,
    settings: { ...validated.value, smtpConfigured: smtpConfigured() },
  };
}

const ACTION_LABELS: Record<string, string> = {
  "agents.run": "przebiegi agentów",
  "integration.ksef.synced": "synchronizacje KSeF",
  "banking.sync.completed": "synchronizacje banku",
  "banking.statement.imported": "importy wyciągów bankowych",
  "document.received": "przyjęte dokumenty",
  "document.extraction.confirmed": "potwierdzone ekstrakcje dokumentów",
  "invoice.created": "utworzone faktury",
  "invoice.sent": "wysłane faktury do KSeF",
  "invoice.upo_stored": "zapisane UPO",
  "tax.obligations_generated": "wygenerowane kalendarze podatkowe",
};

async function loadActivity(pool: Pool, organizationId: string) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [audit, runs, documents, invoices, transactions] = await Promise.all([
    pool.query(
      `select action, count(*)::int as count from audit_events
        where organization_id = $1 and occurred_at >= $2
        group by action order by count desc`,
      [organizationId, since],
    ),
    pool.query(
      `select agent_id, status, new_findings_count from agent_runs
        where organization_id = $1 and started_at >= $2
        order by started_at`,
      [organizationId, since],
    ),
    pool.query(
      `select count(*)::int as count from documents
        where organization_id = $1 and received_at >= $2`,
      [organizationId, since],
    ),
    pool.query(
      `select count(*)::int as count from sales_invoices
        where organization_id = $1 and created_at >= $2`,
      [organizationId, since],
    ),
    pool.query(
      `select count(*)::int as count from bank_transactions
        where organization_id = $1 and created_at >= $2`,
      [organizationId, since],
    ),
  ]);

  const lines: string[] = [];
  for (const run of runs.rows as {
    agent_id: string;
    status: string;
    new_findings_count: number;
  }[]) {
    lines.push(
      run.status === "completed"
        ? `Agent ${run.agent_id.toUpperCase()} zakończył analizę: ${run.new_findings_count} nowych ustaleń.`
        : `Agent ${run.agent_id.toUpperCase()} zakończył przebieg ze statusem ${run.status}.`,
    );
  }
  for (const row of audit.rows as { action: string; count: number }[]) {
    const label = ACTION_LABELS[row.action];
    if (!label || row.action === "agents.run") continue;
    lines.push(`${label}: ${row.count}.`);
  }
  return {
    lines,
    newDocuments: Number((documents.rows[0] as { count: number }).count),
    newInvoices: Number((invoices.rows[0] as { count: number }).count),
    newTransactions: Number(
      (transactions.rows[0] as { count: number }).count,
    ),
  };
}

async function maybeAiSummary(
  pool: Pool,
  organizationId: string,
  actorUserId: string | null,
  briefing: Briefing,
): Promise<Briefing> {
  if (!actorUserId) return briefing;
  try {
    const aggregates = briefing.sections
      .map(
        (section) =>
          `${section.title}:\n${section.items.map((i) => `- ${i.text}`).join("\n")}`,
      )
      .join("\n\n");
    const result = await complete(pool, {
      organizationId,
      actorUserId,
      taskClass: "classification",
      sensitivity: "confidential-financial",
      messages: [
        {
          role: "system",
          content:
            "Jesteś analitykiem SALDO. Podsumuj briefing w 3 zdaniach po polsku. Używaj wyłącznie liczb z treści; nie wymyślaj danych ani rekomendacji finansowych wykraczających poza treść.",
        },
        { role: "user", content: aggregates },
      ],
      maxCompletionTokens: 300,
    });
    return {
      ...briefing,
      aiSummary: { text: result.content, verified: false },
    };
  } catch {
    // No provider / budget / provider error: the deterministic briefing
    // stands on its own, without an AI summary.
    return briefing;
  }
}

export async function generateBriefing(
  pool: Pool,
  input: {
    organizationId: string;
    /** Null for cron-triggered generation. */
    actorUserId: string | null;
    force?: boolean;
    explainWithAi?: boolean;
    now?: Date;
  },
): Promise<{ briefing: BriefingRecord; created: boolean }> {
  const settings = await getBriefingSettings(pool, input.organizationId);
  const now = input.now ?? new Date();
  const date = localDateInTimezone(now, settings.timezone);

  if (!input.force) {
    const { rows } = await pool.query(
      `select ${BRIEFING_COLUMNS} from briefings
        where organization_id = $1 and briefing_date = $2`,
      [input.organizationId, date],
    );
    if (rows[0]) {
      return { briefing: toRecord(rows[0] as BriefingRow), created: false };
    }
  }

  const [org, bundle, activity, findings, reviewQueue, previous] =
    await Promise.all([
      pool.query(`select legal_name, language from organizations where id = $1`, [
        input.organizationId,
      ]),
      loadTwinBundle(pool, input.organizationId, { asOf: date }),
      loadActivity(pool, input.organizationId),
      pool.query(
        `select agent_id, severity, title, recommendation, status
           from agent_findings
          where organization_id = $1 and status = 'open'
          order by case severity when 'critical' then 0 when 'warning' then 1 else 2 end,
                   created_at desc
          limit 20`,
        [input.organizationId],
      ),
      pool.query(
        `select count(*)::int as count from document_extractions
          where organization_id = $1
            and status in ('needs_review', 'needs_ocr_provider', 'extracted')`,
        [input.organizationId],
      ),
      pool.query(
        `select content from briefings
          where organization_id = $1 and briefing_date < $2
          order by briefing_date desc limit 1`,
        [input.organizationId, date],
      ),
    ]);

  // Rising costs: last 30d vs previous 30d per category, >30% and >100 zł.
  const { rows: costRows } = await pool.query(
    `select category,
            sum(-amount_minor) filter (
              where booking_date > $2::date - interval '30 days') as current_minor,
            sum(-amount_minor) filter (
              where booking_date <= $2::date - interval '30 days'
                and booking_date > $2::date - interval '60 days') as previous_minor
       from bank_transactions
      where organization_id = $1 and amount_minor < 0
        and booking_date > $2::date - interval '60 days'
        and booking_date <= $2::date
      group by category`,
    [input.organizationId, date],
  );
  const risingCosts = (
    costRows as {
      category: string;
      current_minor: string | null;
      previous_minor: string | null;
    }[]
  )
    .map((row) => ({
      category: row.category,
      currentMinor: Number(row.current_minor ?? 0),
      previousMinor: Number(row.previous_minor ?? 0),
    }))
    .filter(
      (row) =>
        row.previousMinor > 0 &&
        row.currentMinor > row.previousMinor * 1.3 &&
        row.currentMinor - row.previousMinor > 10000,
    )
    .sort((a, b) => b.currentMinor - a.currentMinor);

  const previousSummary =
    (previous.rows[0] as { content: Briefing } | undefined)?.content
      ?.summary ?? null;

  let briefing = buildBriefing({
    organizationName:
      (org.rows[0] as { legal_name: string } | undefined)?.legal_name ??
      "Organizacja",
    language:
      (org.rows[0] as { language: string | null } | undefined)?.language ===
      "en"
        ? "en"
        : "pl",
    date,
    timezone: settings.timezone,
    twin: bundle.twin,
    forecast: bundle.forecast,
    previous: previousSummary as TwinSummary | null,
    activity,
    findings: (
      findings.rows as {
        agent_id: string;
        severity: "info" | "warning" | "critical";
        title: string;
        recommendation: string;
        status: string;
      }[]
    ).map((row) => ({
      agentId: row.agent_id,
      severity: row.severity,
      title: row.title,
      recommendation: row.recommendation,
      status: row.status,
    })),
    grantDeadlines: await listDeadlines(pool, input.organizationId).catch(
      () => [],
    ),
    monthlyReports: await pool
      .query(
        `select period_start::text as period_start from reports
          where organization_id = $1 and kind = 'monthly'
            and generated_at > now() - interval '36 hours'
          order by generated_at desc limit 1`,
        [input.organizationId],
      )
      .then((result) =>
        (result.rows as { period_start: string }[]).map((row) => ({
          periodLabel: row.period_start.slice(0, 7),
        })),
      )
      .catch(() => []),
    jpk: bundle.extras.tax?.jpk ?? null,
    statementReadiness: bundle.extras.statements ?? null,
    annualTaxReadiness: bundle.extras.annualTax ?? null,
    collections: bundle.extras.collections ?? null,
    sales: bundle.extras.sales
      ? {
          expiringOffers: bundle.extras.sales.expiringOffers.map((o) => ({
            number: o.number, validUntil: o.validUntil,
          })),
          overdueOrders: bundle.extras.sales.overdueOrders.length,
          backlogNetMinor: bundle.extras.sales.backlogNetMinor,
        }
      : null,
    obligations: (bundle.extras.tax?.obligations ?? []).map((o) => ({
      title: o.title,
      period: o.period,
      dueDate: o.dueDate,
      status: o.status,
      estimatedAmountMinor: o.estimatedAmountMinor,
    })),
    scoutSignals: (bundle.extras.scout?.signals ?? []).map((signal) => ({
      title: signal.title,
      estimatedValueMinor: signal.estimatedValueMinor,
    })),
    legalDeadlines: (bundle.extras.legal?.obligations ?? [])
      .filter(
        (o) =>
          o.dueDate !== null &&
          (o.status === "overdue" || o.status === "due-soon") &&
          o.kind !== "jpk-v7-reference" &&
          o.kind !== "zus-reference",
      )
      .map((o) => ({
        title: o.title,
        dueDate: o.dueDate as string,
        status: o.status,
      })),
    ceoPriorities: await loadCeoPrioritiesForBriefing(
      pool,
      input.organizationId,
    ).catch(() => []),
    operatorAlerts: await pool
      .query(
        `select kind, status, error from operator_tasks
          where organization_id = $1 and status in ('failed', 'blocked')
            and created_at > now() - interval '36 hours'
          order by created_at desc limit 5`,
        [input.organizationId],
      )
      .then((result) =>
        (
          result.rows as {
            kind: string;
            status: string;
            error: string | null;
          }[]
        ).map((row) => ({
          kind: row.kind,
          status: row.status,
          error: row.error,
        })),
      )
      .catch(() => []),
    backupAlert: await loadBackupAlert(pool, now).catch(() => null),
    // Dynamic import: autonomy enqueues OPERATOR tasks and OPERATOR
    // generates briefings, so a static cycle would exist.
    autonomy: await import("@/server/autonomy/service")
      .then((m) =>
        m.loadAutonomyBriefingSignals(pool, input.organizationId, now),
      )
      .catch(() => null),
    billingAlert: await loadBillingAlert(pool, input.organizationId).catch(
      () => null,
    ),
    // Weekly LEARNING report rides the Monday briefing.
    learningWeekly:
      new Date(`${date}T12:00:00Z`).getUTCDay() === 1
        ? await loadWeeklyLearningLines(pool, input.organizationId, now).catch(
            () => [],
          )
        : [],
    reviewQueueCount: Number(
      (reviewQueue.rows[0] as { count: number }).count,
    ),
    needsReconciliationCount: bundle.extras.problematicInvoices.filter(
      (i) => i.status === "needs_reconciliation",
    ).length,
    risingCosts,
  });

  if (input.explainWithAi) {
    briefing = await maybeAiSummary(
      pool,
      input.organizationId,
      input.actorUserId,
      briefing,
    );
  }
  const markdown = renderBriefingMarkdown(briefing);

  const client = await pool.connect();
  let record: BriefingRecord;
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into briefings
         (organization_id, briefing_date, timezone, status, headline,
          content, markdown, delivery_channel)
       values ($1, $2, $3, 'generated', $4, $5, $6, 'in_app')
       on conflict (organization_id, briefing_date) do update set
         timezone = excluded.timezone,
         status = 'generated',
         headline = excluded.headline,
         content = excluded.content,
         markdown = excluded.markdown,
         delivery_error = null,
         generated_at = now(),
         delivered_at = null
       returning ${BRIEFING_COLUMNS}`,
      [
        input.organizationId,
        date,
        settings.timezone,
        briefing.headline,
        JSON.stringify(briefing),
        markdown,
      ],
    );
    record = toRecord(rows[0] as BriefingRow);
    // Collective learning: store the 30-day forecast prediction so its
    // calibration can be scored against the actual balance later.
    await recordForecastPrediction(client, input.organizationId, bundle.forecast);
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId ?? "cron",
      action: input.force
        ? "briefing.regenerated"
        : "briefing.generated",
      subject: record.id,
      occurredAt: new Date().toISOString(),
      details: { date, timezone: settings.timezone },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  // Delivery: in-app is the record itself; email is best-effort on top.
  if (settings.channels.includes("email")) {
    try {
      const { rows: recipients } = await pool.query(
        `select u.email from memberships m
           join users u on u.id = m.user_id
          where m.organization_id = $1 and m.role in ('owner', 'admin')`,
        [input.organizationId],
      );
      await sendBriefingEmail({
        recipients: recipients.map((r) => r.email as string),
        subject: `SALDO Daily Briefing — ${briefing.organizationName} (${date})`,
        markdown,
        html: renderBriefingHtml(briefing),
      });
      const { rows } = await pool.query(
        `update briefings
            set status = 'delivered', delivery_channel = 'email',
                delivered_at = now(), delivery_error = null
          where id = $1
          returning ${BRIEFING_COLUMNS}`,
        [record.id],
      );
      record = toRecord(rows[0] as BriefingRow);
      await auditDelivery(pool, input, record, "briefing.delivered", {
        channel: "email",
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Błąd dostawy email.";
      const { rows } = await pool.query(
        `update briefings set delivery_error = $2 where id = $1
          returning ${BRIEFING_COLUMNS}`,
        [record.id, message],
      );
      record = toRecord(rows[0] as BriefingRow);
      await auditDelivery(pool, input, record, "briefing.delivery_failed", {
        channel: "email",
        error: message.slice(0, 200),
      });
    }
  }

  await emitWebhookEvent(pool, {
    organizationId: input.organizationId,
    type: "briefing.ready",
    data: { briefingId: record.id, date, headline: briefing.headline },
  });
  // Web Push to owners/admins who consented on a device. The payload
  // is deliberately generic: no amounts or findings on a lock screen.
  // Unconfigured VAPID is a no-op inside the push service.
  try {
    const { rows } = await pool.query(
      "select language from organizations where id = $1",
      [input.organizationId],
    );
    const language =
      (rows[0] as { language?: string } | undefined)?.language === "en"
        ? "en"
        : "pl";
    await sendPushToOrganization(pool, input.organizationId, {
      title: translatePhrase(language, "SALDO — briefing gotowy"),
      body: translatePhrase(
        language,
        "Otwórz SALDO, aby zobaczyć dzisiejszy briefing.",
      ),
      url: "/briefing",
      tag: `saldo-briefing-${date}`,
    });
  } catch {
    // Push is best-effort; the briefing record is the delivery.
  }
  return { briefing: record, created: true };
}

async function auditDelivery(
  pool: Pool,
  input: { organizationId: string; actorUserId: string | null },
  record: BriefingRecord,
  action: string,
  details: Record<string, string>,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId ?? "cron",
      action,
      subject: record.id,
      occurredAt: new Date().toISOString(),
      details,
    });
    await client.query("commit");
  } catch {
    await client.query("rollback").catch(() => undefined);
  } finally {
    client.release();
  }
}

export async function getTodayBriefing(
  pool: Pool,
  organizationId: string,
  now: Date = new Date(),
): Promise<BriefingRecord | null> {
  const settings = await getBriefingSettings(pool, organizationId);
  const date = localDateInTimezone(now, settings.timezone);
  const { rows } = await pool.query(
    `select ${BRIEFING_COLUMNS} from briefings
      where organization_id = $1 and briefing_date = $2`,
    [organizationId, date],
  );
  return rows[0] ? toRecord(rows[0] as BriefingRow) : null;
}

export async function listBriefings(
  pool: Pool,
  organizationId: string,
  limit = 14,
): Promise<BriefingRecord[]> {
  const { rows } = await pool.query(
    `select ${BRIEFING_COLUMNS} from briefings
      where organization_id = $1
      order by briefing_date desc limit $2`,
    [organizationId, Math.max(1, Math.min(60, limit))],
  );
  return (rows as BriefingRow[]).map(toRecord);
}

/**
 * Cron pass: generate today's briefing for every enabled organization
 * whose local time has passed and which has no briefing for its local
 * date yet. The external scheduler only pokes this endpoint; SALDO does
 * not pretend a serverless deployment schedules itself.
 */
export async function runBriefingCron(
  pool: Pool,
  now: Date = new Date(),
): Promise<{ generated: string[]; skipped: number; errors: string[] }> {
  const { rows: orgs } = await pool.query(
    `select o.id, s.enabled, s.local_time, s.timezone, s.channels
       from organizations o
       left join briefing_settings s on s.organization_id = o.id`,
  );
  const generated: string[] = [];
  const errors: string[] = [];
  let skipped = 0;
  for (const row of orgs as {
    id: string;
    enabled: boolean | null;
    local_time: string | null;
    timezone: string | null;
    channels: ("in_app" | "email")[] | null;
  }[]) {
    const settings: BriefingSettings = {
      enabled: row.enabled ?? DEFAULT_BRIEFING_SETTINGS.enabled,
      localTime: row.local_time ?? DEFAULT_BRIEFING_SETTINGS.localTime,
      timezone: row.timezone ?? DEFAULT_BRIEFING_SETTINGS.timezone,
      channels: row.channels ?? DEFAULT_BRIEFING_SETTINGS.channels,
    };
    const localDate = localDateInTimezone(now, settings.timezone);
    const { rows: existing } = await pool.query(
      `select 1 from briefings where organization_id = $1 and briefing_date = $2`,
      [row.id, localDate],
    );
    const existingDates = new Set(existing.length > 0 ? [localDate] : []);
    if (!isBriefingDue(settings, now, existingDates)) {
      skipped += 1;
      continue;
    }
    try {
      const result = await generateBriefing(pool, {
        organizationId: row.id,
        actorUserId: null,
        now,
      });
      if (result.created) generated.push(row.id);
      else skipped += 1;
    } catch (error) {
      errors.push(
        `${row.id}: ${error instanceof Error ? error.message : "nieznany błąd"}`,
      );
    }
  }
  return { generated, skipped, errors };
}
