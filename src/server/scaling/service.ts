import type { Pool, PoolClient } from "pg";
import {
  SAFE_DELEGATED_ACTIONS,
  TtlCache,
  anomalySignal,
  autonomyEffectiveness,
  clampPageSize,
  contractExpirySignal,
  decodeCursor,
  delegatedGate,
  deadlineSignal,
  encodeCursor,
  liquidityGapSignal,
  termExpirySignal,
  type DetectionSignal,
  type DeadlineSignalKind,
} from "@/domain/autonomy-scaling";
import { issueExecutionToken, usagePeriod } from "@/domain/autonomy";
import { warsawWallToUtc } from "@/domain/scheduler";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  notificationDecision,
  type NotificationPreferences,
} from "@/domain/command";
import { appendAudit } from "@/server/audit";
import { certificateAlertStage } from "@/domain/pfron";
import { smtpConfigured } from "@/server/briefing/email";
import { logEvent } from "@/server/logger";
import { enqueueOperatorTask } from "@/server/operator/service";
import { pushConfig } from "@/server/push/service";
import { signSmsStatus } from "@/server/sign-sms/service";

/**
 * SALDO AUTONOMY SCALING service (Etap E).
 *
 * Proactive detection: the scheduler (not a screen refresh) scans every
 * organization for case deadlines, expiring contracts, ending governance
 * terms, agent anomalies and the forecast liquidity gap. Signals are
 * classified by the pure domain (autonomy-scaling), persisted once per
 * (organization, dedupe_key) in detection_events, and only a newly
 * inserted event generates notifications for owner/admin members under
 * their notification preferences (quiet hours / min priority / channel
 * configuration are decided by notificationDecision — channels that are
 * not configured are recorded as not_configured, never as sent).
 *
 * Delegated autonomy: approved PCAFE operations under an auto_execute
 * mandate are re-driven only at autonomy level 4-5 with the kill switch
 * on (enabled) and no pause, only for SAFE_DELEGATED_ACTIONS, and only
 * inside single/daily/monthly/execution-count limits (delegatedGate).
 * Execution itself stays in the existing mechanism: an OPERATOR
 * "pcafe-execute" task carrying a one-time execution token, exactly as
 * createOperation enqueues after auto-approval. Because the token TTL is
 * 5 minutes, a stale approved operation gets a fresh token bound to the
 * same package hash before queueing; an operation that already has a
 * live task and a valid token is left alone. Nothing here executes a
 * bank payment — prepare-payment-package still ends with a human paying
 * in their own bank.
 */

export class ScalingError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ScalingError";
    this.status = status;
  }
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Per-source signal cap per organization and pass (anti-flood). */
const SIGNAL_SOURCE_LIMIT = 100;
/** Liquidity forecast is the heavy source; bound it per organization. */
const LIQUIDITY_TIMEOUT_MS = 30_000;

function iso(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return new Date(value).toISOString();
}

/** Europe/Warsaw calendar date "YYYY-MM-DD" for an instant. */
export function warsawDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

function hourWarsaw(now: Date): number {
  return (
    Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Warsaw",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(now),
    ) % 24
  );
}

/**
 * Granice dnia kalendarzowego Europe/Warsaw zawierającego `now`, jako
 * literały ISO chwil UTC wstrzykiwane w SQL. Liczone po stronie
 * aplikacji (warsawWallToUtc), bo wyrażenie PG
 * (date_trunc('day', … at time zone 'Europe/Warsaw') …) nie ma
 * odpowiednika w D1 — a porównania chwil mają działać identycznie na
 * obu backendach (port D1, docs/D1_PORT.md). Wartości pochodzą wyłącznie
 * z zegara serwera, nigdy z danych użytkownika.
 */
export function warsawDayBoundsIso(now: Date): { start: string; end: string } {
  const [y, m, d] = warsawDate(now).split("-").map(Number);
  const start = warsawWallToUtc(y, m, d, 0, 0);
  const next = new Date(Date.UTC(y, m - 1, d) + 24 * 3600 * 1000);
  const end = warsawWallToUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    0,
    0,
  );
  return { start: start.toISOString(), end: end.toISOString() };
}

const WARSAW_DAY_START = (now: Date) => `'${warsawDayBoundsIso(now).start}'`;
const WARSAW_DAY_END = (now: Date) => `'${warsawDayBoundsIso(now).end}'`;

/* ------------------------- overview cache -------------------------- */

export interface ScalingOverview {
  readonly organizationId: string;
  readonly generatedAt: string;
  readonly settings: {
    readonly enabled: boolean;
    readonly autonomyLevel: number;
    readonly pausedUntil: string | null;
    readonly pauseReason: string | null;
  };
  readonly mandates: readonly MandateDelegationRecord[];
  readonly executions: readonly {
    readonly id: string;
    readonly action: string;
    readonly status: string;
    readonly amountMinor: number;
    readonly mandateId: string | null;
    readonly subjectType: string;
    readonly subjectId: string;
    readonly error: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
  }[];
  readonly nextCursor: string | null;
  readonly effectiveness: {
    readonly scorePercent: number | null;
    readonly total: number;
    readonly note: string;
    readonly executed: number;
    readonly succeeded: number;
    readonly failed: number;
    readonly blocked: number;
    readonly rejected: number;
  };
  readonly detections: readonly {
    readonly id: string;
    readonly kind: string;
    readonly dedupeKey: string;
    readonly priority: string;
    readonly title: string;
    readonly body: string;
    readonly href: string;
    readonly evidence: unknown;
    readonly status: string;
    readonly suppressedReason: string | null;
    readonly notificationsCreated: number;
    readonly detectedAt: string;
    readonly notifiedAt: string | null;
    readonly resolvedAt: string | null;
  }[];
  readonly detectionCounts: {
    readonly detected: number;
    readonly notified: number;
    readonly suppressed: number;
    readonly resolved: number;
    readonly total: number;
  };
  readonly queue: {
    readonly queued: number;
    readonly running: number;
    readonly failed: number;
    readonly blocked: number;
    readonly done: number;
    readonly cancelled: number;
    readonly byStatus: Record<string, number>;
    readonly oldestQueuedAt: string | null;
    readonly oldestQueuedAgeMinutes: number | null;
    readonly queuedByPriority: readonly {
      readonly priority: number;
      readonly count: number;
    }[];
  };
  readonly cache: { hits: number; misses: number; size: number };
}

