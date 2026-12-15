import type { Pool, PoolClient } from "pg";
import nodemailer from "nodemailer";
import {
  notificationDecision,
  type NotificationPriority,
} from "../../domain/command.ts";
import {
  buildDigestSummary,
  digestTitlePl,
  evaluateEscalation,
  voiceChannelStatus,
  DEFAULT_ESCALATION_POLICY,
  type DigestSourceItem,
  type EscalationCandidate,
  type EscalationPolicy,
  type NotificationCategory,
} from "../../domain/lumenPlus.ts";
import { appendAudit } from "../audit.ts";
import { smtpConfig } from "../briefing/email.ts";
import { getNotificationPreferences } from "../command/service.ts";
import { coreBrainConfig } from "../coreBrain/client.ts";
import { pushConfig, sendPushToUser } from "../push/service.ts";
import { sendSmsNotification, signSmsStatus } from "../sign-sms/service.ts";

/**
 * NOTIFICATION CENTRE extras (LUMEN+, migracja 0058): the daily
 * digest and the critical-alert voice escalation policy.
 *
 * The digest is built ONLY from notifications that already exist for
 * this organization and user — it summarises, never invents. The
 * escalation NEVER places or fakes a voice call: while the CORE
 * voice bridge (CF-14) is down, the event records the true channel
 * status and the fallback (push/SMS through the normal notification
 * pipeline, with its own honest per-channel statuses) is what runs.
 */

export class NotificationsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "NotificationsError";
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

export function hourWarsaw(now = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Warsaw",
      hour: "2-digit",
      hour12: false,
    }).format(now),
  ) % 24;
}

export function dateWarsaw(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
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

/* ------------------------- channel delivery ------------------------- */

interface ChannelOutcome {
  channel: string;
  status: string;
}

/**
 * Deliver one notification on the external channels the decision
 * opened, recording the honest per-channel result — the same
 * contract as refreshNotifications in the command service.
 */
async function deliverExternalChannels(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: {
    title: string;
    body: string;
    href: string | null;
    priority: NotificationPriority;
    category: NotificationCategory;
    notificationId: string;
  },
): Promise<ChannelOutcome[]> {
  const prefs = await getNotificationPreferences(pool, organizationId, userId);
  const emailCfg = smtpConfig();
  const pushCfg = pushConfig();
  const smsConfigured = (await signSmsStatus()).justsend.configured;
  const decision = notificationDecision({
    priority: input.priority,
    prefs,
    hourWarsaw: hourWarsaw(),
    lastSameDedupeMinutesAgo: null,
    emailConfigured: Boolean(emailCfg),
    pushConfigured: pushCfg.configured,
    smsConfigured,
    categoryBreaksQuiet: input.category === "security" ||
      input.category === "statutory_deadline"
      ? prefs.breakQuietCategories.includes(input.category)
      : false,
  });
  const channels: ChannelOutcome[] = decision.channels.map((c) => ({
    channel: c.channel,
    status: c.status,
  }));
  const { rows: userRows } = await pool.query(
    `select email from users where id = $1`,
    [userId],
  );
  const userEmail = userRows[0]?.email as string | undefined;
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
          subject: `SALDO: ${input.title}`,
          text: input.body,
        });
        channel.status = info.messageId ? "delivered" : "failed";
      } catch {
        channel.status = "failed";
      }
    }
    if (channel.channel === "push" && pushCfg.configured) {
      try {
        const result = await sendPushToUser(pool, userId, {
          title: `SALDO: ${input.title}`,
          body: input.body,
          url: input.href ?? "/notifications",
        });
        channel.status = result.sent > 0 ? "delivered" : "failed";
      } catch {
        channel.status = "failed";
      }
    }
  }
  const smsChannel = channels.find((c) => c.channel === "sms");
  if (smsChannel?.status === "deliver") {
    try {
      const smsResult = await sendSmsNotification(pool, organizationId, userId, {
        templateKind: input.priority === "critical" ? "critical" : "deadline",
        title: input.title,
        notificationId: input.notificationId,
      });
      smsChannel.status =
        smsResult.status === "sent"
          ? "sent"
          : smsResult.status === "skipped_no_consent"
            ? "skipped_no_consent"
            : smsResult.status;
    } catch {
      smsChannel.status = "failed";
    }
  }
  return channels;
}

/* ------------------------------- digest ----------------------------- */

export interface DigestView {
  readonly id: string;
  readonly digestDate: string;
  readonly itemCount: number;
  readonly items: readonly DigestSourceItem[];
  readonly channels: readonly ChannelOutcome[];
  readonly createdAt: string;
}

