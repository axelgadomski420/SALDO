import type { Pool } from "pg";
import {
  isoWeekStart,
  weeklyValueReport,
  type WeeklyValueReport,
} from "@/domain/operations";

/**
 * Weekly SALDO value report for the organization owner: generated
 * Mondays by the scheduler from real rows of the previous week
 * (operator tasks, findings, documents, obligations, AI usage),
 * stored in weekly_value_reports and delivered through the existing
 * notification channel. No estimated or invented numbers — every
 * figure is a count/sum over the organization's own data.
 */
export async function generateWeeklyValueReports(
  pool: Pool,
  now: Date,
): Promise<{ generated: number; skipped: number }> {
  // Only on Mondays (Europe/Warsaw date of `now` is approximated by
  // the caller passing the dispatch time; the unique key makes any
  // duplicate run a no-op anyway).
  const warsawDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Warsaw",
    weekday: "short",
  }).format(now);
  if (warsawDay !== "Mon") return { generated: 0, skipped: 0 };

  const thisMonday = isoWeekStart(now);
  const lastMondayDate = new Date(`${thisMonday}T00:00:00Z`);
  lastMondayDate.setUTCDate(lastMondayDate.getUTCDate() - 7);
  const weekStart = lastMondayDate.toISOString().slice(0, 10);
  const weekEnd = thisMonday;

  const { rows: orgs } = await pool.query(
    `select o.id as organization_id,
            (select m.user_id from memberships m
              where m.organization_id = o.id and m.role = 'owner'
              order by m.created_at asc limit 1) as owner_id
       from organizations o`,
  );
  let generated = 0;
  let skipped = 0;
  for (const org of orgs as { organization_id: string; owner_id: string | null }[]) {
    if (!org.owner_id) {
      skipped += 1;
      continue;
    }
    const counts = await pool.query(
      `select
         (select count(*)::int from operator_tasks
           where organization_id = $1 and status = 'done'
             and finished_at >= $2 and finished_at < $3) as tasks_completed,
         (select count(*)::int from agent_findings
           where organization_id = $1 and created_at >= $2 and created_at < $3) as findings_new,
         (select count(*)::int from agent_findings
           where organization_id = $1 and status in ('acknowledged', 'dismissed')
             and updated_at >= $2 and updated_at < $3) as findings_resolved,
         (select count(*)::int from documents
           where organization_id = $1 and received_at >= $2 and received_at < $3) as documents_processed,
         (select count(*)::int from ai_usage
           where organization_id = $1 and created_at >= $2 and created_at < $3
             and status = 'success') as ai_calls,
         (select coalesce(sum(cost_micro_usd), 0)::bigint from ai_usage
           where organization_id = $1 and created_at >= $2 and created_at < $3
             and status = 'success') as ai_cost`,
      [org.organization_id, weekStart, weekEnd],
    );
    const c = counts.rows[0] as {
      tasks_completed: number;
      findings_new: number;
      findings_resolved: number;
      documents_processed: number;
      ai_calls: number;
      ai_cost: string;
    };
    const report: WeeklyValueReport = weeklyValueReport({
      weekStart,
      tasksCompleted: c.tasks_completed,
      findingsNew: c.findings_new,
      findingsResolved: c.findings_resolved,
      documentsProcessed: c.documents_processed,
      // No stored per-week deadline outcome table exists, so the
      // report omits deadlines (null) rather than inventing 0/0.
      deadlinesMet: null,
      deadlinesMissed: null,
      aiCalls: c.ai_calls,
      aiCostMicroUsd: Number(c.ai_cost),
    });
    const inserted = await pool.query(
      `insert into weekly_value_reports (organization_id, week_start, summary)
       values ($1, $2, $3)
       on conflict (organization_id, week_start) do nothing
       returning id`,
      [org.organization_id, weekStart, JSON.stringify(report)],
    );
    if (inserted.rows.length === 0) {
      skipped += 1;
      continue;
    }
    await pool.query(
      `insert into notifications
         (organization_id, user_id, dedupe_key, priority, title, body, href, status, channels)
       values ($1, $2, $3, 'normal', $4, $5, '/briefing', 'unread', '[]'::jsonb)
       on conflict do nothing`,
      [
        org.organization_id,
        org.owner_id,
        `weekly-value:${weekStart}`,
        "Tygodniowy raport wartości SALDO",
        report.headlinePl,
      ],
    );
    generated += 1;
  }
  return { generated, skipped };
}