const overviewCache = new TtlCache<ScalingOverview>(15_000);

/** Drop cached overviews: one organization, or all when omitted. */
export function invalidateScalingCache(organizationId?: string): void {
  overviewCache.invalidate(
    organizationId ? `overview:${organizationId}:` : undefined,
  );
}

/* ---------------------- proactive detection ------------------------ */

export interface ProactiveDetectionResult {
  readonly organizations: number;
  readonly signals: number;
  readonly inserted: number;
  readonly duplicates: number;
  /** Notification rows delivered (status unread). */
  readonly notifications: number;
  /** Notification rows suppressed by preferences/quiet/min priority. */
  readonly suppressed: number;
  readonly tasksEnqueued: number;
  /** Organizations where the liquidity forecast was skipped (error/timeout). */
  readonly skippedLiquidity: number;
  readonly errors: readonly { organizationId: string; error: string }[];
}

interface Recipient {
  readonly userId: string;
  readonly prefs: NotificationPreferences;
}

async function loadRecipients(
  pool: Pool,
  organizationId: string,
): Promise<Recipient[]> {
  const { rows } = await pool.query(
    `select m.user_id,
            p.in_app, p.email, p.push, p.sms, p.quiet_from_hour,
            p.quiet_to_hour, p.cooldown_minutes, p.min_priority,
            p.digest_enabled, p.digest_hour, p.break_quiet_categories
       from memberships m
       left join notification_preferences p
         on p.organization_id = m.organization_id and p.user_id = m.user_id
      where m.organization_id = $1 and m.role in ('owner', 'admin')
      order by case m.role when 'owner' then 0 else 1 end, m.user_id`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    userId: row.user_id as string,
    prefs:
      row.in_app === null || row.in_app === undefined
        ? { ...DEFAULT_NOTIFICATION_PREFERENCES }
        : {
            inApp: row.in_app as boolean,
            email: row.email as boolean,
            push: row.push as boolean,
            sms: row.sms as boolean,
            quietFromHour: Number(row.quiet_from_hour),
            quietToHour: Number(row.quiet_to_hour),
            cooldownMinutes: Number(row.cooldown_minutes),
            minPriority: row.min_priority as NotificationPreferences["minPriority"],
            digestEnabled: (row.digest_enabled as boolean | null) ?? false,
            digestHour: Number(row.digest_hour ?? 8),
            breakQuietCategories: (row.break_quiet_categories as string[] | null) ??
              [...DEFAULT_NOTIFICATION_PREFERENCES.breakQuietCategories],
          },
  }));
}