function digestView(row: Record<string, unknown>): DigestView {
  return {
    id: row.id as string,
    digestDate:
      row.digest_date instanceof Date
        ? row.digest_date.toISOString().slice(0, 10)
        : String(row.digest_date).slice(0, 10),
    itemCount: Number(row.item_count),
    items: (row.items ?? []) as DigestSourceItem[],
    channels: (row.channels ?? []) as ChannelOutcome[],
    createdAt: iso(row.created_at),
  };
}

export async function listDigests(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<DigestView[]> {
  const { rows } = await pool.query(
    `select * from notification_digests
      where organization_id = $1 and user_id = $2
      order by digest_date desc limit 14`,
    [organizationId, userId],
  );
  return rows.map((row: Record<string, unknown>) => digestView(row));
}

/**
 * Build today's digest for one user from their existing
 * notifications since the previous digest (or the last 24 hours).
 * Idempotent per day: a second build returns the stored digest.
 * The digest itself is delivered once, as a single notification —
 * that is the whole point: one summary instead of serial alerts.
 */
export async function buildDailyDigest(
  pool: Pool,
  organizationId: string,
  userId: string,
  now = new Date(),
): Promise<{ digest: DigestView; created: boolean }> {
  const today = dateWarsaw(now);
  const { rows: existing } = await pool.query(
    `select * from notification_digests
      where organization_id = $1 and user_id = $2 and digest_date = $3`,
    [organizationId, userId, today],
  );
  if (existing[0]) {
    return { digest: digestView(existing[0]), created: false };
  }
  const { rows: previous } = await pool.query(
    `select created_at from notification_digests
      where organization_id = $1 and user_id = $2
      order by digest_date desc limit 1`,
    [organizationId, userId],
  );
  const since = previous[0]
    ? new Date(previous[0].created_at as string)
    : new Date(now.getTime() - 24 * 3600 * 1000);
  const { rows } = await pool.query(
    `select id, category, priority, title, body, href, created_at
       from notifications
      where organization_id = $1 and user_id = $2
        and created_at > $3 and status <> 'suppressed'
        and category <> 'digest'
      order by created_at asc limit 200`,
    [organizationId, userId, since.toISOString()],
  );
  const items: DigestSourceItem[] = (rows as Record<string, unknown>[]).map(
    (row) => ({
      id: row.id as string,
      category: row.category as NotificationCategory,
      priority: row.priority as NotificationPriority,
      title: row.title as string,
      body: row.body as string,
      href: (row.href as string | null) ?? null,
      createdAt: iso(row.created_at),
    }),
  );
  const summary = buildDigestSummary(items);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows: inserted } = await client.query(
      `insert into notification_digests
         (organization_id, user_id, digest_date, item_count, items, channels)
       values ($1,$2,$3,$4,$5::jsonb,'[]'::jsonb)
       on conflict (organization_id, user_id, digest_date) do nothing
       returning *`,
      [
        organizationId,
        userId,
        today,
        summary.itemCount,
        JSON.stringify(summary.items),
      ],
    );
    if (!inserted[0]) {
      await client.query("rollback");
      const { rows: raced } = await pool.query(
        `select * from notification_digests
          where organization_id = $1 and user_id = $2 and digest_date = $3`,
        [organizationId, userId, today],
      );
      return { digest: digestView(raced[0]), created: false };
    }
    const digestRow = inserted[0] as Record<string, unknown>;
    const title = digestTitlePl(summary.itemCount);
    const body =
      summary.itemCount === 0
        ? "Brak nowych powiadomień od poprzedniego podsumowania."
        : summary.items
            .slice(0, 5)
            .map((item) => `• ${item.title}`)
            .join("\n");
    const { rows: notif } = await client.query(
      `insert into notifications
         (organization_id, user_id, dedupe_key, priority, category, title,
          body, href, status, channels)
       values ($1,$2,$3,'normal','digest',$4,$5,'/notifications','unread','[]'::jsonb)
       returning id`,
      [organizationId, userId, `digest:${today}`, title, body],
    );
    await client.query("commit");
    const channels = await deliverExternalChannels(
      pool,
      organizationId,
      userId,
      {
        title,
        body,
        href: "/notifications",
        priority: "normal",
        category: "digest",
        notificationId: notif[0].id as string,
      },
    );
    await pool.query(
      `update notifications set channels = $2::jsonb where id = $1`,
      [notif[0].id, JSON.stringify(channels)],
    );
    await pool.query(
      `update notification_digests set channels = $2::jsonb where id = $1`,
      [digestRow.id, JSON.stringify(channels)],
    );
    return {
      digest: digestView({ ...digestRow, channels }),
      created: true,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Scheduler handler: digests for users whose digest hour is now. */
export async function runDigestCron(
  pool: Pool,
  now = new Date(),
): Promise<{ built: number; skipped: number }> {
  const hour = hourWarsaw(now);
  const { rows } = await pool.query(
    `select p.organization_id, p.user_id
       from notification_preferences p
       join memberships m
         on m.organization_id = p.organization_id and m.user_id = p.user_id
      where p.digest_enabled = true and p.digest_hour = $1`,
    [hour],
  );
  let built = 0;
  let skipped = 0;
  for (const row of rows as Record<string, unknown>[]) {
    const result = await buildDailyDigest(
      pool,
      row.organization_id as string,
      row.user_id as string,
      now,
    );
    if (result.created) built += 1;
    else skipped += 1;
  }
  return { built, skipped };
}

/* ----------------------------- escalation --------------------------- */

export async function getEscalationPolicy(
  pool: Pool,
  organizationId: string,
): Promise<EscalationPolicy> {
  const { rows } = await pool.query(
    `select * from escalation_policies where organization_id = $1`,
    [organizationId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return { ...DEFAULT_ESCALATION_POLICY };
  return {
    enabled: row.enabled as boolean,
    statutoryHours: Number(row.statutory_hours),
    pcafeWaitHours: Number(row.pcafe_wait_hours),
    securityEnabled: row.security_enabled as boolean,
    maxAttempts: Number(row.max_attempts),
    callQuietFromHour: Number(row.call_quiet_from_hour),
    callQuietToHour: Number(row.call_quiet_to_hour),
  };
}

export async function setEscalationPolicy(
  pool: Pool,
  organizationId: string,
  userId: string,
  input: Record<string, unknown>,
): Promise<EscalationPolicy> {
  const current = await getEscalationPolicy(pool, organizationId);
  const intIn = (key: string, fallback: number, min: number, max: number) => {
    const value = Number(input[key]);
    return Number.isInteger(value) && value >= min && value <= max
      ? value
      : fallback;
  };
  const bool = (key: string, fallback: boolean) =>
    typeof input[key] === "boolean" ? (input[key] as boolean) : fallback;
  const policy: EscalationPolicy = {
    enabled: bool("enabled", current.enabled),
    statutoryHours: intIn("statutoryHours", current.statutoryHours, 1, 168),
    pcafeWaitHours: intIn("pcafeWaitHours", current.pcafeWaitHours, 1, 720),
    securityEnabled: bool("securityEnabled", current.securityEnabled),
    maxAttempts: intIn("maxAttempts", current.maxAttempts, 1, 10),
    callQuietFromHour: intIn("callQuietFromHour", current.callQuietFromHour, 0, 23),
    callQuietToHour: intIn("callQuietToHour", current.callQuietToHour, 0, 23),
  };
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into escalation_policies
         (organization_id, enabled, statutory_hours, pcafe_wait_hours,
          security_enabled, max_attempts, call_quiet_from_hour,
          call_quiet_to_hour, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (organization_id) do update set
         enabled=excluded.enabled, statutory_hours=excluded.statutory_hours,
         pcafe_wait_hours=excluded.pcafe_wait_hours,
         security_enabled=excluded.security_enabled,
         max_attempts=excluded.max_attempts,
         call_quiet_from_hour=excluded.call_quiet_from_hour,
         call_quiet_to_hour=excluded.call_quiet_to_hour,
         updated_by=excluded.updated_by, updated_at=now()`,
      [
        organizationId, policy.enabled, policy.statutoryHours,
        policy.pcafeWaitHours, policy.securityEnabled, policy.maxAttempts,
        policy.callQuietFromHour, policy.callQuietToHour, userId,
      ],
    );
    await audit(client, organizationId, userId, "escalation.policy_updated", organizationId, {
      statutoryHours: String(policy.statutoryHours),
      pcafeWaitHours: String(policy.pcafeWaitHours),
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return policy;
}

/** True when CORE is configured AND this org's brain link is enabled. */
export async function coreConfiguredForOrg(
  pool: Pool,
  organizationId: string,
): Promise<boolean> {
  if (!coreBrainConfig().configured) return false;
  const { rows } = await pool.query(
    `select enabled from core_brain_links where organization_id = $1`,
    [organizationId],
  );
  return rows[0] ? (rows[0].enabled as boolean) : false;
}

export async function getVoiceStatus(pool: Pool, organizationId: string) {
  return voiceChannelStatus({
    coreConfigured: await coreConfiguredForOrg(pool, organizationId),
  });
}

export interface EscalationEventView {
  readonly id: string;
  readonly triggerKind: string;
  readonly subjectRef: string;
  readonly status: string;
  readonly voiceStatus: string;
  readonly detail: Record<string, unknown>;
  readonly attempts: number;
  readonly createdAt: string;
}

export async function listEscalationEvents(
  pool: Pool,
  organizationId: string,
): Promise<EscalationEventView[]> {
  const { rows } = await pool.query(
    `select * from escalation_events
      where organization_id = $1
      order by created_at desc limit 30`,
    [organizationId],
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    triggerKind: row.trigger_kind as string,
    subjectRef: row.subject_ref as string,
    status: row.status as string,
    voiceStatus: row.voice_status as string,
    detail: (row.detail ?? {}) as Record<string, unknown>,
    attempts: Number(row.attempts),
    createdAt: iso(row.created_at),
  }));
}

interface CandidateRow {
  readonly candidate: EscalationCandidate;
  readonly dedupeKey: string;
}

async function collectCandidates(
  pool: Pool,
  organizationId: string,
  today: string,
): Promise<CandidateRow[]> {
  const candidates: CandidateRow[] = [];
  const attempts = async (dedupeKey: string): Promise<number> => {
    const { rows } = await pool.query(
      `select count(*)::int as n from escalation_events
        where organization_id = $1 and dedupe_key = $2`,
      [organizationId, dedupeKey],
    );
    return Number(rows[0]?.n ?? 0);
  };
  const { rows: deadlines } = await pool.query(
    `select d.id, d.title, c.number,
            extract(epoch from ((d.due_date + interval '1 day') - now())) / 3600
              as hours_until
       from case_deadlines d join cases c on c.id = d.case_id
      where d.organization_id = $1 and d.status = 'open' and d.kind = 'statutory'
        and c.status not in ('completed', 'rejected')
      order by d.due_date asc limit 20`,
    [organizationId],
  );
  for (const row of deadlines as Record<string, unknown>[]) {
    const dedupeKey = `statutory:${row.id}:${today}`;
    candidates.push({
      dedupeKey,
      candidate: {
        kind: "statutory_deadline",
        subjectRef: `${row.number}: ${row.title}`,
        hoursUntil: Number(row.hours_until),
        attemptsToday: await attempts(dedupeKey),
      },
    });
  }
  const { rows: pcafe } = await pool.query(
    `select id, action, counterparty_label, subject_type,
            extract(epoch from (now() - created_at)) / 3600 as waiting_hours
       from pcafe_operations
      where organization_id = $1 and status = 'awaiting_approval'
      order by created_at asc limit 20`,
    [organizationId],
  );
  for (const row of pcafe as Record<string, unknown>[]) {
    const dedupeKey = `pcafe:${row.id}:${today}`;
    candidates.push({
      dedupeKey,
      candidate: {
        kind: "pcafe_wait",
        subjectRef: `${row.action} · ${(row.counterparty_label as string) ?? row.subject_type}`,
        waitingHours: Number(row.waiting_hours),
        attemptsToday: await attempts(dedupeKey),
      },
    });
  }
  const { rows: breaches } = await pool.query(
    `select id, title from gdpr_breach_incidents
      where organization_id = $1 and status in ('detected', 'assessing')
      order by detected_at asc limit 10`,
    [organizationId],
  );
  for (const row of breaches as Record<string, unknown>[]) {
    const dedupeKey = `security:breach:${row.id}:${today}`;
    candidates.push({
      dedupeKey,
      candidate: {
        kind: "security",
        subjectRef: `Incydent RODO: ${row.title}`,
        attemptsToday: await attempts(dedupeKey),
      },
    });
  }
  const { rows: detections } = await pool.query(
    `select id, title from detection_events
      where organization_id = $1 and priority = 'critical'
        and status = 'detected'
      order by detected_at asc limit 10`,
    [organizationId],
  );
  for (const row of detections as Record<string, unknown>[]) {
    const dedupeKey = `security:detection:${row.id}:${today}`;
    candidates.push({
      dedupeKey,
      candidate: {
        kind: "security",
        subjectRef: row.title as string,
        attemptsToday: await attempts(dedupeKey),
      },
    });
  }
  return candidates;
}

/**
 * Evaluate every escalation trigger of one organization. Each
 * escalated trigger writes an event with the TRUE voice status and —
 * when the fallback runs — a critical notification to the org's
 * owners/admins through the normal pipeline. No call is ever placed
 * or reported while the voice bridge is down.
 */
export async function evaluateEscalations(
  pool: Pool,
  organizationId: string,
  now = new Date(),
): Promise<{
  evaluated: number;
  escalated: number;
  events: EscalationEventView[];
}> {
  const policy = await getEscalationPolicy(pool, organizationId);
  const voice = await getVoiceStatus(pool, organizationId);
  const today = dateWarsaw(now);
  const candidates = await collectCandidates(pool, organizationId, today);
  const { rows: recipients } = await pool.query(
    `select user_id from memberships
      where organization_id = $1 and role in ('owner', 'admin')
      order by role, user_id`,
    [organizationId],
  );
  const created: EscalationEventView[] = [];
  let escalated = 0;
  for (const { candidate, dedupeKey } of candidates) {
    const decision = evaluateEscalation({
      candidate,
      policy,
      hourWarsaw: hourWarsaw(now),
      voice,
    });
    if (decision.status === "skipped") continue;
    // Repeat evaluations of a terminal-for-today state do not pile up
    // duplicate events; a fallback send is always a fresh attempt.
    const { rows: lastRows } = await pool.query(
      `select status from escalation_events
        where organization_id = $1 and dedupe_key = $2
        order by created_at desc limit 1`,
      [organizationId, dedupeKey],
    );
    const lastStatus = lastRows[0]?.status as string | undefined;
    if (
      (decision.status === "attempts_exhausted" ||
        decision.status === "suppressed_quiet") &&
      lastStatus === decision.status
    ) {
      continue;
    }
    let fallbackChannels: ChannelOutcome[] = [];
    if (decision.sendFallback) {
      for (const recipient of recipients as Record<string, unknown>[]) {
        const userId = recipient.user_id as string;
        const { rows: notif } = await pool.query(
          `insert into notifications
             (organization_id, user_id, dedupe_key, priority, category,
              title, body, href, status, channels)
           values ($1,$2,$3,'critical',$4,$5,$6,'/notifications','unread','[]'::jsonb)
           returning id`,
          [
            organizationId,
            userId,
            `escalation:${dedupeKey}:${candidate.attemptsToday + 1}`,
            candidate.kind === "statutory_deadline"
              ? "statutory_deadline"
              : "security",
            "Eskalacja alertu krytycznego",
            `${candidate.subjectRef} — ${decision.reasonPl}`,
          ],
        );
        const channels = await deliverExternalChannels(
          pool,
          organizationId,
          userId,
          {
            title: "Eskalacja alertu krytycznego",
            body: `${candidate.subjectRef} — ${decision.reasonPl}`,
            href: "/notifications",
            priority: "critical",
            category:
              candidate.kind === "statutory_deadline"
                ? "statutory_deadline"
                : "security",
            notificationId: notif[0].id as string,
          },
        );
        await pool.query(
          `update notifications set channels = $2::jsonb where id = $1`,
          [notif[0].id, JSON.stringify(channels)],
        );
        fallbackChannels = channels;
      }
      escalated += 1;
    }
    const status = decision.sendFallback
      ? voice.code === "ready"
        ? "fallback_sent"
        : "voice_not_configured"
      : decision.status;
    const { rows: inserted } = await pool.query(
      `insert into escalation_events
         (organization_id, trigger_kind, subject_ref, dedupe_key, status,
          voice_status, detail, attempts)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
       returning *`,
      [
        organizationId,
        candidate.kind,
        candidate.subjectRef,
        dedupeKey,
        status,
        voice.code,
        JSON.stringify({
          reasonPl: decision.reasonPl,
          voiceLabelPl: voice.labelPl,
          fallbackChannels,
        }),
        candidate.attemptsToday + 1,
      ],
    );
    created.push({
      id: inserted[0].id as string,
      triggerKind: candidate.kind,
      subjectRef: candidate.subjectRef,
      status,
      voiceStatus: voice.code,
      detail: (inserted[0].detail ?? {}) as Record<string, unknown>,
      attempts: candidate.attemptsToday + 1,
      createdAt: iso(inserted[0].created_at),
    });
  }
  return { evaluated: candidates.length, escalated, events: created };
}

/** Scheduler handler: evaluate escalations for every organization. */
export async function runEscalationCron(
  pool: Pool,
  now = new Date(),
): Promise<{ organizations: number; escalated: number }> {
  const { rows } = await pool.query(`select id from organizations`);
  let escalated = 0;
  for (const row of rows as Record<string, unknown>[]) {
    const result = await evaluateEscalations(pool, row.id as string, now);
    escalated += result.escalated;
  }
  return { organizations: rows.length, escalated };
}
