import { NextResponse } from "next/server";
import type { Pool } from "pg";
import {
  INTEGRATION_REGISTER,
  computeMrr,
  isPrivacyRequestOverdue,
  validateAdminAction,
} from "@/domain/admin";
import { profileOfKind, type ProfileId } from "@/domain/command";
import type { OrganizationKind } from "@/domain/organizations";
import { isPlatformAdmin } from "@/domain/scheduler";
import { currentUser, type CurrentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { checkReadiness } from "@/server/health";
import { databaseNotConfigured, jsonError } from "@/server/http";
import { validateProductionConfig } from "@/server/productionGuard";
import { runRetentionCleanup } from "@/server/privacy/retention";
import { listBillingDisputes } from "@/server/billing/disputes";
import { canSubmitEvidence } from "@/domain/billingDisputes";

/**
 * Panel administratora platformy (migracja 0045): kokpit operacyjny
 * i akcje administratorskie. Dostęp wyłącznie dla allowlisty
 * PLATFORM_ADMIN_EMAILS — właściciel organizacji NIE jest adminem
 * platformy. Każdy podgląd kokpitu i każda akcja trafiają do
 * platform_audit_log. Podgląd wsparcia to wyłącznie metadane:
 * bez sald, transakcji i treści dokumentów klientów.
 */

export type PlatformAdminGuard =
  | { error: NextResponse }
  | { pool: Pool; user: CurrentUser };

export async function requirePlatformAdmin(): Promise<PlatformAdminGuard> {
  const pool = getPool();
  if (!pool) return { error: await databaseNotConfigured() };
  const user = await currentUser(pool);
  if (!user) return { error: await jsonError(401, "Wymagane zalogowanie.") };
  if (!isPlatformAdmin(user.email, process.env.PLATFORM_ADMIN_EMAILS)) {
    return {
      error: await jsonError(
        403,
        "Brak uprawnień administratora platformy (PLATFORM_ADMIN_EMAILS).",
      ),
    };
  }
  return { pool, user };
}

interface AuditEntry {
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

async function writeAudit(
  pool: Pool,
  admin: CurrentUser,
  entry: AuditEntry,
): Promise<void> {
  await pool.query(
    `insert into platform_audit_log
       (admin_user_id, admin_email, action, target_type, target_id, reason, metadata)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      admin.id,
      admin.email,
      entry.action,
      entry.targetType ?? null,
      entry.targetId ?? null,
      entry.reason ?? null,
      JSON.stringify(entry.metadata ?? {}),
    ],
  );
}

async function count(pool: Pool, sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query(sql, params);
  return Number((rows[0] as { n: string | number }).n);
}

const GLOBAL_KILL_SWITCH_KEY = "global_autonomy_disabled";

async function globalAutonomyDisabled(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query(
    "select value from platform_settings where key = $1",
    [GLOBAL_KILL_SWITCH_KEY],
  );
  const value = (rows[0] as { value: unknown } | undefined)?.value;
  return value === true;
}

/* ------------------------------ overview ----------------------------- */

export async function getAdminOverview(
  pool: Pool,
  adminUser: CurrentUser,
  query?: string,
) {
  const now = new Date();
  const q = (query ?? "").trim().slice(0, 200);
  const like = q ? `%${q}%` : null;

  await writeAudit(pool, adminUser, {
    action: "admin.overview.view",
    metadata: q ? { q } : {},
  });

  const [
    usersTotal,
    organizationsTotal,
    membersTotal,
    orgKindRows,
    subscriptionRows,
    failedPayments30d,
    openPrivacy,
    overduePrivacyRows,
    deadLetterTasks,
    queuedTasks,
    health,
    userRows,
    organizationRows,
    subscriptionListRows,
    billingEventRows,
    privacyRows,
    taskStatusRows,
    deadLetterRows,
    aiCostRows,
    smsCost,
    signCost,
    announcementRows,
    killDisabled,
    auditRows,
  ] = await Promise.all([
    count(pool, "select count(*)::int as n from users"),
    count(pool, "select count(*)::int as n from organizations"),
    count(pool, "select count(*)::int as n from memberships"),
    pool.query("select kind, count(*)::int as n from organizations group by kind"),
    pool.query(
      "select status, price_gross_minor from subscriptions",
    ),
    // billing_invoices.status to wolny tekst Stripe (draft/open/paid/void/
    // uncollectible); pewny sygnał nieudanej płatności to zdarzenie webhooka.
    count(
      pool,
      `select count(*)::int as n from billing_events
        where type like 'invoice.payment_failed'
          and processed_at >= now() - interval '30 days'`,
    ),
    count(
      pool,
      `select count(*)::int as n from privacy_requests
        where status in ('submitted', 'in_progress')`,
    ),
    pool.query(
      `select status, due_at from privacy_requests
        where status in ('submitted', 'in_progress') and due_at < now()`,
    ),
    count(
      pool,
      `select count(*)::int as n from operator_tasks
        where status in ('failed', 'blocked')`,
    ),
    count(
      pool,
      "select count(*)::int as n from operator_tasks where status = 'queued'",
    ),
    checkReadiness(pool),
    pool.query(
      `select id, email, display_name, created_at, mfa_enabled,
              email_verified_at
         from users
        where ($1::text is null or email ilike $1 or display_name ilike $1)
        order by created_at desc
        limit 50`,
      [like],
    ),
    pool.query(
      `select o.id, o.legal_name, o.kind, o.created_at,
              (select count(*)::int from memberships m
                where m.organization_id = o.id) as members,
              (select count(*)::int from documents d
                where d.organization_id = o.id) as documents
         from organizations o
        where ($1::text is null or o.legal_name ilike $1
               or o.nip ilike $1 or o.id::text = $2)
        order by o.created_at desc
        limit 50`,
      [like, q],
    ),
    pool.query(
      `select s.id, s.organization_id, o.legal_name as organization_name,
              s.plan_id, s.status, s.price_gross_minor,
              s.current_period_end, s.trial_end
         from subscriptions s
         join organizations o on o.id = s.organization_id
        order by s.created_at desc
        limit 50`,
    ),
    pool.query(
      `select stripe_event_id as id, type, processed_at
         from billing_events
        order by processed_at desc
        limit 20`,
    ),
    pool.query(
      `select pr.id, pr.type, pr.status, pr.due_at, pr.created_at,
              pr.organization_id, pr.note, u.email as user_email
         from privacy_requests pr
         join users u on u.id = pr.user_id
        order by (pr.status in ('submitted', 'in_progress')
                  and pr.due_at < now()) desc,
                 pr.due_at asc
        limit 100`,
    ),
    pool.query(
      "select status, count(*)::int as n from operator_tasks group by status",
    ),
    pool.query(
      `select id, kind, status, error, organization_id
         from operator_tasks
        where status in ('failed', 'blocked')
        order by updated_at desc
        limit 20`,
    ),
    // ai_usage nie ma kosztu w PLN: koszt to cost_micro_usd (mikro-USD).
    pool.query(
      `select count(*)::int as calls,
              coalesce(sum(prompt_tokens), 0)::bigint as prompt_tokens,
              coalesce(sum(completion_tokens), 0)::bigint as completion_tokens,
              coalesce(sum(cost_micro_usd), 0)::bigint as cost_micro_usd
         from ai_usage
        where created_at >= date_trunc('month', now())`,
    ),
    count(
      pool,
      `select coalesce(sum(cost_minor), 0)::bigint as n from sms_messages
        where created_at >= date_trunc('month', now())`,
    ),
    count(
      pool,
      `select coalesce(sum(cost_minor), 0)::bigint as n from sign_envelopes
        where created_at >= date_trunc('month', now())`,
    ),
    pool.query(
      `select id, title, body, level, active, starts_at, ends_at, created_at
         from platform_announcements
        order by created_at desc
        limit 50`,
    ),
    globalAutonomyDisabled(pool),
    pool.query(
      `select id, admin_email, action, target_type, target_id, reason, created_at
         from platform_audit_log
        order by created_at desc
        limit 20`,
    ),
  ]);

  const subscriptions = subscriptionRows.rows as {
    status: string;
    price_gross_minor: number | null;
  }[];
  const byStatus = (status: string) =>
    subscriptions.filter((s) => s.status === status).length;

  const organizationsByProfile: Record<ProfileId, number> = {
    PRIVATE: 0,
    JDG: 0,
    COMPANY: 0,
    FOUNDATION: 0,
  };
  for (const row of orgKindRows.rows as { kind: OrganizationKind; n: number }[]) {
    organizationsByProfile[profileOfKind(row.kind)] += Number(row.n);
  }

  const ai = aiCostRows.rows[0] as {
    calls: number;
    prompt_tokens: string | number;
    completion_tokens: string | number;
    cost_micro_usd: string | number;
  };
  const aiCalls = Number(ai.calls);
  const aiTokens = Number(ai.prompt_tokens) + Number(ai.completion_tokens);
  const aiCostMicroUsd = Number(ai.cost_micro_usd);
  const aiMonth =
    `${aiCalls} wywołań · ${aiTokens} tokenów · ` +
    `${(aiCostMicroUsd / 1_000_000).toFixed(2)} USD ` +
    `(koszt AI liczony w USD — ai_usage.cost_micro_usd; brak kosztu w PLN)`;

  return {
    generatedAt: now.toISOString(),
    // Production readiness cockpit (names only — validateProductionConfig
    // never returns secret values): what still blocks a clean production.
    productionReadiness: validateProductionConfig(process.env),
    cockpit: {
      users: usersTotal,
      organizations: organizationsTotal,
      organizationsByProfile,
      members: membersTotal,
      mrrGrossMinor: computeMrr(
        subscriptions.map((s) => ({
          status: s.status,
          priceGrossMinor: s.price_gross_minor,
        })),
      ),
      activeSubscriptions: byStatus("active"),
      trials: byStatus("trialing"),
      pastDue: byStatus("past_due"),
      canceled: byStatus("canceled"),
      failedPayments30d,
      openPrivacyRequests: openPrivacy,
      overduePrivacyRequests: (
        overduePrivacyRows.rows as { status: string; due_at: Date | string }[]
      ).filter((r) => isPrivacyRequestOverdue({ status: r.status, dueAt: r.due_at }, now)).length,
      deadLetterTasks,
      queuedTasks,
      healthStatus: health.status,
    },
    users: (
      userRows.rows as {
        id: string; email: string; display_name: string;
        created_at: Date | string; mfa_enabled: boolean;
        email_verified_at: Date | string | null;
      }[]
    ).map((u) => ({
      id: u.id,
      email: u.email,
      displayName: u.display_name,
      createdAt: new Date(u.created_at).toISOString(),
      mfaEnabled: u.mfa_enabled,
      emailVerified: u.email_verified_at !== null,
    })),
    organizations: (
      organizationRows.rows as {
        id: string; legal_name: string; kind: OrganizationKind;
        created_at: Date | string; members: number; documents: number;
      }[]
    ).map((o) => ({
      id: o.id,
      legalName: o.legal_name,
      kind: o.kind,
      profile: profileOfKind(o.kind),
      createdAt: new Date(o.created_at).toISOString(),
      members: Number(o.members),
      documents: Number(o.documents),
    })),
    subscriptions: (
      subscriptionListRows.rows as {
        id: string; organization_id: string; organization_name: string;
        plan_id: string; status: string; price_gross_minor: number | null;
        current_period_end: Date | string | null;
        trial_end: Date | string | null;
      }[]
    ).map((s) => ({
      id: s.id,
      organizationId: s.organization_id,
      organizationName: s.organization_name,
      planId: s.plan_id,
      status: s.status,
      priceGrossMinor: s.price_gross_minor ?? 0,
      currentPeriodEnd: s.current_period_end
        ? new Date(s.current_period_end).toISOString()
        : null,
      trialEnd: s.trial_end ? new Date(s.trial_end).toISOString() : null,
    })),
    billingEvents: (
      billingEventRows.rows as {
        id: string; type: string; processed_at: Date | string;
      }[]
    ).map((e) => ({
      id: e.id,
      type: e.type,
      processedAt: new Date(e.processed_at).toISOString(),
    })),
    privacyRequests: (
      privacyRows.rows as {
        id: string; type: string; status: string;
        due_at: Date | string; created_at: Date | string;
        organization_id: string | null; note: string | null;
        user_email: string;
      }[]
    ).map((r) => ({
      id: r.id,
      type: r.type,
      status: r.status,
      dueAt: new Date(r.due_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString(),
      overdue: isPrivacyRequestOverdue(
        { status: r.status, dueAt: r.due_at },
        now,
      ),
      userEmail: r.user_email,
      organizationId: r.organization_id,
      note: r.note,
    })),
    integrations: INTEGRATION_REGISTER.map((entry) => ({
      id: entry.id,
      label: entry.label,
      status: entry.status,
      configured: entry.envKeys.every((key) => {
        const value = process.env[key];
        return typeof value === "string" && value.trim().length > 0;
      }),
    })),
    agents: {
      operatorTasksByStatus: Object.fromEntries(
        (taskStatusRows.rows as { status: string; n: number }[]).map((r) => [
          r.status,
          Number(r.n),
        ]),
      ) as Record<string, number>,
      deadLetter: (
        deadLetterRows.rows as {
          id: string; kind: string; status: string;
          error: string | null; organization_id: string;
        }[]
      ).map((t) => ({
        id: t.id,
        kind: t.kind,
        status: t.status,
        error: t.error,
        organizationId: t.organization_id,
      })),
    },
    costs: {
      aiMonth,
      aiMonthCalls: aiCalls,
      aiMonthTokens: aiTokens,
      aiMonthCostMicroUsd: aiCostMicroUsd,
      aiMonthMinor: null,
      smsMonthMinor: smsCost,
      signMonthMinor: signCost,
    },
    announcements: (
      announcementRows.rows as {
        id: string; title: string; body: string; level: string;
        active: boolean; starts_at: Date | string;
        ends_at: Date | string | null; created_at: Date | string;
      }[]
    ).map((a) => ({
      id: a.id,
      title: a.title,
      body: a.body,
      level: a.level,
      active: a.active,
      startsAt: new Date(a.starts_at).toISOString(),
      endsAt: a.ends_at ? new Date(a.ends_at).toISOString() : null,
      createdAt: new Date(a.created_at).toISOString(),
    })),
    killSwitch: { globalDisabled: killDisabled },
    disputes: await listBillingDisputes(pool).catch(() => []),
    audit: (
      auditRows.rows as {
        id: string; admin_email: string; action: string;
        target_type: string | null; target_id: string | null;
        reason: string | null; created_at: Date | string;
      }[]
    ).map((a) => ({
      id: a.id,
      adminEmail: a.admin_email,
      action: a.action,
      targetType: a.target_type,
      targetId: a.target_id,
      reason: a.reason,
      createdAt: new Date(a.created_at).toISOString(),
    })),
  };
}

/* ------------------------------- actions ------------------------------ */

export class AdminActionError extends Error {}

function bodyString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value.trim() : "";
}

export async function performAdminAction(
  pool: Pool,
  adminUser: CurrentUser,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const validation = validateAdminAction(body);
  if (!validation.ok) throw new AdminActionError(validation.error);
  const reason = bodyString(body, "reason") || null;

  switch (validation.action) {
    case "privacy-request-status": {
      const requestId = bodyString(body, "requestId");
      const status = bodyString(body, "status");
      const resolutionNote = bodyString(body, "resolutionNote");
      const closing = status === "completed" || status === "rejected";
      const { rowCount } = await pool.query(
        `update privacy_requests
            set status = $2,
                resolution_note = case when $3 <> '' then $3 else resolution_note end,
                resolved_at = case when $4 then now() else resolved_at end,
                updated_at = now()
          where id = $1`,
        [requestId, status, resolutionNote, closing],
      );
      if (!rowCount) throw new AdminActionError("Nie znaleziono żądania RODO o podanym identyfikatorze.");
      await writeAudit(pool, adminUser, {
        action: "admin.privacy-request-status",
        targetType: "privacy_request",
        targetId: requestId,
        reason,
        metadata: { status, resolutionNote: resolutionNote || null },
      });
      return { ok: true, action: validation.action, requestId, status };
    }
    case "announcement-create": {
      const title = bodyString(body, "title");
      const text = bodyString(body, "body");
      const level = bodyString(body, "level");
      const active = body.active !== false;
      const { rows } = await pool.query(
        `insert into platform_announcements (title, body, level, active, created_by)
         values ($1, $2, $3, $4, $5)
         returning id`,
        [title, text, level, active, adminUser.id],
      );
      const announcementId = (rows[0] as { id: string }).id;
      await writeAudit(pool, adminUser, {
        action: "admin.announcement-create",
        targetType: "announcement",
        targetId: announcementId,
        reason,
        metadata: { title, level, active },
      });
      return { ok: true, action: validation.action, announcementId };
    }
    case "announcement-set-active": {
      const announcementId = bodyString(body, "announcementId");
      const active = body.active === true;
      const { rowCount } = await pool.query(
        `update platform_announcements
            set active = $2, updated_at = now()
          where id = $1`,
        [announcementId, active],
      );
      if (!rowCount) throw new AdminActionError("Nie znaleziono komunikatu o podanym identyfikatorze.");
      await writeAudit(pool, adminUser, {
        action: "admin.announcement-set-active",
        targetType: "announcement",
        targetId: announcementId,
        reason,
        metadata: { active },
      });
      return { ok: true, action: validation.action, announcementId, active };
    }
    case "task-retry": {
      const taskId = bodyString(body, "taskId");
      const { rows } = await pool.query(
        "select status from operator_tasks where id = $1",
        [taskId],
      );
      const task = rows[0] as { status: string } | undefined;
      if (!task) throw new AdminActionError("Nie znaleziono zadania o podanym identyfikatorze.");
      if (task.status !== "failed" && task.status !== "blocked") {
        throw new AdminActionError(
          `Ponowić można tylko zadanie failed/blocked; bieżący status: ${task.status}.`,
        );
      }
      await pool.query(
        `update operator_tasks
            set status = 'queued', attempts = 0, error = null,
                claimed_at = null, finished_at = null, updated_at = now()
          where id = $1`,
        [taskId],
      );
      await writeAudit(pool, adminUser, {
        action: "admin.task-retry",
        targetType: "operator_task",
        targetId: taskId,
        reason,
        metadata: { previousStatus: task.status },
      });
      return { ok: true, action: validation.action, taskId };
    }
    case "retention-dry-run": {
      const result = await runRetentionCleanup(pool, {
        mode: "dry_run",
        initiatedBy: adminUser.id,
        trigger: "manual",
      });
      await writeAudit(pool, adminUser, {
        action: "admin.retention-dry-run",
        targetType: "retention_run",
        targetId: result.runId,
        reason,
        metadata: {
          eligible: result.results.reduce((a, r) => a + r.eligible, 0),
        },
      });
      return { ok: true, action: validation.action, ...result };
    }
    case "retention-execute": {
      const result = await runRetentionCleanup(pool, {
        mode: "execute",
        initiatedBy: adminUser.id,
        trigger: "manual",
      });
      await writeAudit(pool, adminUser, {
        action: "admin.retention-execute",
        targetType: "retention_run",
        targetId: result.runId,
        reason,
        metadata: {
          deleted: result.results.reduce((a, r) => a + r.deleted, 0),
        },
      });
      return { ok: true, action: validation.action, ...result };
    }
    case "dispute-step": {
      const disputeId = bodyString(body, "disputeId");
      const stepKey = bodyString(body, "stepKey");
      const done = body.done === true;
      const { rowCount } = await pool.query(
        `update billing_dispute_steps
            set done = $3,
                done_by = case when $3 then $4 else null end,
                done_at = case when $3 then now() else null end
          where dispute_id = $1 and step_key = $2`,
        [disputeId, stepKey, done, adminUser.id],
      );
      if (!rowCount) throw new AdminActionError("Nie znaleziono kroku procedury sporu.");
      await writeAudit(pool, adminUser, {
        action: "admin.dispute-step",
        targetType: "billing_dispute",
        targetId: disputeId,
        reason,
        metadata: { stepKey, done },
      });
      return { ok: true, action: validation.action, disputeId, stepKey, done };
    }
    case "dispute-status": {
      const disputeId = bodyString(body, "disputeId");
      const status = bodyString(body, "status");
      if (status === "evidence_submitted") {
        const { rows } = await pool.query(
          `select step_key from billing_dispute_steps
            where dispute_id = $1 and done = true`,
          [disputeId],
        );
        const doneKeys = (rows as { step_key: string }[]).map((r) => r.step_key);
        if (!canSubmitEvidence(doneKeys)) {
          throw new AdminActionError(
            "Złożenie dowodów wymaga najpierw odhaczenia kroków: przyjęcie sporu, zabezpieczenie zapisów i zebranie dowodów.",
          );
        }
      }
      const note = bodyString(body, "note");
      const { rowCount } = await pool.query(
        `update billing_disputes
            set internal_status = $2,
                note = case when $3 <> '' then $3 else note end,
                updated_at = now()
          where id = $1`,
        [disputeId, status, note],
      );
      if (!rowCount) throw new AdminActionError("Nie znaleziono sporu o podanym identyfikatorze.");
      await writeAudit(pool, adminUser, {
        action: "admin.dispute-status",
        targetType: "billing_dispute",
        targetId: disputeId,
        reason,
        metadata: { status, note: note || null },
      });
      return { ok: true, action: validation.action, disputeId, status };
    }
    case "global-kill-switch": {
      const disabled = body.disabled === true;
      await pool.query(
        `insert into platform_settings (key, value, updated_by, updated_at)
         values ($1, $2::jsonb, $3, now())
         on conflict (key) do update
           set value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = now()`,
        [GLOBAL_KILL_SWITCH_KEY, JSON.stringify(disabled), adminUser.id],
      );
      let organizationsPaused = 0;
      if (disabled) {
        const { rowCount } = await pool.query(
          `update autonomy_settings
              set enabled = false,
                  pause_reason = 'Globalny kill switch administratora platformy',
                  updated_at = now()`,
        );
        organizationsPaused = rowCount ?? 0;
      }
      await writeAudit(pool, adminUser, {
        action: "admin.global-kill-switch",
        targetType: "platform_settings",
        targetId: GLOBAL_KILL_SWITCH_KEY,
        reason,
        metadata: { disabled, organizationsPaused },
      });
      return {
        ok: true,
        action: validation.action,
        disabled,
        organizationsPaused,
      };
    }
  }
}

/* ---------------------------- announcements --------------------------- */

export async function activeAnnouncements(pool: Pool) {
  const { rows } = await pool.query(
    `select id, title, body, level, starts_at, ends_at, created_at
       from platform_announcements
      where active
        and starts_at <= now()
        and (ends_at is null or ends_at > now())
      order by case level
                 when 'critical' then 0
                 when 'warning' then 1
                 else 2
               end,
               created_at desc
      limit 5`,
  );
  return (
    rows as {
      id: string; title: string; body: string; level: string;
      starts_at: Date | string; ends_at: Date | string | null;
      created_at: Date | string;
    }[]
  ).map((a) => ({
    id: a.id,
    title: a.title,
    body: a.body,
    level: a.level,
    startsAt: new Date(a.starts_at).toISOString(),
    endsAt: a.ends_at ? new Date(a.ends_at).toISOString() : null,
    createdAt: new Date(a.created_at).toISOString(),
  }));
}