async function collectSignals(
  pool: Pool,
  organizationId: string,
  today: string,
): Promise<{ signals: DetectionSignal[]; skippedLiquidity: boolean }> {
  const signals: DetectionSignal[] = [];
  const push = (signal: DetectionSignal | null) => {
    if (signal) signals.push(signal);
  };

  const { rows: deadlines } = await pool.query(
    `select d.id, d.title, d.due_date::text as due_date, d.kind, c.number
       from case_deadlines d
       join cases c on c.id = d.case_id
        and c.organization_id = d.organization_id
      where d.organization_id = $1 and d.status = 'open'
        and d.due_date <= $2::date + 7
      order by d.due_date asc, d.created_at asc
      limit $3`,
    [organizationId, today, SIGNAL_SOURCE_LIMIT],
  );
  for (const row of deadlines as Record<string, unknown>[]) {
    push(
      deadlineSignal({
        id: row.id as string,
        title: row.title as string,
        dueDate: row.due_date as string,
        kind: row.kind as DeadlineSignalKind,
        number: (row.number as string | null) ?? null,
        today,
      }),
    );
  }

  const { rows: contracts } = await pool.query(
    `select id, title, end_date::text as end_date,
            notice_deadline::text as notice_deadline
       from contracts
      where organization_id = $1
        and status in ('signed', 'active', 'expiring')
        and (end_date <= $2::date + 30 or notice_deadline <= $2::date + 30)
      order by coalesce(notice_deadline, end_date) asc, created_at asc
      limit $3`,
    [organizationId, today, SIGNAL_SOURCE_LIMIT],
  );
  for (const row of contracts as Record<string, unknown>[]) {
    push(
      contractExpirySignal({
        id: row.id as string,
        title: row.title as string,
        endDate: (row.end_date as string | null) ?? null,
        noticeDeadline: (row.notice_deadline as string | null) ?? null,
        today,
      }),
    );
  }

  const { rows: terms } = await pool.query(
    `select gm.id, gm.person_name, gm.term_end::text as term_end,
            b.name as body_name
       from governance_members gm
       join governance_bodies b on b.id = gm.body_id
        and b.organization_id = gm.organization_id
      where gm.organization_id = $1 and gm.status = 'active'
        and gm.term_end is not null and gm.term_end <= $2::date + 90
      order by gm.term_end asc, gm.created_at asc
      limit $3`,
    [organizationId, today, SIGNAL_SOURCE_LIMIT],
  );
  for (const row of terms as Record<string, unknown>[]) {
    push(
      termExpirySignal({
        id: row.id as string,
        personName: row.person_name as string,
        bodyName: row.body_name as string,
        termEnd: row.term_end as string,
        today,
      }),
    );
  }

  // PFRON: ważność orzeczeń o niepełnosprawności — alerty 30/14/3 dni
  // przed końcem ważności (etap w kluczu dedupe, jeden alert na etap).
  const { rows: certificates } = await pool
    .query(
      `select c.id, c.valid_to::text as valid_to,
              (e.first_name || ' ' || e.last_name) as employee_name
         from employee_disability_certificates c
         join employees e on e.id = c.employee_id
        where c.organization_id = $1 and c.status = 'active'
          and c.valid_to is not null
          and c.valid_to <= $2::date + 30
        order by c.valid_to asc
        limit $3`,
      [organizationId, today, SIGNAL_SOURCE_LIMIT],
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));
  for (const row of certificates as Record<string, unknown>[]) {
    const validTo = row.valid_to as string;
    const stage = certificateAlertStage(validTo, today);
    if (!stage) continue;
    const employeeName = row.employee_name as string;
    push({
      kind: "deadline",
      dedupeKey: `pfron:certificate-expiry:${row.id as string}:${stage.stage}`,
      priority: stage.stage === 3 ? "critical" : stage.stage === 14 ? "high" : "normal",
      title:
        stage.daysLeft < 0
          ? `Orzeczenie o niepełnosprawności wygasło (${employeeName})`
          : `Orzeczenie o niepełnosprawności wygasa za ${stage.daysLeft} dni (${employeeName})`,
      body:
        `Orzeczenie pracownika ${employeeName} jest ważne do ${validTo}. ` +
        "Po wygaśnięciu dofinansowanie PFRON nie przysługuje — złóż wniosek o nowe orzeczenie i wprowadź je do rejestru orzeczeń w kadrach.",
      href: "/payroll",
      evidence: [`valid_to=${validTo}`, `stage=${stage.stage}`],
    });
  }

  const { rows: findings } = await pool.query(
    `select id, title, description, severity
       from agent_findings
      where organization_id = $1 and status = 'open'
        and severity in ('critical', 'warning')
      order by case severity when 'critical' then 0 else 1 end,
               created_at desc
      limit 20`,
    [organizationId],
  );
  for (const row of findings as Record<string, unknown>[]) {
    signals.push(
      anomalySignal({
        id: row.id as string,
        title: row.title as string,
        severity: row.severity as "critical" | "warning",
        body: (row.description as string) || (row.title as string),
      }),
    );
  }

  // Liquidity gap: loadTwinBundle aggregates most of the organization,
  // so it is dynamically imported, time-boxed, and any failure skips
  // only this source — the rest of detection still lands.
  let skippedLiquidity = false;
  try {
    const { loadTwinBundle } = await import("@/server/twin/service");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bundle = await Promise.race([
      loadTwinBundle(pool, organizationId, { asOf: today }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("liquidity forecast timeout")),
          LIQUIDITY_TIMEOUT_MS,
        );
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    const gap = bundle.forecast.liquidityGap;
    if (gap) {
      push(
        liquidityGapSignal({
          gapDate: gap.firstNegativeDate,
          depthMinor: gap.gapMinor,
          daysToGap: gap.daysUntilGap,
          today,
        }),
      );
    }
  } catch (error) {
    skippedLiquidity = true;
    logEvent("warn", "proactive_detection_liquidity_skipped", {
      organizationId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }

  return { signals, skippedLiquidity };
}

interface ChannelConfig {
  readonly emailConfigured: boolean;
  readonly pushConfigured: boolean;
  readonly smsConfigured: boolean;
}

/**
 * Persist one signal and, only when it is newly inserted, notify the
 * recipients. Event + notifications + event status land in one
 * transaction, so a crash cannot leave a 'detected' event that would
 * dedupe-block its own notifications forever.
 */
async function persistSignal(
  pool: Pool,
  organizationId: string,
  signal: DetectionSignal,
  recipients: readonly Recipient[],
  channels: ChannelConfig,
  now: Date,
): Promise<{
  inserted: boolean;
  notifications: number;
  suppressed: number;
}> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into detection_events
         (organization_id, kind, dedupe_key, priority, title, body, href,
          evidence, detected_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
       on conflict (organization_id, dedupe_key) do nothing
       returning id`,
      [
        organizationId,
        signal.kind,
        signal.dedupeKey,
        signal.priority,
        signal.title,
        signal.body,
        signal.href,
        JSON.stringify(signal.evidence),
        now.toISOString(),
      ],
    );
    const eventId = (rows[0] as { id: string } | undefined)?.id;
    if (!eventId) {
      await client.query("commit");
      return { inserted: false, notifications: 0, suppressed: 0 };
    }

    let delivered = 0;
    let suppressed = 0;
    let firstSuppressedReason: string | null = null;
    for (const recipient of recipients) {
      const decision = notificationDecision({
        priority: signal.priority,
        prefs: recipient.prefs,
        hourWarsaw: hourWarsaw(now),
        // Dedupe on detection_events already prevents repeats of this
        // signal, so there is no earlier same-dedupe notification from
        // this path to cool down against.
        lastSameDedupeMinutesAgo: null,
        emailConfigured: channels.emailConfigured,
        pushConfigured: channels.pushConfigured,
        smsConfigured: channels.smsConfigured,
      });
      const channelRows = decision.channels.map((channel) => ({
        channel: channel.channel,
        // In-app is delivered by the row itself; other channels record
        // the honest decision status (deliver / quiet_hours /
        // not_configured / skipped_preference). This pass does not
        // claim an e-mail/push/SMS was sent.
        status:
          channel.channel === "in_app" && channel.status === "deliver"
            ? "delivered"
            : channel.status,
      }));
      await client.query(
        `insert into notifications
           (organization_id, user_id, dedupe_key, priority, title, body,
            href, status, suppressed_reason, channels)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          organizationId,
          recipient.userId,
          signal.dedupeKey,
          signal.priority,
          signal.title,
          signal.body,
          signal.href,
          decision.deliver ? "unread" : "suppressed",
          decision.suppressedReasonPl,
          JSON.stringify(channelRows),
        ],
      );
      if (decision.deliver) {
        delivered += 1;
      } else {
        suppressed += 1;
        firstSuppressedReason ??= decision.suppressedReasonPl;
      }
    }

    const notified = delivered > 0;
    await client.query(
      `update detection_events
          set status = $2,
              suppressed_reason = $3,
              notifications_created = $4,
              notified_at = $5,
              updated_at = now()
        where id = $1`,
      [
        eventId,
        notified ? "notified" : "suppressed",
        notified
          ? null
          : (firstSuppressedReason ??
            "Brak odbiorców z rolą owner/admin w organizacji."),
        delivered + suppressed,
        notified ? now.toISOString() : null,
      ],
    );
    await client.query("commit");
    return { inserted: true, notifications: delivered, suppressed };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * One proactive detection pass over every organization. A failure in
 * one organization is recorded and does not block the others; the
 * refresh-findings OPERATOR task is enqueued once per organization per
 * Warsaw day so agent findings stay fresh without a screen refresh.
 */
export async function runProactiveDetection(
  pool: Pool,
  now: Date = new Date(),
): Promise<ProactiveDetectionResult> {
  const today = warsawDate(now);
  const channels: ChannelConfig = {
    emailConfigured: smtpConfigured(),
    pushConfigured: pushConfig().configured,
    smsConfigured: await signSmsStatus()
      .then((status) => status.justsend.configured)
      .catch(() => false),
  };
  const { rows: orgRows } = await pool.query(
    `select id from organizations order by created_at asc, id asc`,
  );
  const organizationIds = (orgRows as { id: string }[]).map((row) => row.id);

  let signals = 0;
  let inserted = 0;
  let duplicates = 0;
  let notifications = 0;
  let suppressed = 0;
  let tasksEnqueued = 0;
  let skippedLiquidity = 0;
  const errors: { organizationId: string; error: string }[] = [];

  for (const organizationId of organizationIds) {
    try {
      const collected = await collectSignals(pool, organizationId, today);
      if (collected.skippedLiquidity) skippedLiquidity += 1;
      signals += collected.signals.length;
      const recipients =
        collected.signals.length > 0
          ? await loadRecipients(pool, organizationId)
          : [];
      for (const signal of collected.signals) {
        const outcome = await persistSignal(
          pool,
          organizationId,
          signal,
          recipients,
          channels,
          now,
        );
        if (outcome.inserted) {
          inserted += 1;
          notifications += outcome.notifications;
          suppressed += outcome.suppressed;
        } else {
          duplicates += 1;
        }
      }
      const enqueued = await enqueueOperatorTask(pool, {
        organizationId,
        kind: "refresh-findings",
        payload: { source: "proactive-detection", date: today },
        idempotencyKey: `proactive:refresh-findings:${organizationId}:${today}`,
        createdByKind: "schedule",
        actorUserId: null,
      });
      if (enqueued.created) tasksEnqueued += 1;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Nieznany błąd detekcji.";
      errors.push({ organizationId, error: message });
      logEvent("error", "proactive_detection_organization_failed", {
        organizationId,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  invalidateScalingCache();
  return {
    organizations: organizationIds.length,
    signals,
    inserted,
    duplicates,
    notifications,
    suppressed,
    tasksEnqueued,
    skippedLiquidity,
    errors,
  };
}

/* ----------------------- delegated autonomy ------------------------ */

export interface DelegatedAutonomyResult {
  /** Organizations eligible in this pass (enabled, level >= 4, not paused). */
  readonly organizations: number;
  readonly considered: number;
  /** Operations queued for execution in this pass (incl. already queued). */
  readonly queued: number;
  /** Of those, operations that already had a live task + valid token. */
  readonly alreadyQueued: number;
  readonly blocked: readonly {
    readonly operationId: string;
    readonly reasons: readonly string[];
  }[];
  readonly errors: readonly { operationId: string; error: string }[];
}

interface CandidateOperation {
  readonly id: string;
  readonly action: string;
  readonly amountMinor: number;
  readonly mandateId: string;
  readonly packageHash: string | null;
  readonly tokenExpiresAt: string | null;
  readonly tokenUsedAt: string | null;
  readonly mandateStatus: string;
  readonly autoExecute: boolean;
  readonly singleLimitMinor: number;
  readonly monthlyLimitMinor: number;
  readonly dailyLimitMinor: number | null;
  readonly dailyExecutionLimit: number | null;
}

async function auditDelegated(
  pool: Pool,
  organizationId: string,
  action: string,
  operation: CandidateOperation,
  now: Date,
  details: Record<string, string>,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await appendAudit(client, {
      organizationId,
      actor: "agent:operator",
      action,
      subject: operation.id,
      occurredAt: now.toISOString(),
      details: {
        action: operation.action,
        amountMinor: String(operation.amountMinor),
        mandateId: operation.mandateId,
        ...details,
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

/**
 * Re-drive one gate-approved operation through the existing OPERATOR
 * pcafe-execute mechanism. Returns "already" when a live task with a
 * still-valid token exists, "queued" when a fresh token + task were
 * issued, or null when the operation changed state under us.
 */
async function queueDelegatedExecution(
  pool: Pool,
  organizationId: string,
  operation: CandidateOperation,
  now: Date,
): Promise<"queued" | "already" | null> {
  const tokenValid =
    operation.tokenUsedAt === null &&
    operation.tokenExpiresAt !== null &&
    new Date(operation.tokenExpiresAt).getTime() > now.getTime();
  if (tokenValid) {
    const { rows } = await pool.query(
      `select id from operator_tasks
        where organization_id = $1 and kind = 'pcafe-execute'
          and payload->>'operationId' = $2
          and status in ('queued', 'running')
        order by created_at desc
        limit 1`,
      [organizationId, operation.id],
    );
    if (rows[0]) return "already";
  }
  if (!operation.packageHash) return null;

  // Fresh one-time token bound to the same checked package hash — the
  // original token (TTL 5 min) is typically long expired by the time a
  // delegated pass sees a still-approved operation. Rotation + audit
  // land in one transaction guarded on status='approved'.
  const issued = issueExecutionToken(operation.packageHash, now);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `update pcafe_operations
          set execution_token_hash = $3,
              token_expires_at = $4,
              token_used_at = null,
              updated_at = now()
        where organization_id = $1 and id = $2 and status = 'approved'
        returning id`,
      [organizationId, operation.id, issued.tokenHash, issued.expiresAt],
    );
    if (!rows[0]) {
      await client.query("rollback");
      return null;
    }
    await appendAudit(client, {
      organizationId,
      actor: "agent:operator",
      action: "autonomy.delegated.queued",
      subject: operation.id,
      occurredAt: now.toISOString(),
      details: {
        action: operation.action,
        amountMinor: String(operation.amountMinor),
        mandateId: operation.mandateId,
      },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await enqueueOperatorTask(pool, {
    organizationId,
    kind: "pcafe-execute",
    payload: { operationId: operation.id, executionToken: issued.token },
    idempotencyKey: `pcafe-execute:${operation.id}:delegated:${issued.expiresAt}`,
    createdByKind: "agent",
    actorUserId: null,
    maxAttempts: 1,
  });
  return "queued";
}

/**
 * One delegated-autonomy pass. Organizations with the kill switch off
 * (enabled=false), autonomy level below 4 or an active pause are not
 * even considered — nothing executes for them. Inside an eligible
 * organization every approved operation under an active auto_execute
 * mandate with a safe action still passes delegatedGate with real
 * daily/monthly usage before anything is queued.
 */
export async function runDelegatedAutonomy(
  pool: Pool,
  now: Date = new Date(),
): Promise<DelegatedAutonomyResult> {
  const { rows: orgRows } = await pool.query(
    `select organization_id, enabled, autonomy_level, paused_until
       from autonomy_settings
      where enabled = true and autonomy_level >= 4
        and (paused_until is null or paused_until <= $1::timestamptz)
      order by organization_id`,
    [now.toISOString()],
  );
  const organizations = orgRows as {
    organization_id: string;
    enabled: boolean;
    autonomy_level: number;
    paused_until: string | Date | null;
  }[];

  let considered = 0;
  let queued = 0;
  let alreadyQueued = 0;
  const blocked: { operationId: string; reasons: readonly string[] }[] = [];
  const errors: { operationId: string; error: string }[] = [];
  const period = usagePeriod(now);

  for (const org of organizations) {
    const organizationId = org.organization_id;
    const { rows: opRows } = await pool.query(
      `select o.id, o.action, o.amount_minor, o.mandate_id,
              o.package_hash, o.token_expires_at, o.token_used_at,
              m.status as mandate_status, m.auto_execute,
              m.single_limit_minor, m.monthly_limit_minor,
              m.daily_limit_minor, m.daily_execution_limit
         from pcafe_operations o
         join mandates m on m.id = o.mandate_id
          and m.organization_id = o.organization_id
        where o.organization_id = $1 and o.status = 'approved'
          and m.auto_execute = true and m.status = 'active'
          and o.action = any($2::text[])
        order by o.created_at asc, o.id asc
        limit 100`,
      [organizationId, [...SAFE_DELEGATED_ACTIONS]],
    );
    const candidates: CandidateOperation[] = (
      opRows as Record<string, unknown>[]
    ).map((row) => ({
      id: row.id as string,
      action: row.action as string,
      amountMinor: Number(row.amount_minor),
      mandateId: row.mandate_id as string,
      packageHash: (row.package_hash as string | null) ?? null,
      tokenExpiresAt: iso(row.token_expires_at as string | Date | null),
      tokenUsedAt: iso(row.token_used_at as string | Date | null),
      mandateStatus: row.mandate_status as string,
      autoExecute: row.auto_execute as boolean,
      singleLimitMinor: Number(row.single_limit_minor),
      monthlyLimitMinor: Number(row.monthly_limit_minor),
      dailyLimitMinor:
        row.daily_limit_minor === null
          ? null
          : Number(row.daily_limit_minor),
      dailyExecutionLimit:
        row.daily_execution_limit === null
          ? null
          : Number(row.daily_execution_limit),
    }));
    considered += candidates.length;
    if (candidates.length === 0) continue;

    // Base usage per mandate excludes every candidate of this pass:
    // auto-approved candidates already hold a mandate_usage reservation,
    // human-approved ones do not. Counting base + amounts queued in
    // this pass gives the exact total the gate must judge, without
    // double-counting a candidate's own reservation.
    const candidateIds = candidates.map((candidate) => candidate.id);
    const mandateIds = [...new Set(candidates.map((c) => c.mandateId))];
    const usageByMandate = new Map<
      string,
      { dailyUsed: number; monthlyUsed: number; executionsToday: number }
    >();
    for (const mandateId of mandateIds) {
      const { rows } = await pool.query(
        `select
           (select coalesce(sum(amount_minor), 0)::bigint
              from mandate_usage
             where mandate_id = $2 and status in ('reserved', 'consumed')
               and created_at >= ${WARSAW_DAY_START(now)}
               and created_at < ${WARSAW_DAY_END(now)}
               and operation_id <> all($4::uuid[])) as daily_used,
           (select coalesce(sum(amount_minor), 0)::bigint
              from mandate_usage
             where mandate_id = $2 and period = $3
               and status in ('reserved', 'consumed')
               and operation_id <> all($4::uuid[])) as monthly_used,
           (select count(*)::bigint
              from pcafe_operations
             where mandate_id = $2
               and status in ('evaluated', 'failed')
               and updated_at >= ${WARSAW_DAY_START(now)}
               and updated_at < ${WARSAW_DAY_END(now)}) as executions_today`,
        [now.toISOString(), mandateId, period, candidateIds],
      );
      const row = rows[0] as {
        daily_used: string;
        monthly_used: string;
        executions_today: string;
      };
      usageByMandate.set(mandateId, {
        dailyUsed: Number(row.daily_used),
        monthlyUsed: Number(row.monthly_used),
        executionsToday: Number(row.executions_today),
      });
    }

    for (const operation of candidates) {
      const usage = usageByMandate.get(operation.mandateId) ?? {
        dailyUsed: 0,
        monthlyUsed: 0,
        executionsToday: 0,
      };
      const gate = delegatedGate({
        level: Number(org.autonomy_level),
        killSwitchEnabled: org.enabled,
        paused:
          org.paused_until !== null &&
          new Date(org.paused_until).getTime() > now.getTime(),
        mandateStatus: operation.mandateStatus,
        autoExecute: operation.autoExecute,
        action: operation.action,
        amountMinor: operation.amountMinor,
        singleLimitMinor: operation.singleLimitMinor,
        dailyUsedMinor: usage.dailyUsed,
        dailyLimitMinor: operation.dailyLimitMinor,
        monthlyUsedMinor: usage.monthlyUsed,
        monthlyLimitMinor: operation.monthlyLimitMinor,
        executionsToday: usage.executionsToday,
        dailyExecutionLimit: operation.dailyExecutionLimit,
      });
      try {
        if (!gate.allowed) {
          blocked.push({ operationId: operation.id, reasons: gate.reasons });
          await auditDelegated(
            pool,
            organizationId,
            "autonomy.delegated.blocked",
            operation,
            now,
            { reasons: gate.reasons.join(" | ") },
          );
          continue;
        }
        const outcome = await queueDelegatedExecution(
          pool,
          organizationId,
          operation,
          now,
        );
        if (outcome === null) {
          const reasons = [
            "Operacja zmieniła status przed zakolejkowaniem albo nie ma hasha pakietu — nic nie wykonano.",
          ];
          blocked.push({ operationId: operation.id, reasons });
          await auditDelegated(
            pool,
            organizationId,
            "autonomy.delegated.blocked",
            operation,
            now,
            { reasons: reasons.join(" | ") },
          );
          continue;
        }
        queued += 1;
        if (outcome === "already") alreadyQueued += 1;
        // Queued in this pass counts against the mandate for the next
        // candidate, so one pass cannot queue past a daily limit.
        usage.dailyUsed += operation.amountMinor;
        usage.monthlyUsed += operation.amountMinor;
        usage.executionsToday += 1;
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Nieznany błąd autonomii delegowanej.";
        errors.push({ operationId: operation.id, error: message });
        logEvent("error", "delegated_autonomy_operation_failed", {
          organizationId,
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }
  }

  invalidateScalingCache();
  return {
    organizations: organizations.length,
    considered,
    queued,
    alreadyQueued,
    blocked,
    errors,
  };
}

/* --------------------------- overview ------------------------------ */

export interface MandateDelegationRecord {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly actions: readonly string[];
  readonly autoExecute: boolean;
  readonly singleLimitMinor: number;
  readonly dailyLimitMinor: number | null;
  readonly dailyUsedMinor: number;
  readonly dailyExecutionLimit: number | null;
  readonly executionsToday: number;
  readonly monthlyLimitMinor: number;
  readonly monthlyUsedMinor: number;
}

function toMandateDelegation(
  row: Record<string, unknown>,
): MandateDelegationRecord {
  return {
    id: row.id as string,
    name: row.name as string,
    status: row.status as string,
    actions: (row.actions as string[]) ?? [],
    autoExecute: row.auto_execute as boolean,
    singleLimitMinor: Number(row.single_limit_minor),
    dailyLimitMinor:
      row.daily_limit_minor === null || row.daily_limit_minor === undefined
        ? null
        : Number(row.daily_limit_minor),
    dailyUsedMinor: Number(row.daily_used_minor ?? 0),
    dailyExecutionLimit:
      row.daily_execution_limit === null ||
      row.daily_execution_limit === undefined
        ? null
        : Number(row.daily_execution_limit),
    executionsToday: Number(row.executions_today ?? 0),
    monthlyLimitMinor: Number(row.monthly_limit_minor),
    monthlyUsedMinor: Number(row.monthly_used_minor ?? 0),
  };
}

const MANDATE_DELEGATION_SELECT = (now: Date) => `
  select m.id, m.name, m.status, m.actions, m.auto_execute,
         m.single_limit_minor, m.daily_limit_minor,
         m.daily_execution_limit, m.monthly_limit_minor,
         (select coalesce(sum(u.amount_minor), 0)::bigint
            from mandate_usage u
           where u.mandate_id = m.id
             and u.status in ('reserved', 'consumed')
             and u.created_at >= ${WARSAW_DAY_START(now)}
             and u.created_at < ${WARSAW_DAY_END(now)}) as daily_used_minor,
         (select coalesce(sum(u.amount_minor), 0)::bigint
            from mandate_usage u
           where u.mandate_id = m.id and u.period = $3
             and u.status in ('reserved', 'consumed')) as monthly_used_minor,
         (select count(*)::bigint
            from pcafe_operations o
           where o.mandate_id = m.id
             and o.status in ('evaluated', 'failed')
             and o.updated_at >= ${WARSAW_DAY_START(now)}
             and o.updated_at < ${WARSAW_DAY_END(now)}) as executions_today
    from mandates m`;

/**
 * Scaling overview for one organization: settings + level, mandates
 * with daily/monthly usage, cursor-paginated PCAFE executions,
 * effectiveness, recent detections with counters, OPERATOR queue state
 * and cache stats. Cached 15 s per (organization, cursor, limit);
 * detection/delegated passes and delegation updates invalidate it.
 * An undecodable cursor starts from the first page (domain contract).
 */
export async function getScalingOverview(
  pool: Pool,
  organizationId: string,
  opts: { cursor?: string; limit?: number } = {},
  now: Date = new Date(),
): Promise<ScalingOverview> {
  const limit = clampPageSize(opts.limit, 25, 100);
  const decoded = decodeCursor(opts.cursor);
  // Execution ids are uuids; a cursor carrying anything else is junk
  // input and starts from the first page instead of failing the cast.
  const cursor = decoded && UUID.test(decoded.id) ? decoded : null;
  const cacheKey = `overview:${organizationId}:${cursor ? encodeCursor(cursor) : ""}:${limit}`;
  const cached = overviewCache.get(cacheKey);
  if (cached) return { ...cached, cache: overviewCache.stats };

  const period = usagePeriod(now);
  const nowIso = now.toISOString();

  const { rows: settingsRows } = await pool.query(
    `select enabled, autonomy_level, paused_until, pause_reason
       from autonomy_settings where organization_id = $1`,
    [organizationId],
  );
  const settingsRow = settingsRows[0] as
    | {
        enabled: boolean;
        autonomy_level: number;
        paused_until: string | Date | null;
        pause_reason: string | null;
      }
    | undefined;

  const { rows: mandateRows } = await pool.query(
    `${MANDATE_DELEGATION_SELECT(now)}
      where m.organization_id = $2
      order by m.created_at desc, m.id desc
      limit 100`,
    [nowIso, organizationId, period],
  );

  const { rows: executionRows } = await pool.query(
    `select id, action, status, amount_minor, mandate_id, subject_type,
            subject_id, error, created_at, updated_at
       from pcafe_operations
      where organization_id = $1
        and ($2::timestamptz is null
             or (created_at, id) < ($2::timestamptz, $3::uuid))
      order by created_at desc, id desc
      limit $4`,
    [
      organizationId,
      cursor?.createdAt ?? null,
      cursor?.id ?? null,
      limit + 1,
    ],
  );
  const executionPage = (executionRows as Record<string, unknown>[]).slice(
    0,
    limit,
  );
  const executions = executionPage.map((row) => ({
    id: row.id as string,
    action: row.action as string,
    status: row.status as string,
    amountMinor: Number(row.amount_minor),
    mandateId: (row.mandate_id as string | null) ?? null,
    subjectType: row.subject_type as string,
    subjectId: row.subject_id as string,
    error: (row.error as string | null) ?? null,
    createdAt: iso(row.created_at as string | Date) as string,
    updatedAt: iso(row.updated_at as string | Date) as string,
  }));
  const nextCursor =
    executionRows.length > limit && executions.length > 0
      ? encodeCursor({
          createdAt: executions[executions.length - 1].createdAt,
          id: executions[executions.length - 1].id,
        })
      : null;

  const { rows: statusRows } = await pool.query(
    `select status, count(*)::bigint as n
       from pcafe_operations
      where organization_id = $1
      group by status`,
    [organizationId],
  );
  const byPcafeStatus = new Map<string, number>(
    (statusRows as { status: string; n: string }[]).map((row) => [
      row.status,
      Number(row.n),
    ]),
  );
  const succeeded = byPcafeStatus.get("evaluated") ?? 0;
  const failed = byPcafeStatus.get("failed") ?? 0;
  const effectiveness = {
    ...autonomyEffectiveness({
      executed: succeeded + failed,
      succeeded,
      failed,
      blocked: byPcafeStatus.get("blocked") ?? 0,
      rejected: byPcafeStatus.get("rejected") ?? 0,
    }),
    executed: succeeded + failed,
    succeeded,
    failed,
    blocked: byPcafeStatus.get("blocked") ?? 0,
    rejected: byPcafeStatus.get("rejected") ?? 0,
  };

  const { rows: detectionRows } = await pool.query(
    `select id, kind, dedupe_key, priority, title, body, href, evidence,
            status, suppressed_reason, notifications_created, detected_at,
            notified_at, resolved_at
       from detection_events
      where organization_id = $1
      order by detected_at desc, id desc
      limit 20`,
    [organizationId],
  );
  const { rows: detectionCountRows } = await pool.query(
    `select status, count(*)::bigint as n
       from detection_events
      where organization_id = $1
      group by status`,
    [organizationId],
  );
  const detectionByStatus = new Map<string, number>(
    (detectionCountRows as { status: string; n: string }[]).map((row) => [
      row.status,
      Number(row.n),
    ]),
  );
  const detectionCounts = {
    detected: detectionByStatus.get("detected") ?? 0,
    notified: detectionByStatus.get("notified") ?? 0,
    suppressed: detectionByStatus.get("suppressed") ?? 0,
    resolved: detectionByStatus.get("resolved") ?? 0,
    total: [...detectionByStatus.values()].reduce((sum, n) => sum + n, 0),
  };

  const { rows: queueRows } = await pool.query(
    `select status, count(*)::bigint as n,
            min(created_at) filter (
              where status = 'queued' and scheduled_for <= $2::timestamptz
            ) as oldest_queued_at
       from operator_tasks
      where organization_id = $1
      group by status`,
    [organizationId, nowIso],
  );
  const queueByStatus: Record<string, number> = {};
  let oldestQueuedAt: string | null = null;
  for (const row of queueRows as Record<string, unknown>[]) {
    queueByStatus[row.status as string] = Number(row.n);
    const oldest = iso(row.oldest_queued_at as string | Date | null);
    if (oldest && (oldestQueuedAt === null || oldest < oldestQueuedAt)) {
      oldestQueuedAt = oldest;
    }
  }
  const { rows: priorityRows } = await pool.query(
    `select priority, count(*)::bigint as n
       from operator_tasks
      where organization_id = $1 and status = 'queued'
      group by priority
      order by priority desc`,
    [organizationId],
  );

  const overview: ScalingOverview = {
    organizationId,
    generatedAt: nowIso,
    settings: {
      enabled: settingsRow?.enabled ?? false,
      autonomyLevel: settingsRow ? Number(settingsRow.autonomy_level) : 2,
      pausedUntil: iso(settingsRow?.paused_until),
      pauseReason: settingsRow?.pause_reason ?? null,
    },
    mandates: (mandateRows as Record<string, unknown>[]).map(
      toMandateDelegation,
    ),
    executions,
    nextCursor,
    effectiveness,
    detections: (detectionRows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      kind: row.kind as string,
      dedupeKey: row.dedupe_key as string,
      priority: row.priority as string,
      title: row.title as string,
      body: row.body as string,
      href: row.href as string,
      evidence: row.evidence,
      status: row.status as string,
      suppressedReason: (row.suppressed_reason as string | null) ?? null,
      notificationsCreated: Number(row.notifications_created),
      detectedAt: iso(row.detected_at as string | Date) as string,
      notifiedAt: iso(row.notified_at as string | Date | null),
      resolvedAt: iso(row.resolved_at as string | Date | null),
    })),
    detectionCounts,
    queue: {
      queued: queueByStatus.queued ?? 0,
      running: queueByStatus.running ?? 0,
      failed: queueByStatus.failed ?? 0,
      blocked: queueByStatus.blocked ?? 0,
      done: queueByStatus.done ?? 0,
      cancelled: queueByStatus.cancelled ?? 0,
      byStatus: queueByStatus,
      oldestQueuedAt,
      oldestQueuedAgeMinutes: oldestQueuedAt
        ? Math.max(
            0,
            Math.floor(
              (now.getTime() - new Date(oldestQueuedAt).getTime()) / 60_000,
            ),
          )
        : null,
      queuedByPriority: (
        priorityRows as { priority: number; n: string }[]
      ).map((row) => ({
        priority: Number(row.priority),
        count: Number(row.n),
      })),
    },
    cache: overviewCache.stats,
  };
  overviewCache.set(cacheKey, overview);
  return { ...overview, cache: overviewCache.stats };
}

/* --------------------- mandate delegation update ------------------- */

/**
 * Update a mandate's delegated-execution settings. Daily limit must be
 * at least the single limit (also a DB check), execution limit 1-1000;
 * null clears a daily limit. Role/MFA enforcement stays at the route
 * guard (autonomy:manage), like setMandateStatus; the change is audited.
 */
export async function updateMandateDelegation(
  pool: Pool,
  input: {
    organizationId: string;
    mandateId: string;
    actorUserId: string;
    dailyLimitMinor: number | null;
    dailyExecutionLimit: number | null;
    autoExecute: boolean;
  },
): Promise<MandateDelegationRecord> {
  if (!UUID.test(input.mandateId)) {
    throw new ScalingError(400, "Wybierz mandat do aktualizacji delegowania.");
  }
  if (
    input.dailyLimitMinor !== null &&
    (!Number.isInteger(input.dailyLimitMinor) || input.dailyLimitMinor <= 0)
  ) {
    throw new ScalingError(
      422,
      "Limit dzienny mandatu musi być dodatnią kwotą w groszach albo pusty (brak limitu dziennego).",
    );
  }
  if (
    input.dailyExecutionLimit !== null &&
    (!Number.isInteger(input.dailyExecutionLimit) ||
      input.dailyExecutionLimit < 1 ||
      input.dailyExecutionLimit > 1000)
  ) {
    throw new ScalingError(
      422,
      "Dzienny limit liczby wykonań delegowanych musi być liczbą 1-1000 albo pusty (brak limitu).",
    );
  }
  if (typeof input.autoExecute !== "boolean") {
    throw new ScalingError(
      422,
      "Wykonanie delegowane mandatu (auto_execute) musi być włączone albo wyłączone.",
    );
  }

  const client: PoolClient = await pool.connect();
  try {
    await client.query("begin");
    const { rows: existing } = await client.query(
      `select id, single_limit_minor, status from mandates
        where organization_id = $1 and id = $2 for update`,
      [input.organizationId, input.mandateId],
    );
    const current = existing[0] as
      | { id: string; single_limit_minor: string; status: string }
      | undefined;
    if (!current) {
      await client.query("rollback");
      throw new ScalingError(404, "Mandat nie istnieje.");
    }
    if (
      input.dailyLimitMinor !== null &&
      input.dailyLimitMinor < Number(current.single_limit_minor)
    ) {
      await client.query("rollback");
      throw new ScalingError(
        422,
        "Limit dzienny mandatu nie może być niższy od limitu jednorazowego.",
      );
    }
    await client.query(
      `update mandates
          set daily_limit_minor = $3,
              daily_execution_limit = $4,
              auto_execute = $5,
              updated_at = now()
        where organization_id = $1 and id = $2`,
      [
        input.organizationId,
        input.mandateId,
        input.dailyLimitMinor,
        input.dailyExecutionLimit,
        input.autoExecute,
      ],
    );
    await appendAudit(client, {
      organizationId: input.organizationId,
      actor: input.actorUserId,
      action: "autonomy.mandate.delegation_updated",
      subject: input.mandateId,
      occurredAt: new Date().toISOString(),
      details: {
        dailyLimitMinor:
          input.dailyLimitMinor === null ? "" : String(input.dailyLimitMinor),
        dailyExecutionLimit:
          input.dailyExecutionLimit === null
            ? ""
            : String(input.dailyExecutionLimit),
        autoExecute: String(input.autoExecute),
      },
    });
    await client.query("commit");
    invalidateScalingCache(input.organizationId);
    const now = new Date();
    const { rows } = await pool.query(
      `${MANDATE_DELEGATION_SELECT(now)}
        where m.organization_id = $2 and m.id = $4`,
      [now.toISOString(), input.organizationId, usagePeriod(now), input.mandateId],
    );
    return toMandateDelegation(rows[0] as Record<string, unknown>);
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
